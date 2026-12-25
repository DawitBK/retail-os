import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COST_FIELDS } from '../src/common/shop-rules.js';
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
