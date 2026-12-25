import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import { now } from '../common/time.js';
import { DB, type Database, type Tx } from '../db/db.module.js';
import {
  approvals,
  inventoryMovements,
  notifications,
  outboxEvents,
  products,
  users,
  type Role,
} from '../db/schema.js';
import {
  accountLockedMessage,
  approvalDecidedMessage,
  approvalNeededMessage,
  stockMessage,
  yearClosedMessage,
  type Message,
} from './messages.js';

export const OUTBOX_OPTIONS = 'RETAIL_OUTBOX_OPTIONS';

export interface OutboxOptions {
  /** How often to look for new events, in milliseconds; 0 turns the background loop off. */
  pollMs: number;
}

type EventRow = typeof outboxEvents.$inferSelect;

const BATCH = 50;
const MAX_ATTEMPTS = 5;
/** Older news is no news: after a long stop, or on imported history, people get no flood of messages. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const OWNERS: Role[] = ['owner'];
const BUYERS: Role[] = ['owner', 'manager'];
const BOOKKEEPERS: Role[] = ['owner', 'manager', 'accountant'];

/** The events that can take stock out, and where their movements are found. */
const STOCK_EVENTS: Record<string, { reference: string; id: string } | undefined> = {
  'sale.completed': { reference: 'SALE', id: 'saleId' },
  'purchase.returned': { reference: 'PURCHASE_RETURN', id: 'returnId' },
  'damage.approved': { reference: 'DAMAGE', id: 'damageId' },
  'stock-audit.approved': { reference: 'STOCK_AUDIT', id: 'auditId' },
};

const yearClosedPayload = z.object({
  fiscalYear: z.number().int(),
  closedThrough: z.iso.date(),
  netProfitMinor: z.number().int(),
});

const approvalPayload = z.object({ approvalId: z.uuid() });
const lockedOutPayload = z.object({ userId: z.uuid(), address: z.string().nullable() });

/** 5 s, 20 s, 80 s, then about 5 minutes. */
const retryDelayMs = (attempts: number) => 5000 * 4 ** (attempts - 1);

/**
 * Turns the events written with each sale, purchase and close into notifications.
 *
 * Events are claimed with FOR UPDATE SKIP LOCKED, so several API processes can do this at once and
 * no event is handled twice. An event and the notifications it causes are committed together: after a
 * crash either both are there or the event is still waiting. Each event has its own savepoint, so one that
 * fails does not hold up the others; it is tried again with a growing delay and, after the last
 * attempt, kept with the reason (docs/notifications.md says how to try it again).
 */
@Injectable()
export class OutboxDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Outbox');
  private timer: NodeJS.Timeout | undefined;
  private pass: Promise<number> | undefined;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(OUTBOX_OPTIONS) private readonly options: OutboxOptions,
  ) {}

  onModuleInit(): void {
    if (this.options.pollMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.options.pollMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.pass;
  }

  /** Handle everything that is waiting. A pass that is still busy is joined, not doubled. */
  tick(): Promise<number> {
    this.pass ??= this.drain()
      .catch((error: unknown) => {
        this.logger.error(`Could not look for events: ${(error as Error).message}`);
        return 0;
      })
      .finally(() => {
        this.pass = undefined;
      });
    return this.pass;
  }

  private async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const handled = await this.dispatchBatch();
      total += handled;
      if (handled < BATCH) return total;
    }
  }

  /** One batch in one transaction. Returns how many events were taken. */
  async dispatchBatch(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const waiting = and(isNull(outboxEvents.processedAt), isNull(outboxEvents.failedAt));
      await tx
        .update(outboxEvents)
        .set({ processedAt: now() })
        .where(and(waiting, lt(outboxEvents.createdAt, new Date(now().getTime() - MAX_AGE_MS))));
      const events = await tx
        .select()
        .from(outboxEvents)
        .where(and(waiting, lte(outboxEvents.nextAttemptAt, now())))
        .orderBy(asc(outboxEvents.nextAttemptAt), asc(outboxEvents.id))
        .limit(BATCH)
        .for('update', { skipLocked: true });
      for (const event of events) {
        try {
          await tx.transaction((savepoint) => this.handle(savepoint, event));
          await tx
            .update(outboxEvents)
            .set({ processedAt: now(), lastError: null })
            .where(eq(outboxEvents.id, event.id));
        } catch (error) {
          await this.recordFailure(tx, event, error as Error);
        }
      }
      return events.length;
    });
  }

  private async recordFailure(tx: Tx, event: EventRow, error: Error): Promise<void> {
    const attempts = event.attempts + 1;
    const last = attempts >= MAX_ATTEMPTS;
    // Drizzle puts the statement in its own message; the reason is on the cause.
    const reason = ((error.cause as Error | undefined)?.message ?? error.message).slice(0, 500);
    this.logger[last ? 'error' : 'warn'](
      `Event ${event.id} (${event.topic}) failed, attempt ${attempts} of ${MAX_ATTEMPTS}${last ? '; giving up' : ''}: ${reason}`,
    );
    await tx
      .update(outboxEvents)
      .set({
        attempts,
        lastError: reason,
        failedAt: last ? now() : null,
        nextAttemptAt: new Date(now().getTime() + retryDelayMs(attempts)),
      })
      .where(eq(outboxEvents.id, event.id));
  }

  private async handle(tx: Tx, event: EventRow): Promise<void> {
    const stock = STOCK_EVENTS[event.topic];
    if (stock) {
      const id = z.uuid().parse((event.payload as Record<string, unknown>)[stock.id]);
      await this.tell(tx, event, BUYERS, await this.stockNews(tx, stock.reference, id));
    } else if (event.topic === 'books.year-closed') {
      const close = yearClosedPayload.parse(event.payload);
      await this.tell(tx, event, BOOKKEEPERS, yearClosedMessage(close));
    } else if (event.topic === 'auth.locked-out') {
      const { userId, address } = lockedOutPayload.parse(event.payload);
      const [person] = await tx.select().from(users).where(eq(users.id, userId));
      if (!person) return;
      // The platform administrator is hidden from every other owner, also here.
      const only = person.platformAdmin ? person.id : undefined;
      await this.tell(tx, event, OWNERS, accountLockedMessage({ ...person, address }), only);
    } else if (event.topic === 'approval.requested' || event.topic === 'approval.decided') {
      const { approvalId } = approvalPayload.parse(event.payload);
      const [found] = await tx
        .select({ approval: approvals, first: users.firstName, last: users.lastName })
        .from(approvals)
        .innerJoin(users, eq(users.id, approvals.requestedBy))
        .where(eq(approvals.id, approvalId));
      if (!found) return;
      const { approval, first, last } = found;
      if (event.topic === 'approval.requested') {
        if (approval.status !== 'PENDING') return;
        await this.tell(tx, event, OWNERS, approvalNeededMessage(approval, `${first} ${last}`));
      } else {
        const message = approvalDecidedMessage(approval, approval.status !== 'REJECTED');
        await this.tell(tx, event, BUYERS, message, approval.requestedBy);
      }
    }
    // Every other event is on record, and nobody has to be told.
  }

  private async stockNews(tx: Tx, reference: string, id: string): Promise<Message | null> {
    const changes = await tx
      .select({
        productId: products.id,
        name: products.name,
        before: inventoryMovements.stockBefore,
        after: inventoryMovements.stockAfter,
        stock: products.currentStock,
        reorderPoint: products.reorderPoint,
        reorderQty: products.reorderQty,
      })
      .from(inventoryMovements)
      .innerJoin(products, eq(products.id, inventoryMovements.productId))
      .where(
        and(
          eq(inventoryMovements.referenceType, reference),
          eq(inventoryMovements.referenceId, id),
          lt(inventoryMovements.stockAfter, inventoryMovements.stockBefore),
          eq(products.status, 'ACTIVE'),
          isNull(products.deletedAt),
        ),
      );
    return stockMessage(changes);
  }

  /** One notification for everyone who works here now in one of these roles, never twice for one event. */
  private async tell(
    tx: Tx,
    event: EventRow,
    roles: Role[],
    message: Message | null,
    only?: string,
  ): Promise<void> {
    if (!message) return;
    const people = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.role, roles),
          eq(users.active, true),
          isNull(users.deletedAt),
          only ? eq(users.id, only) : undefined,
        ),
      );
    if (people.length === 0) return;
    await tx
      .insert(notifications)
      .values(people.map((p) => ({ userId: p.id, eventId: event.id, ...message })))
      .onConflictDoNothing();
  }
}
