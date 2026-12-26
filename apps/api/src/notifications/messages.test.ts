import { describe, expect, it } from 'vitest';
import { stockMessage, yearClosedMessage, type StockChange } from './messages.js';

const change = (over: Partial<StockChange> = {}): StockChange => ({
  productId: '0198c0de-0000-7000-8000-000000000001',
  name: 'Pen',
  before: 6,
  after: 5,
  stock: 5,
  reorderPoint: 5,
  reorderQty: 20,
  ...over,
});

describe('what a stock movement says', () => {
  it('speaks once: when the reorder point is reached, and when nothing is left', () => {
    expect(stockMessage([change()])).toEqual({
      kind: 'LOW_STOCK',
      title: 'Pen is running low',
      body: '5 left; the reorder point is 5. Suggested order: 20.',
      link: '/products/0198c0de-0000-7000-8000-000000000001',
    });
    expect(stockMessage([change({ before: 7, after: 6, stock: 6 })])).toBeNull();
    expect(stockMessage([change({ before: 5, after: 4, stock: 4 })])).toBeNull();
    expect(stockMessage([change({ before: 1, after: 0, stock: 0 })])).toMatchObject({
      kind: 'OUT_OF_STOCK',
      title: 'Pen is out of stock',
    });
    expect(stockMessage([])).toBeNull();
  });

  it('also speaks about a product without a reorder point when the last one goes', () => {
    expect(stockMessage([change({ before: 1, after: 0, stock: 0, reorderPoint: 0 })])?.kind).toBe(
      'OUT_OF_STOCK',
    );
  });

  it('says how it is now, and nothing when the shelf was filled up again', () => {
    expect(stockMessage([change({ stock: 2 })])?.body).toContain('2 left');
    expect(stockMessage([change({ stock: 30 })])).toBeNull();
    // Sold out since then: the sale that took the last one says so.
    expect(stockMessage([change({ stock: 0 })])).toBeNull();
  });

  it('puts several products in one message, what is gone first', () => {
    const many = [
      change({ name: 'Book' }),
      change({ name: 'Pen', before: 2, after: 0, stock: 0 }),
      change({ name: 'Never low', before: 90, after: 80, stock: 80 }),
    ];
    expect(stockMessage(many)).toEqual({
      kind: 'OUT_OF_STOCK',
      title: '2 products need reordering',
      body: 'Pen (none left), Book (5 left).',
      link: '/alerts',
    });
    const dozen = Array.from({ length: 12 }, (_, i) => change({ name: `P${i}` }));
    expect(stockMessage(dozen)?.body).toMatch(/ and 2 more\.$/);
  });
});

describe('what a closed year says', () => {
  const close = { fiscalYear: 2025, closedThrough: '2025-12-31' };
  it('names the profit, the loss, or neither', () => {
    expect(yearClosedMessage({ ...close, netProfitMinor: 123_456_78 })).toMatchObject({
      title: 'The books for 2025 are closed',
      body: 'The profit of 123,456.78 birr went to retained earnings. Nothing can be recorded on or before 2025-12-31 any more.',
    });
    expect(yearClosedMessage({ ...close, netProfitMinor: -5_00 }).body).toContain(
      'loss of 5.00 birr',
    );
    expect(yearClosedMessage({ ...close, netProfitMinor: 0 }).body).toContain('no profit or loss');
  });
});
