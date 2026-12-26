import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COST_FIELDS } from '../src/common/shop-rules.js';
import { useClock } from '../src/common/time.js';
import { OutboxDispatcher } from '../src/notifications/outbox.dispatcher.js';
import { openApiDocument } from '../src/openapi.js';
import {
  makeCategory,
  makeProduct,
  makeStaff,
  makeSupplier,
  makeTeam,
  startContext,
  stockUp,
  type ProductInfo,
  type Session,
  type Staff,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let team: Staff;
let supplierId: string;
let categoryId: string;

beforeAll(async () => {
  ctx = await startContext();
  team = await makeTeam(ctx);
  supplierId = await makeSupplier(ctx, team.manager);
  categoryId = await makeCategory(ctx, team.manager);
});
afterAll(() => ctx.close());

async function product(quantity: number, cost: number, price: number): Promise<ProductInfo> {
  const p = await makeProduct(ctx, team.manager, categoryId, { sellingPriceMinor: price });
  await stockUp(ctx, team.manager, supplierId, [
    { productId: p.id, quantity, unitCostMinor: cost },
  ]);
  return p;
}
const get = (who: Session, path: string, on = ctx) => on.http().get(`/api/v1${path}`).set(who.auth);
const post = (who: Session, path: string, body: object = {}, on = ctx) =>
  on.http().post(`/api/v1${path}`).set(who.auth).send(body);

const outcomeOf = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

describe('what goods cost', () => {
  it('is empty in every answer to a cashier, and filled in for the others', async () => {
    const p = await product(5, 61_357, 120_000);
    const sale = await post(team.cashier, '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: p.id, quantity: 1 }],
    });
    expect(sale.status).toBe(201);
    const seen = [
      sale,
      await get(team.cashier, `/sales/${sale.body.id}`),
      await get(team.cashier, '/sales'),
      await get(team.cashier, `/products/${p.id}`),
      await get(team.cashier, `/products?q=${p.sku}`),
    ];
    for (const r of seen) {
      expect(r.status).toBeLessThan(300);
      expect(JSON.stringify(r.body)).not.toMatch(/61357|58643|245428/);
    }
    expect(seen[1]!.body).toMatchObject({ cogsMinor: null, grossProfitMinor: null });
    expect(seen[1]!.body.items[0]).toMatchObject({ lineCogsMinor: null, lineTotalMinor: 120_000 });
    expect(seen[3]!.body).toMatchObject({
      wacMinor: null,
      stockValueMinor: null,
      negativeMargin: null,
      currentStock: 4,
    });
    for (const who of [team.owner, team.manager, team.accountant]) {
      expect((await get(who, `/sales/${sale.body.id}`)).body.grossProfitMinor).toBe(58_643);
      expect((await get(who, `/products/${p.id}`)).body.wacMinor).toBe(61_357);
    }
  });

  it('cannot be asked for in a roundabout way', async () => {
    expect((await get(team.cashier, '/products?negativeMargin=true')).status).toBe(403);
    expect((await get(team.manager, '/products?negativeMargin=true')).status).toBe(200);
  });

  it('stays empty in an answer that is given again', async () => {
    const p = await product(5, 61_357, 120_000);
    const send = () =>
      post(team.cashier, '/sales', {
        paymentMethod: 'CASH',
        items: [{ productId: p.id, quantity: 1 }],
      }).set('Idempotency-Key', `costs-${p.id}`);
    await send();
    const again = await send();
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body.cogsMinor).toBeNull();
  });

  it('has no other name in the answers a cashier can get', () => {
    const doc = openApiDocument() as {
      paths: Record<string, Record<string, { summary: string; responses: unknown }>>;
      components?: { schemas?: Record<string, unknown> };
    };
    const names = new Set<string>();
    const visited = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'properties') Object.keys(value as object).forEach((n) => names.add(n));
        if (key === '$ref' && !visited.has(value as string)) {
          visited.add(value as string);
          walk(doc.components?.schemas?.[(value as string).split('/').at(-1)!]);
        }
        walk(value);
      }
    };
    for (const ops of Object.values(doc.paths)) {
      for (const op of Object.values(ops)) {
        if (/Any signed-in staff member|or cashier/.test(op.summary)) walk(op.responses);
      }
    }
    expect(names).toContain('lineTotalMinor');
    const aboutCost = [...names].filter(
      (n) => /cost|cogs|profit|margin|wac|loss|value/i.test(n) && n !== 'seesCosts',
    );
    expect(aboutCost.length).toBeGreaterThan(5);
    for (const name of aboutCost) expect([...COST_FIELDS]).toContain(name);
  });

  it('can be shown to cashiers by a shop that wants to', async () => {
    const open = await startContext({ CASHIERS_SEE_COSTS: 'true' });
    try {
      const p = await product(5, 61_357, 120_000);
      expect((await get(team.cashier, `/products/${p.id}`, open)).body.wacMinor).toBe(61_357);
      expect((await get(team.cashier, '/me', open)).body.seesCosts).toBe(true);
      expect((await get(team.cashier, '/me')).body.seesCosts).toBe(false);
    } finally {
      await open.close();
    }
  });
});

describe('the pages of the shop floor', () => {
  it('show a cashier the damage they reported, and nobody else’s', async () => {
    const p = await product(5, 1_000, 2_000);
    const other = await makeStaff(ctx, 'cashier');
    const report = (who: Session) =>
      post(who, '/damage', { productId: p.id, kind: 'DAMAGE', quantity: 1, cause: 'Dropped it' });
    const mine = (await report(team.cashier)).body;
    const theirs = (await report(other)).body;
    const list = await get(team.cashier, `/damage?productId=${p.id}`);
    expect(list.body.items.map((d: { id: string }) => d.id)).toEqual([mine.id]);
    expect((await get(team.cashier, `/damage/${mine.id}`)).status).toBe(200);
    expect((await get(team.cashier, `/damage/${theirs.id}`)).status).toBe(404);
    expect((await get(team.manager, `/damage?productId=${p.id}`)).body.items).toHaveLength(2);
  });

  it('show a cashier the counts that are going on, until they are handed in', async () => {
    const p = await product(5, 1_000, 2_000);
    const audit = (await post(team.manager, '/stock-audits', { productIds: [p.id] })).body;
    const ids = async () =>
      (await get(team.cashier, '/stock-audits?limit=100')).body.items.map(
        (a: { id: string }) => a.id,
      );
    expect(await ids()).toContain(audit.id);
    const counted = await post(team.cashier, `/stock-audits/${audit.id}/counts`, {
      counts: [{ productId: p.id, physicalQty: 4 }],
    });
    expect(counted.status).toBe(200);
    expect((await get(team.cashier, `/stock-audits/${audit.id}`)).status).toBe(200);
    await post(team.manager, `/stock-audits/${audit.id}/submit`);
    expect(await ids()).not.toContain(audit.id);
    expect((await get(team.cashier, `/stock-audits/${audit.id}`)).status).toBe(404);
  });
});

describe('the owner’s approval', () => {
  // The limit is 5,000 birr, so 500,000 santim.
  const NEEDED = { status: 403, code: 'owner-approval-required' };
  const outcome = (r: { status: number; body: { code?: string } }) => ({
    status: r.status,
    code: r.body.code,
  });
  const sellFor = (who: Session, id: string, unitPriceMinor: number, quantity = 1) =>
    post(who, '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: id, quantity, unitPriceMinor }],
    });
  const decide = (id: string, what: 'approve' | 'reject', who = team.owner) =>
    post(who, `/approvals/${id}/${what}`, what === 'reject' ? { note: 'Not this time' } : {});
  const later = async <T>(hours: number, work: () => Promise<T>): Promise<T> => {
    const restore = useClock(() => new Date(Date.now() + hours * 3_600_000));
    try {
      return await work();
    } finally {
      restore();
    }
  };

  it('is asked for a discount above the limit, and lets exactly that one through, once', async () => {
    const p = await product(20, 100_000, 900_000);
    expect((await sellFor(team.manager, p.id, 400_000)).status).toBe(201); // 5,000 birr less
    const asked = await sellFor(team.manager, p.id, 399_999);
    expect(outcome(asked)).toEqual(NEEDED);
    expect(asked.body.detail).toContain('5,000.00 birr');
    expect(asked.body.detail).toContain('The owner has been asked');
    // Nothing was sold.
    expect((await get(team.manager, `/products/${p.id}`)).body.currentStock).toBe(19);

    const again = await sellFor(team.manager, p.id, 399_999);
    expect(again.body.approvalId).toBe(asked.body.approvalId);
    expect(again.body.detail).toContain('asked already');

    expect((await decide(asked.body.approvalId, 'approve', team.manager)).status).toBe(403);
    expect((await decide(asked.body.approvalId, 'approve')).status).toBe(200);
    // Not for a colleague, not for a lower price, not for two.
    const colleague = await makeStaff(ctx, 'manager');
    expect(outcome(await sellFor(colleague, p.id, 399_999))).toEqual(NEEDED);
    expect(outcome(await sellFor(team.manager, p.id, 300_000))).toEqual(NEEDED);
    expect(outcome(await sellFor(team.manager, p.id, 399_999, 2))).toEqual(NEEDED);

    expect((await sellFor(team.manager, p.id, 399_999)).status).toBe(201);
    expect(outcome(await sellFor(team.manager, p.id, 399_999))).toEqual(NEEDED);
  });

  it('does not stand in the owner’s own way', async () => {
    const p = await product(5, 100_000, 900_000);
    const sale = await sellFor(team.owner, p.id, 1_000);
    expect(sale.status).toBe(201);
    const full = (await sellFor(team.cashier, p.id, 900_000)).body;
    expect((await post(team.owner, `/sales/${full.id}/void`, { reason: 'Mistake' })).status).toBe(
      200,
    );
  });

  it('is asked for a refund that adds up to more than the limit in pieces', async () => {
    const p = await product(5, 100_000, 300_000);
    const sale = (
      await post(team.cashier, '/sales', {
        paymentMethod: 'CASH',
        items: [{ productId: p.id, quantity: 3 }],
      })
    ).body;
    const giveBack = () =>
      post(team.manager, `/sales/${sale.id}/returns`, {
        reason: 'It does not work',
        refundMethod: 'CASH',
        items: [{ saleItemId: sale.items[0].id, quantity: 1, restockable: false }],
      });
    expect((await giveBack()).status).toBe(201);
    const asked = await giveBack();
    expect(outcome(asked)).toEqual(NEEDED);
    await decide(asked.body.approvalId, 'approve');
    expect((await giveBack()).status).toBe(201);
  });

  it('is asked for a void, and an answer of no is an answer', async () => {
    const p = await product(5, 100_000, 600_000);
    const sale = (await sellFor(team.cashier, p.id, 600_000)).body;
    const undo = () => post(team.manager, `/sales/${sale.id}/void`, { reason: 'Rung up twice' });
    const asked = await undo();
    expect(outcome(asked)).toEqual(NEEDED);
    expect((await decide(asked.body.approvalId, 'reject')).body.status).toBe('REJECTED');
    expect(outcome(await decide(asked.body.approvalId, 'approve')).status).toBe(409);
    const second = await undo();
    expect(outcome(second)).toEqual(NEEDED);
    expect(second.body.approvalId).not.toBe(asked.body.approvalId);
    expect((await get(team.manager, `/sales/${sale.id}`)).body.status).toBe('COMPLETED');
  });

  it('is good for a day', async () => {
    const p = await product(5, 100_000, 600_000);
    const sale = (await sellFor(team.cashier, p.id, 600_000)).body;
    const undo = () => post(team.manager, `/sales/${sale.id}/void`, { reason: 'Rung up twice' });
    const { approvalId } = (await undo()).body;
    await decide(approvalId, 'approve');
    await later(25, async () => {
      const listed = (await get(team.manager, '/approvals?status=EXPIRED&limit=100')).body.items;
      expect(listed.map((a: { id: string }) => a.id)).toContain(approvalId);
      const renewed = await undo();
      expect(outcome(renewed)).toEqual(NEEDED);
      expect(renewed.body.approvalId).not.toBe(approvalId);
    });
  });

  it('is heard by the owner, and the answer by the person who asked', async () => {
    const tick = () => ctx.app.get(OutboxDispatcher).tick();
    const inbox = async (who: Session) =>
      (await get(who, '/notifications?limit=100')).body.items as { kind: string; body: string }[];
    const p = await product(5, 100_000, 600_000);
    const sale = (await sellFor(team.cashier, p.id, 600_000)).body;
    const manager = await makeStaff(ctx, 'manager');
    const { approvalId } = (
      await post(manager, `/sales/${sale.id}/void`, { reason: 'Rung up twice' })
    ).body;
    await tick();
    const news = (await inbox(team.owner)).find(
      (n) => n.kind === 'APPROVAL_NEEDED' && n.body.includes(sale.number),
    );
    expect(news).toMatchObject({ kind: 'APPROVAL_NEEDED' });
    expect(news!.body).toContain(sale.number);
    expect(news!.body).toContain('Rung up twice');
    await decide(approvalId, 'approve');
    await tick();
    expect((await inbox(manager)).filter((n) => n.kind === 'APPROVAL_DECIDED')).toHaveLength(1);
    expect((await inbox(team.manager)).some((n) => n.kind === 'APPROVAL_NEEDED')).toBe(false);

    const own = (await get(manager, '/approvals')).body.items;
    expect(own).toMatchObject([{ id: approvalId, status: 'APPROVED', amountMinor: 600_000 }]);
    expect((await get(team.owner, '/approvals')).body.page.total).toBeGreaterThan(1);
    expect((await get(team.cashier, '/approvals')).status).toBe(403);
  });

  it('is what the shop sets: another amount, always, or never', async () => {
    const outcomes: number[] = [];
    for (const limit of ['100', '0', 'off']) {
      const own = await startContext({ OWNER_APPROVAL_ABOVE: limit });
      try {
        const p = await product(5, 1_000, 9_000_000);
        const sell = (unitPriceMinor: number) =>
          post(
            team.manager,
            '/sales',
            { paymentMethod: 'CASH', items: [{ productId: p.id, quantity: 1, unitPriceMinor }] },
            own,
          );
        const less = { '100': [10_000, 10_001], '0': [0, 1], off: [8_000_000, 8_900_000] }[limit]!;
        for (const by of less) outcomes.push((await sell(9_000_000 - by)).status);
      } finally {
        await own.close();
      }
    }
    expect(outcomes).toEqual([201, 403, 201, 403, 201, 201]);
  });
});

describe('the cash count at closing', () => {
  const count = (who: Session, countedMinor: number, on = ctx) =>
    post(who, '/cash-counts', { countedMinor }, on);
  const inTheBooks = async () => {
    const accounts = (
      await get(team.owner, '/accounting/trial-balance?from=2020-01-01&to=2100-01-01')
    ).body.accounts as { code: string; closingMinor: number }[];
    const of = (code: string) => accounts.find((a) => a.code === code)?.closingMinor ?? 0;
    return { cash: of('1000'), differences: of('6130') };
  };
  const cashAlerts = async (on = ctx, who = team.owner) =>
    (await get(who, '/alerts', on)).body.alerts
      .map((a: { type: string }) => a.type)
      .filter((t: string) => t.startsWith('CASH_'));

  it('says what is missing to the office, and nothing to the cashier who counted', async () => {
    const { cash, differences } = await inTheBooks();
    const r = await count(team.cashier, cash - 20_000);
    expect(r.status).toBe(201);
    const blind = { expectedMinor: null, differenceMinor: null, status: null };
    expect(r.body).toMatchObject({ countedMinor: cash - 20_000, ...blind });
    expect(JSON.stringify((await get(team.cashier, '/cash-counts')).body.items)).not.toMatch(
      new RegExp(`${cash}|20000|PENDING`),
    );
    const filtered = (await get(team.cashier, '/cash-counts?status=BALANCED')).body;
    expect(filtered.page.total).toBe(1);
    expect((await get(team.accountant, '/cash-counts')).body.items[0]).toMatchObject({
      expectedMinor: cash,
      differenceMinor: -20_000,
      status: 'PENDING',
    });
    expect(await cashAlerts()).toEqual(['CASH_DIFFERENCE']);
    // Nothing is booked by counting.
    expect(await inTheBooks()).toEqual({ cash, differences });

    expect((await post(team.cashier, `/cash-counts/${r.body.id}/accept`)).status).toBe(403);
    const accepted = await post(team.manager, `/cash-counts/${r.body.id}/accept`);
    expect(accepted.body).toMatchObject({ status: 'ACCEPTED', differenceMinor: -20_000 });
    expect(await inTheBooks()).toEqual({ cash: cash - 20_000, differences: differences + 20_000 });
    expect((await post(team.owner, `/cash-counts/${r.body.id}/accept`)).status).toBe(409);
    expect(await cashAlerts()).toEqual([]);
    const again = await count(team.manager, cash - 20_000);
    expect(again.body).toMatchObject({ status: 'BALANCED', differenceMinor: 0 });
  });

  it('takes too much cash into the books as well, and a large difference only from the owner', async () => {
    const before = await inTheBooks();
    const { id } = (await count(team.cashier, before.cash + 500_001)).body;
    const refused = await post(team.manager, `/cash-counts/${id}/accept`);
    expect(outcomeOf(refused)).toEqual([403, 'owner-only']);
    expect((await post(team.owner, `/cash-counts/${id}/accept`)).status).toBe(200);
    expect(await inTheBooks()).toEqual({
      cash: before.cash + 500_001,
      differences: before.differences - 500_001,
    });
    const small = (await count(team.cashier, before.cash + 1_000_001)).body;
    expect((await post(team.manager, `/cash-counts/${small.id}/accept`)).status).toBe(200);
  });

  it('is decided by someone else than the manager who counted, and booked as it was counted', async () => {
    const { cash } = await inTheBooks();
    const own = (await count(team.manager, cash - 100)).body;
    const refused = await post(team.manager, `/cash-counts/${own.id}/accept`);
    expect(outcomeOf(refused)).toEqual([403, 'self-approval']);
    // Selling goes on while the count waits: the difference stays what it was.
    const p = await product(5, 1_000, 5_000);
    await post(team.cashier, '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: p.id, quantity: 1 }],
    });
    const second = await makeStaff(ctx, 'manager');
    expect((await post(second, `/cash-counts/${own.id}/accept`)).status).toBe(200);
    expect((await inTheBooks()).cash).toBe(cash + 5_000 - 100);
    // The owner has nobody to ask.
    const theirs = (await count(team.owner, cash)).body;
    expect((await post(team.owner, `/cash-counts/${theirs.id}/accept`)).status).toBe(200);
  });

  it('is counted again after a mistake, and the new count takes the place of the old', async () => {
    const before = await inTheBooks();
    const wrong = (await count(team.cashier, before.cash * 10 + 1)).body;
    const no = await post(team.manager, `/cash-counts/${wrong.id}/reject`, { note: 'One nought' });
    expect(no.body).toMatchObject({ status: 'REJECTED', decisionNote: 'One nought' });
    const first = (await count(team.cashier, before.cash - 7)).body;
    const both = await Promise.all([
      count(team.cashier, before.cash - 8),
      count(team.cashier, before.cash - 9),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    const items = (await get(team.manager, '/cash-counts?limit=3')).body.items as {
      id: string;
      status: string;
    }[];
    expect(items.map((c) => c.status).sort()).toEqual(['PENDING', 'REPLACED', 'REPLACED']);
    expect((await post(team.manager, `/cash-counts/${first.id}/accept`)).status).toBe(409);
    expect(await inTheBooks()).toEqual(before);
    await count(team.cashier, before.cash);
  });

  it('is asked for when the day is over and cash has moved, unless the shop turned that off', async () => {
    const p = await product(5, 1_000, 5_000);
    const sell = () =>
      post(team.cashier, '/sales', {
        paymentMethod: 'CASH',
        items: [{ productId: p.id, quantity: 1 }],
      });
    await sell();
    expect(await cashAlerts()).toEqual([]);
    const tomorrow = async <T>(work: () => Promise<T>) => {
      const restore = useClock(() => new Date(Date.now() + 24 * 3_600_000));
      try {
        return await work();
      } finally {
        restore();
      }
    };
    // Office sessions last long enough to look the next day.
    expect(await tomorrow(() => cashAlerts())).toEqual(['CASH_NOT_COUNTED']);
    await count(team.cashier, (await inTheBooks()).cash);
    expect(await tomorrow(() => cashAlerts())).toEqual([]);
    await sell();
    const quiet = await startContext({ CASH_COUNT_REMINDER: 'false' });
    try {
      expect(await tomorrow(() => cashAlerts(quiet))).toEqual([]);
    } finally {
      await quiet.close();
    }
  });

  it('is not for the accountant to hand in', async () => {
    expect((await count(team.accountant, 1)).status).toBe(403);
    expect((await count(team.cashier, -1)).status).toBe(400);
  });
});
