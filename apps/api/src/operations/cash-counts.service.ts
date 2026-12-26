import { Inject, Injectable } from '@nestjs/common';
import { conflict, notFound, ProblemException, toPage } from '@retail/kit';
import { and, count, desc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import { ACCOUNT, postJournalEntry } from '../accounting/ledger.js';
import { recordAudit } from '../common/audit.js';
import type { Principal } from '../common/auth.js';
import { runOnce, type OnceKey } from '../common/idempotency.js';
import { birr } from '../common/money.js';
import { SHOP_RULES, type ShopRules } from '../common/shop-rules.js';
import { businessDate, now } from '../common/time.js';
import { DB, type Database, type Tx } from '../db/db.module.js';
import { accounts, cashCounts, journalLines, outboxEvents, users } from '../db/schema.js';
import type { CashCountDto, CreateCashCount, ListCashCountsQuery } from './cash-counts.contract.js';
import type { DecideDamage, RejectDamage } from './operations.contract.js';

const CASH_DIFFERENCES = '6130';

type Row = typeof cashCounts.$inferSelect & { name: string };

/** A cashier hands the count in and is not told what it should have been, or whether it was right. */
const toDto = (r: Row, viewer: Principal): CashCountDto => {
  const office = viewer.role !== 'cashier';
  return {
    id: r.id,
    number: r.number,
    countedMinor: r.countedMinor,
    expectedMinor: office ? r.expectedMinor : null,
    differenceMinor: office ? r.countedMinor - r.expectedMinor : null,
    status: office ? r.status : null,
    notes: r.notes,
    countedBy: { id: r.countedBy, name: r.name },
    decidedAt: office ? (r.decidedAt?.toISOString() ?? null) : null,
    decisionNote: office ? r.decisionNote : null,
    createdAt: r.createdAt.toISOString(),
  };
};

@Injectable()
export class CashCountsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(SHOP_RULES) private readonly rules: ShopRules,
  ) {}

  /**
   * The cash that was counted, held against the cash in hand in the books. When they are the same that is all.
   * A difference changes nothing until someone in the office has decided on it. Counting again replaces a count that
   * still waits for that.
   */
  async create(actor: Principal, input: CreateCashCount, once?: OnceKey): Promise<CashCountDto> {
    return runOnce(this.db, once, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('retail:cash-count'))`);
      const [cash] = await tx
        .select({
          balance: sql<string>`coalesce(sum(${journalLines.debitMinor} - ${journalLines.creditMinor}), 0)`,
        })
        .from(journalLines)
        .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
        .where(eq(accounts.code, ACCOUNT.CASH));
      const expectedMinor = Number(cash!.balance);
      await tx
        .update(cashCounts)
        .set({ status: 'REPLACED' })
        .where(eq(cashCounts.status, 'PENDING'));
      const seq = await tx.execute<{ n: string }>(
        sql`select nextval('cash_count_number_seq') as n`,
      );
      const number = `CC-${String(seq.rows[0]!.n).padStart(6, '0')}`;
      const [row] = await tx
        .insert(cashCounts)
        .values({
          number,
          countedMinor: input.countedMinor,
          expectedMinor,
          status: input.countedMinor === expectedMinor ? 'BALANCED' : 'PENDING',
          notes: input.notes ?? null,
          countedBy: actor.userId,
        })
        .returning({ id: cashCounts.id });
      await recordAudit(tx, {
        actor: actor.userId,
        action: 'cash.counted',
        entityType: 'cash-count',
        entityId: row!.id,
        after: { number, countedMinor: input.countedMinor, expectedMinor },
      });
      return this.read(tx, row!.id, actor);
    });
  }

  /** A cashier finds their own counts; the office finds all of them. */
  async list(viewer: Principal, query: ListCashCountsQuery) {
    const where: SQL[] = [];
    if (viewer.role === 'cashier') where.push(eq(cashCounts.countedBy, viewer.userId));
    // Asking a cashier's list by status would tell what the list leaves out.
    else if (query.status) where.push(eq(cashCounts.status, query.status));
    const [rows, totals] = await Promise.all([
      this.select(this.db)
        .where(and(...where))
        .orderBy(desc(cashCounts.createdAt), desc(cashCounts.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db
        .select({ total: count() })
        .from(cashCounts)
        .where(and(...where)),
    ]);
    return toPage(
      rows.map((r) => toDto(r, viewer)),
      totals[0]?.total ?? 0,
      query,
    );
  }

  /** Take the difference into the books, so that they say what is really there. */
  async accept(
    actor: Principal,
    id: string,
    input: DecideDamage,
    once?: OnceKey,
  ): Promise<CashCountDto> {
    return runOnce(this.db, once, async (tx) => {
      const row = await this.lockPending(tx, id, actor);
      const difference = row.countedMinor - row.expectedMinor;
      const amount = Math.abs(difference);
      const limit = this.rules.ownerApprovalAboveMinor;
      if (actor.role !== 'owner' && limit !== null && amount > limit) {
        throw new ProblemException(
          403,
          'owner-only',
          'The owner decides this',
          `A cash difference above ${birr(limit)} is for the owner to accept`,
        );
      }
      const cash = { accountCode: ACCOUNT.CASH };
      const differences = { accountCode: CASH_DIFFERENCES };
      const entry = await postJournalEntry(tx, {
        date: businessDate(),
        description: `Cash ${difference < 0 ? 'missing' : 'left over'} at count ${row.number}`,
        referenceType: 'CASH_COUNT',
        referenceId: id,
        createdBy: actor.userId,
        lines:
          difference < 0
            ? [
                { ...differences, debitMinor: amount },
                { ...cash, creditMinor: amount },
              ]
            : [
                { ...cash, debitMinor: amount },
                { ...differences, creditMinor: amount },
              ],
      });
      return this.decide(tx, actor, row, 'ACCEPTED', input.note, entry.id);
    });
  }

  /** The count itself was wrong: nothing is booked, and the cash is counted again. */
  async reject(
    actor: Principal,
    id: string,
    input: RejectDamage,
    once?: OnceKey,
  ): Promise<CashCountDto> {
    return runOnce(this.db, once, async (tx) =>
      this.decide(tx, actor, await this.lockPending(tx, id, actor), 'REJECTED', input.note),
    );
  }

  private async decide(
    tx: Tx,
    actor: Principal,
    row: typeof cashCounts.$inferSelect,
    status: 'ACCEPTED' | 'REJECTED',
    note: string | undefined,
    journalEntryId?: string,
  ): Promise<CashCountDto> {
    await tx
      .update(cashCounts)
      .set({
        status,
        decidedBy: actor.userId,
        decidedAt: now(),
        decisionNote: note ?? null,
        journalEntryId: journalEntryId ?? null,
      })
      .where(eq(cashCounts.id, row.id));
    const differenceMinor = row.countedMinor - row.expectedMinor;
    await recordAudit(tx, {
      actor: actor.userId,
      action: status === 'ACCEPTED' ? 'cash.difference-accepted' : 'cash.count-rejected',
      entityType: 'cash-count',
      entityId: row.id,
      after: { number: row.number, differenceMinor, note },
    });
    if (status === 'ACCEPTED') {
      await tx.insert(outboxEvents).values({
        topic: 'cash.difference-accepted',
        payload: { cashCountId: row.id, differenceMinor },
      });
    }
    return this.read(tx, row.id, actor);
  }

  private async lockPending(tx: Tx, id: string, actor: Principal) {
    const [row] = await tx.select().from(cashCounts).where(eq(cashCounts.id, id)).for('update');
    if (!row) throw notFound(`Cash count ${id} does not exist`);
    if (row.status !== 'PENDING') {
      throw conflict('cash-count-decided', 'There is nothing left to decide', row.status);
    }
    // The owner may: in a small shop there is nobody above, or beside, them.
    if (row.countedBy === actor.userId && actor.role !== 'owner') {
      throw new ProblemException(
        403,
        'self-approval',
        'Someone else has to decide',
        'You counted this cash yourself',
      );
    }
    return row;
  }

  private async read(tx: Tx, id: string, viewer: Principal): Promise<CashCountDto> {
    const [row] = await this.select(tx).where(eq(cashCounts.id, id));
    return toDto(row!, viewer);
  }

  private select(executor: Pick<Database | Tx, 'select'>) {
    return executor
      .select({
        ...getTableColumns(cashCounts),
        name: sql<string>`${users.firstName} || ' ' || ${users.lastName}`,
      })
      .from(cashCounts)
      .innerJoin(users, eq(users.id, cashCounts.countedBy))
      .$dynamic();
  }
}
