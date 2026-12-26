import { Inject, Injectable } from '@nestjs/common';
import { conflict, notFound, toPage } from '@retail/kit';
import { and, count, desc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import { recordAudit } from '../common/audit.js';
import type { Principal } from '../common/auth.js';
import { runOnce, type OnceKey } from '../common/idempotency.js';
import { now } from '../common/time.js';
import { DB, type Database, type Tx } from '../db/db.module.js';
import { approvals, outboxEvents, users } from '../db/schema.js';
import type { ApprovalDto, Approve, ListApprovalsQuery, Reject } from './approvals.contract.js';
import { approvalExpiry, expired, stillGood } from './owner-approval.js';

type Row = typeof approvals.$inferSelect & { name: string };

function toDto(r: Row): ApprovalDto {
  const goodUntil = r.status === 'APPROVED' && r.decidedAt ? approvalExpiry(r.decidedAt) : null;
  return {
    id: r.id,
    kind: r.kind,
    subjectId: r.subjectId,
    amountMinor: r.amountMinor,
    summary: r.summary,
    reason: r.reason,
    status: goodUntil && goodUntil <= now() ? 'EXPIRED' : r.status,
    requestedBy: { id: r.requestedBy, name: r.name },
    createdAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    decisionNote: r.decisionNote,
    goodUntil: goodUntil?.toISOString() ?? null,
  };
}

/** What managers asked the owner, and the owner's answers. The asking itself is in owner-approval.ts. */
@Injectable()
export class ApprovalsService {
  constructor(@Inject(DB) private readonly db: Database) {}

  /** The owner sees what everybody asked; a manager sees their own. */
  async list(viewer: Principal, query: ListApprovalsQuery) {
    const where: (SQL | undefined)[] = [];
    if (viewer.role !== 'owner') where.push(eq(approvals.requestedBy, viewer.userId));
    if (query.status === 'EXPIRED') {
      where.push(
        sql`(${approvals.status} = 'EXPIRED' or (${approvals.status} = 'APPROVED' and ${expired()}))`,
      );
    } else if (query.status) {
      where.push(eq(approvals.status, query.status));
      if (query.status === 'APPROVED') where.push(stillGood());
    }
    const [rows, totals] = await Promise.all([
      this.select(this.db)
        .where(and(...where))
        // What waits for an answer comes first.
        .orderBy(sql`${approvals.status} <> 'PENDING'`, desc(approvals.createdAt), approvals.id)
        .limit(query.limit)
        .offset(query.offset),
      this.db
        .select({ total: count() })
        .from(approvals)
        .where(and(...where)),
    ]);
    return toPage(rows.map(toDto), totals[0]?.total ?? 0, query);
  }

  approve(actor: Principal, id: string, input: Approve, once?: OnceKey): Promise<ApprovalDto> {
    return this.decide(actor, id, 'APPROVED', input.note, once);
  }

  reject(actor: Principal, id: string, input: Reject, once?: OnceKey): Promise<ApprovalDto> {
    return this.decide(actor, id, 'REJECTED', input.note, once);
  }

  private decide(
    actor: Principal,
    id: string,
    status: 'APPROVED' | 'REJECTED',
    note: string | undefined,
    once?: OnceKey,
  ): Promise<ApprovalDto> {
    return runOnce(this.db, once, async (tx) => {
      const [row] = await tx.select().from(approvals).where(eq(approvals.id, id)).for('update');
      if (!row) throw notFound(`Request ${id} does not exist`);
      if (row.status !== 'PENDING') {
        throw conflict('already-decided', 'This was already decided', row.status);
      }
      await tx
        .update(approvals)
        .set({ status, decidedBy: actor.userId, decidedAt: now(), decisionNote: note ?? null })
        .where(eq(approvals.id, id));
      await recordAudit(tx, {
        actor: actor.userId,
        action: status === 'APPROVED' ? 'approval.approved' : 'approval.rejected',
        entityType: 'approval',
        entityId: id,
        after: { kind: row.kind, amountMinor: row.amountMinor, summary: row.summary, note },
      });
      await tx
        .insert(outboxEvents)
        .values({ topic: 'approval.decided', payload: { approvalId: id } });
      const [after] = await this.select(tx).where(eq(approvals.id, id));
      return toDto(after!);
    });
  }

  private select(executor: Pick<Database | Tx, 'select'>) {
    return executor
      .select({
        ...getTableColumns(approvals),
        name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
      })
      .from(approvals)
      .innerJoin(users, eq(users.id, approvals.requestedBy))
      .$dynamic();
  }
}
