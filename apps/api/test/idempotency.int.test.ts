import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openApiDocument } from '../src/openapi.js';
import {
  makeCategory,
  makeCustomer,
  makeProduct,
  makeStaff,
  makeSupplier,
  makeTeam,
  startContext,
  type Session,
  type Staff,
  type TestContext,
} from './helpers.js';

let ctx: TestContext;
let team: Staff;

beforeAll(async () => {
  ctx = await startContext();
  team = await makeTeam(ctx);
});
afterAll(() => ctx.close());

const send = (who: Session, key: string, path: string, body?: object) =>
  ctx.http().post(`/api/v1${path}`).set(who.auth).set('Idempotency-Key', key).send(body);

/** Everything a second record would show in: the books, the shelf, the events and the audit trail. */
async function footprint(): Promise<unknown> {
  const { rows } = await ctx.pool.query(
    `select (select count(*) from journal_entries) as entries,
            (select count(*) from inventory_movements) as movements,
            (select count(*) from audit_log) as audited,
            (select count(*) from outbox_events) as events`,
  );
  return rows[0];
}

const covered = new Set<string>();

/** Send it, lose the answer, send it again: the same answer, and nothing recorded twice. */
async function twice(who: Session, path: string, body?: object) {
  const key = randomUUID();
  const first = await send(who, key, path, body);
  expect([path, first.status, first.body.code]).toEqual([
    path,
    expect.toSatisfy((s) => s === 200 || s === 201),
    undefined,
  ]);
  const before = await footprint();
  const again = await send(who, key, path, body);
  expect(again.headers['idempotent-replay']).toBe('true');
  expect([again.status, again.body]).toEqual([first.status, first.body]);
  expect(await footprint()).toEqual(before);
  covered.add(path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, '{id}'));
  return first.body;
}

describe('a request that is sent again after a lost answer', () => {
  it('is recorded once, whatever it was', async () => {
    const { owner, manager, accountant, cashier } = team;
    const second = await makeStaff(ctx, 'manager');
    const supplierId = await makeSupplier(ctx, manager);
    const customerId = await makeCustomer(ctx, manager, 1_000_000);
    const p = await makeProduct(ctx, manager, await makeCategory(ctx, manager), {
      sellingPriceMinor: 2_000,
    });

    const order = {
      supplierId,
      items: [{ productId: p.id, orderedQty: 20, unitCostMinor: 1_000 }],
    };
    const purchase = await twice(manager, '/purchases', order);
    const itemId = purchase.items[0].id;
    // Half of it: the other half is still to come, so a second one would be taken in.
    await twice(manager, `/purchases/${purchase.id}/receive`, {
      items: [{ itemId, quantity: 10 }],
    });
    await twice(accountant, `/purchases/${purchase.id}/payments`, {
      amountMinor: 3_000,
      method: 'CASH',
    });
    await twice(manager, `/purchases/${purchase.id}/returns`, {
      reason: 'Two were broken',
      items: [{ purchaseItemId: itemId, quantity: 2 }],
    });
    const unwanted = await twice(manager, '/purchases', order);
    await twice(manager, `/purchases/${unwanted.id}/cancel`);

    const onCredit = await twice(cashier, '/sales', {
      customerId,
      paymentMethod: 'CREDIT',
      items: [{ productId: p.id, quantity: 4 }],
    });
    await twice(cashier, `/sales/${onCredit.id}/payments`, { amountMinor: 1_000, method: 'CASH' });
    await twice(manager, `/sales/${onCredit.id}/returns`, {
      reason: 'Wrong colour',
      refundMethod: 'CASH',
      items: [{ saleItemId: onCredit.items[0].id, quantity: 1, restockable: true }],
    });
    const mistake = await twice(cashier, '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: p.id, quantity: 1 }],
    });
    await twice(manager, `/sales/${mistake.id}/void`, { reason: 'Rung up by mistake' });

    const expense = await twice(accountant, '/expenses', {
      accountCode: '6000',
      description: 'Taxi',
      amountMinor: 15_000,
      paymentMethod: 'CASH',
    });
    await twice(manager, `/expenses/${expense.id}/void`, { reason: 'Entered in the wrong month' });

    const dropped = { productId: p.id, kind: 'DAMAGE', quantity: 1, cause: 'Dropped' };
    const damage = await twice(cashier, '/damage', dropped);
    await twice(manager, `/damage/${damage.id}/approve`, {});
    const other = await twice(cashier, '/damage', dropped);
    await twice(manager, `/damage/${other.id}/reject`, { note: 'It is only the box' });

    const count = await twice(manager, '/stock-audits', { productIds: [p.id] });
    await twice(cashier, `/stock-audits/${count.id}/counts`, {
      counts: [{ productId: p.id, physicalQty: 3 }],
    });
    await twice(manager, `/stock-audits/${count.id}/submit`);
    await twice(second, `/stock-audits/${count.id}/approve`);
    const dropIt = await twice(manager, '/stock-audits', { productIds: [p.id] });
    await twice(manager, `/stock-audits/${dropIt.id}/cancel`);

    // Above the limit the owner is asked, and asking twice is one question.
    const dear = await twice(accountant, '/expenses', {
      accountCode: '6000',
      description: 'Rent',
      amountMinor: 600_000,
      paymentMethod: 'CASH',
    });
    const rent = await twice(accountant, '/expenses', {
      accountCode: '6000',
      description: 'Rent once more',
      amountMinor: 700_000,
      paymentMethod: 'CASH',
    });
    const ask = async (id: string) =>
      (await send(manager, randomUUID(), `/expenses/${id}/void`, { reason: 'Paid twice' })).body
        .approvalId as string;
    const first = await ask(dear.id);
    expect(await ask(dear.id)).toBe(first);
    await twice(owner, `/approvals/${first}/approve`, {});
    await twice(manager, `/expenses/${dear.id}/void`, { reason: 'Paid twice' });
    await twice(owner, `/approvals/${await ask(rent.id)}/reject`, { note: 'That one is right' });

    // The books hold no such sum, so both of these leave a difference to decide.
    const wrong = await twice(cashier, '/cash-counts', { countedMinor: 987_654_321 });
    await twice(owner, `/cash-counts/${wrong.id}/reject`, { note: 'A slip of the pen' });
    const right = await twice(cashier, '/cash-counts', { countedMinor: 987_654_321 });
    await twice(owner, `/cash-counts/${right.id}/accept`, {});

    const sku = `TWICE-${randomUUID().slice(0, 8)}`;
    await twice(owner, '/import/inventory', {
      content: `sku,name,type,category,price,quantity,unit_cost\n${sku},Pen,STATIONERY,Pens,10,5,4`,
      dryRun: false,
    });
  });

  it('leaves out no route that takes a key', () => {
    const paths = openApiDocument()['paths'] as Record<
      string,
      { post?: { parameters?: { in: string; name: string }[] } }
    >;
    const documented = Object.entries(paths)
      .filter(([, ops]) => ops.post?.parameters?.some((q) => q.name === 'idempotency-key'))
      .map(([path]) => path.replace('/api/v1', ''));
    // These two can happen once in a database, so they are sent twice in the tests of their own.
    const elsewhere = ['/opening-balances', '/accounting/close-year'];
    expect(documented.sort()).toEqual([...covered, ...elsewhere].sort());
  });

  it('is refused when it asks for something else, or on another route', async () => {
    const taxi = {
      accountCode: '6000',
      description: 'Taxi',
      amountMinor: 15_000,
      paymentMethod: 'CASH',
    };
    const key = randomUUID();
    const first = await send(team.manager, key, '/expenses', taxi);
    expect(first.status).toBe(201);
    const more = await send(team.manager, key, '/expenses', { ...taxi, amountMinor: 16_000 });
    expect([more.status, more.body.code]).toEqual([422, 'idempotency-key-reuse']);
    const elsewhere = await send(team.manager, key, `/expenses/${first.body.id}/void`, taxi);
    expect(elsewhere.status).toBe(400);
    const voided = await send(team.manager, key, `/expenses/${first.body.id}/void`, {
      reason: 'Same key, other route',
    });
    expect([voided.status, voided.body.code]).toEqual([422, 'idempotency-key-reuse']);
    // The key belongs to the person who used it.
    expect((await send(team.owner, key, '/expenses', taxi)).body.id).not.toBe(first.body.id);
  });

  it('may use its key again when it was refused the first time', async () => {
    const p = await makeProduct(ctx, team.manager, await makeCategory(ctx, team.manager));
    const key = randomUUID();
    const sale = { paymentMethod: 'CASH', items: [{ productId: p.id, quantity: 1 }] };
    const refused = await send(team.cashier, key, '/sales', sale);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const again = await send(team.cashier, key, '/sales', sale);
    expect(again.body.code).toBe(refused.body.code);
    expect(again.headers['idempotent-replay']).toBeUndefined();
  });
});
