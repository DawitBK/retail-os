import { createHash } from 'node:crypto';
import { ProblemException } from '@retail/kit';
import { and, eq, gt, gte, lte } from 'drizzle-orm';
import { recordAudit } from '../common/audit.js';
import type { Principal } from '../common/auth.js';
import { birr } from '../common/money.js';
import type { ShopRules } from '../common/shop-rules.js';
import { now } from '../common/time.js';
import type { Database, Tx } from '../db/db.module.js';
import { approvals, outboxEvents, type ApprovalKind } from '../db/schema.js';

/** An approval is for now, not for some day. */
const GOOD_FOR_MS = 24 * 60 * 60 * 1000;
export const approvalExpiry = (decidedAt: Date) => new Date(decidedAt.getTime() + GOOD_FOR_MS);
export const stillGood = () => gt(approvals.decidedAt, new Date(now().getTime() - GOOD_FOR_MS));
export const expired = () => lte(approvals.decidedAt, new Date(now().getTime() - GOOD_FOR_MS));

export interface Ask {
  kind: ApprovalKind;
  /** The sale or the expense it is about; a new sale has none yet. */
  subjectId?: string;
  amountMinor: number;
  /** What is held against the limit, when that is more than this one amount. */
  countsAsMinor?: number;
  /** What the owner reads. */
  summary: string;
  reason?: string;
  /** What has to be the same when it is done. */
  exactly?: unknown;
}

const hashOf = (ask: Ask) =>
  createHash('sha256')
    .update(JSON.stringify([ask.kind, ask.subjectId ?? null, ask.exactly ?? null]))
    .digest('hex');

/**
 * Stops a manager's refund, void or discount above the shop's limit until the owner has approved it. Call it in the
 * transaction that does the thing, once it is known what it comes to. When an approval is there it is used up here, in
 * that same transaction; when it is not, everything is undone and `runOnce` puts the question to the owner.
 */
export async function requireOwner(
  tx: Tx,
  rules: ShopRules,
  actor: Principal,
  ask: Ask,
): Promise<void> {
  const limit = rules.ownerApprovalAboveMinor;
  if (actor.role === 'owner' || limit === null) return;
  if ((ask.countsAsMinor ?? ask.amountMinor) <= limit) return;
  const [granted] = await tx
    .update(approvals)
    .set({ status: 'USED', usedAt: now() })
    .where(
      and(
        eq(approvals.requestedBy, actor.userId),
        eq(approvals.requestHash, hashOf(ask)),
        eq(approvals.status, 'APPROVED'),
        // A price that went up since makes the same discount a bigger one.
        gte(approvals.amountMinor, ask.amountMinor),
        stillGood(),
      ),
    )
    .returning({ id: approvals.id });
  if (!granted) throw new OwnerApprovalNeeded(actor, ask, limit);
  await recordAudit(tx, {
    actor: actor.userId,
    action: 'approval.used',
    entityType: 'approval',
    entityId: granted.id,
  });
}

/** Thrown to undo the work. `record` then asks the owner, and gives the answer for the person who is waiting. */
export class OwnerApprovalNeeded extends Error {
  override name = 'OwnerApprovalNeeded';
  constructor(
    private readonly actor: Principal,
    private readonly ask: Ask,
    private readonly limitMinor: number,
  ) {
    super('The owner has to approve this');
  }

  async record(db: Database): Promise<ProblemException> {
    const { actor, ask } = this;
    const requestHash = hashOf(ask);
    const same = and(
      eq(approvals.requestedBy, actor.userId),
      eq(approvals.requestHash, requestHash),
    );
    const { id, news } = await db.transaction(async (tx) => {
      await tx
        .update(approvals)
        .set({ status: 'EXPIRED' })
        .where(and(same, eq(approvals.status, 'APPROVED')));
      const [row] = await tx
        .insert(approvals)
        .values({
          kind: ask.kind,
          subjectId: ask.subjectId ?? null,
          requestHash,
          amountMinor: ask.amountMinor,
          summary: ask.summary,
          reason: ask.reason ?? null,
          requestedBy: actor.userId,
        })
        .onConflictDoNothing()
        .returning({ id: approvals.id });
      if (!row) {
        const [waiting] = await tx
          .select({ id: approvals.id })
          .from(approvals)
          .where(and(same, eq(approvals.status, 'PENDING')));
        return { id: waiting?.id, news: false };
      }
      await recordAudit(tx, {
        actor: actor.userId,
        action: 'approval.requested',
        entityType: 'approval',
        entityId: row.id,
        after: { kind: ask.kind, amountMinor: ask.amountMinor, summary: ask.summary },
      });
      await tx
        .insert(outboxEvents)
        .values({ topic: 'approval.requested', payload: { approvalId: row.id } });
      return { id: row.id, news: true };
    });
    const asked = news ? 'The owner has been asked.' : 'The owner was asked already.';
    return new ProblemException(
      403,
      'owner-approval-required',
      'The owner has to approve this',
      `Above ${birr(this.limitMinor)} the owner decides. ${asked} Once it is approved, do exactly the same again.`,
      { approvalId: id, limitMinor: this.limitMinor },
    );
  }
}
