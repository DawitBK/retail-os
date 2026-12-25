import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OutboxDispatcher } from '../src/notifications/outbox.dispatcher.js';
import type { NotificationDto } from '../src/notifications/notifications.contract.js';
import {
  makeCategory,
  makeProduct,
  makeStaff,
  makeSupplier,
  makeTeam,
  startContext,
  stockUp,
  type Session,
  type Staff,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let other: TestContext;
let team: Staff;
let categoryId: string;
let supplierId: string;

const dispatch = (c = ctx) => c.app.get(OutboxDispatcher).tick();

beforeAll(async () => {
  [ctx, other] = await Promise.all([startContext(), startContext()]);
  team = await makeTeam(ctx);
  categoryId = await makeCategory(ctx, team.manager);
  supplierId = await makeSupplier(ctx, team.manager);
});
afterAll(async () => {
  await Promise.all([ctx.close(), other.close()]);
});
beforeEach(async () => {
  // Whatever other tests left waiting is handled first, so each test sees only its own events.
  await dispatch();
});

async function shelf(quantity: number, reorderPoint: number) {
  const p = await makeProduct(ctx, team.manager, categoryId, { reorderPoint, reorderQty: 10 });
  await stockUp(ctx, team.manager, supplierId, [
    { productId: p.id, quantity, unitCostMinor: 40_000 },
  ]);
  return p;
}
async function sell(...items: [productId: string, quantity: number][]) {
  const r = await ctx
    .http()
    .post('/api/v1/sales')
    .set(team.cashier.auth)
    .send({
      paymentMethod: 'CASH',
      items: items.map(([productId, quantity]) => ({ productId, quantity })),
    });
  expect(r.status).toBe(201);
  return r.body as { id: string };
}
async function inbox(who: Session, query = 'limit=100') {
  const r = await ctx.http().get(`/api/v1/notifications?${query}`).set(who.auth);
  expect(r.status).toBe(200);
  return r.body as { items: NotificationDto[]; page: { total: number } };
}
const about = async (who: Session, name: string) =>
  (await inbox(who)).items.filter((n) => `${n.title} ${n.body}`.includes(name));
const event = async (id: number) =>
  (await ctx.pool.query('select * from outbox_events where id = $1', [id])).rows[0];
const insertEvent = async (topic: string, payload: unknown, createdAt = new Date()) =>
  Number(
    (
      await ctx.pool.query(
        'insert into outbox_events (topic, payload, created_at) values ($1, $2, $3) returning id',
        [topic, JSON.stringify(payload), createdAt],
      )
    ).rows[0].id,
  );

describe('low stock', () => {
  it('tells owner and manager once when a sale reaches the reorder point, and once when it is gone', async () => {
    const p = await shelf(8, 5);
    await sell([p.id, 1]);
    await dispatch();
    expect(await about(team.manager, p.name)).toEqual([]);

    await sell([p.id, 2]);
    await dispatch();
    await sell([p.id, 1]);
    await dispatch();
    for (const who of [team.owner, team.manager]) {
      const found = await about(who, p.name);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        kind: 'LOW_STOCK',
        title: `${p.name} is running low`,
        body: '5 left; the reorder point is 5. Suggested order: 10.',
        link: `/products/${p.id}`,
        read: false,
      });
    }
    for (const who of [team.accountant, team.cashier]) {
      expect(await about(who, p.name)).toEqual([]);
    }

    await sell([p.id, 4]);
    await dispatch();
    expect((await about(team.owner, p.name)).map((n) => n.kind)).toEqual([
      'OUT_OF_STOCK',
      'LOW_STOCK',
    ]);
  });

  it('makes one message of one sale, however many products it took down', async () => {
    const [a, b] = [await shelf(6, 5), await shelf(1, 5)];
    await sell([a.id, 1], [b.id, 1]);
    await dispatch();
    const found = await about(team.owner, a.name);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ title: '2 products need reordering', link: '/alerts' });
    expect(found[0]!.body).toContain(`${b.name} (none left)`);
  });

  it('says nothing when the shelf was filled up before the message was made', async () => {
    const p = await shelf(6, 5);
    await sell([p.id, 1]);
    await stockUp(ctx, team.manager, supplierId, [
      { productId: p.id, quantity: 50, unitCostMinor: 40_000 },
    ]);
    await dispatch();
    expect(await about(team.owner, p.name)).toEqual([]);
  });

  it('also hears about stock written off as damaged', async () => {
    const p = await shelf(6, 5);
    const report = await ctx
      .http()
      .post('/api/v1/damage')
      .set(team.cashier.auth)
      .send({ productId: p.id, kind: 'DAMAGE', quantity: 2, cause: 'Dropped' });
    expect(report.status).toBe(201);
    const approved = await ctx
      .http()
      .post(`/api/v1/damage/${report.body.id}/approve`)
      .set(team.manager.auth)
      .send({});
    expect(approved.status).toBe(200);
    await dispatch();
    expect(await about(team.owner, p.name)).toHaveLength(1);
  });

  it('leaves out someone who no longer works here', async () => {
    const gone = await makeStaff(ctx, 'manager');
    await ctx.pool.query('update users set active = false where id = $1', [gone.id]);
    const p = await shelf(6, 5);
    await sell([p.id, 1]);
    await dispatch();
    const { rows } = await ctx.pool.query(
      'select count(*)::int as n from notifications where user_id = $1',
      [gone.id],
    );
    expect(rows[0].n).toBe(0);
  });
});

describe('a closed year', () => {
  it('tells everyone who works with the books', async () => {
    await insertEvent('books.year-closed', {
      fiscalYear: 2017,
      closedThrough: '2017-12-31',
      netProfitMinor: 70_000,
      entryNumber: null,
      closedAt: new Date().toISOString(),
    });
    await dispatch();
    for (const who of [team.owner, team.manager, team.accountant]) {
      const [n] = await about(who, 'The books for 2017 are closed');
      expect(n).toMatchObject({ kind: 'YEAR_CLOSED', link: '/accounting' });
      expect(n!.body).toContain('profit of 700.00 birr');
    }
    expect((await inbox(team.cashier)).page.total).toBe(0);
  });
});

describe('the dispatcher', () => {
  it('never handles an event twice, also with two API processes at work', async () => {
    const products = await Promise.all([1, 2, 3, 4, 5].map(() => shelf(6, 5)));
    for (const p of products) await sell([p.id, 1]);
    await Promise.all([dispatch(), dispatch(other), dispatch(), dispatch(other)]);
    for (const p of products) expect(await about(team.owner, p.name)).toHaveLength(1);
    // Even if an event came round again, a person is not told twice.
    await ctx.pool.query(
      `update outbox_events set processed_at = null
        where topic = 'sale.completed' and created_at > now() - interval '1 minute'`,
    );
    await dispatch();
    for (const p of products) expect(await about(team.owner, p.name)).toHaveLength(1);
  });

  it('passes over an event another process is busy with', async () => {
    const [busy, free] = [await shelf(6, 5), await shelf(6, 5)];
    await sell([busy.id, 1]);
    const client = await ctx.pool.connect();
    try {
      await client.query('begin');
      await client.query('select id from outbox_events where processed_at is null for update');
      await sell([free.id, 1]);
      await dispatch();
      expect(await about(team.owner, free.name)).toHaveLength(1);
      expect(await about(team.owner, busy.name)).toEqual([]);
    } finally {
      await client.query('rollback');
      client.release();
    }
    await dispatch();
    expect(await about(team.owner, busy.name)).toHaveLength(1);
  });

  it('keeps a failing event with its reason, tries again later, gives up in the end, and holds up nobody', async () => {
    const bad = await insertEvent('sale.completed', { saleId: 'not an id' });
    const p = await shelf(6, 5);
    await sell([p.id, 1]);
    await dispatch();
    expect(await about(team.owner, p.name)).toHaveLength(1);
    const first = await event(bad);
    expect(first).toMatchObject({ attempts: 1, processed_at: null, failed_at: null });
    expect(first.last_error).toMatch(/uuid/i);
    expect(first.next_attempt_at.getTime()).toBeGreaterThan(Date.now());
    // Not before its time.
    await dispatch();
    expect((await event(bad)).attempts).toBe(1);
    for (let i = 0; i < 6; i += 1) {
      await ctx.pool.query(
        // A second ago: the database counts in microseconds, and the dispatcher in milliseconds.
        `update outbox_events set next_attempt_at = now() - interval '1 second' where id = $1`,
        [bad],
      );
      await dispatch();
    }
    const last = await event(bad);
    expect(last.attempts).toBe(5);
    expect(last.failed_at).not.toBeNull();
    expect(last.processed_at).toBeNull();
  });

  it('leaves no half of an event behind when it fails', async () => {
    const id = await insertEvent('books.year-closed', {
      fiscalYear: 2016,
      closedThrough: 'never',
      netProfitMinor: 1,
    });
    await dispatch();
    const { rows } = await ctx.pool.query(
      'select count(*)::int as n from notifications where event_id = $1',
      [id],
    );
    expect(rows[0].n).toBe(0);
    await ctx.pool.query('update outbox_events set processed_at = now() where id = $1', [id]);
  });

  it('sends nothing about events that are more than a week old', async () => {
    const old = await insertEvent(
      'books.year-closed',
      { fiscalYear: 2015, closedThrough: '2015-12-31', netProfitMinor: 1 },
      new Date(Date.now() - 8 * 86_400_000),
    );
    await dispatch();
    expect((await event(old)).processed_at).not.toBeNull();
    expect(await about(team.owner, 'The books for 2015')).toEqual([]);
  });
});

describe('reading notifications', () => {
  it('counts, marks and clears only your own', async () => {
    const reader = await makeStaff(ctx, 'manager');
    for (let i = 0; i < 3; i += 1) await sell([(await shelf(6, 5)).id, 1]);
    await dispatch();
    const count = async (who: Session) =>
      (await ctx.http().get('/api/v1/notifications/unread-count').set(who.auth)).body.count;
    const others = await count(team.owner);
    expect(await count(reader)).toBe(3);

    const mine = (await inbox(reader)).items[0]!;
    const mark = (who: Session) =>
      ctx.http().post(`/api/v1/notifications/${mine.id}/read`).set(who.auth);
    expect((await mark(team.owner)).status).toBe(404);
    expect(await count(reader)).toBe(3);
    expect((await mark(reader)).status).toBe(204);
    expect((await mark(reader)).status).toBe(204);
    expect((await inbox(reader, 'unread=true')).page.total).toBe(2);
    expect((await inbox(reader, 'unread=false')).page.total).toBe(3);

    const all = await ctx.http().post('/api/v1/notifications/read-all').set(reader.auth);
    expect(all.body).toEqual({ updated: 2 });
    expect(await count(reader)).toBe(0);
    expect(await count(team.owner)).toBe(others);
    expect((await ctx.http().get('/api/v1/notifications')).status).toBe(401);
  });
});
