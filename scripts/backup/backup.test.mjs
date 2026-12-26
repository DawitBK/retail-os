import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { differences, shrunk, unsound } from './fingerprint.mjs';
import { connectionFrom, ident, literal } from './postgres.mjs';
import { planRotation } from './rotation.mjs';
import { backupName, parseName } from './store.mjs';

const at = (date, good = true) => ({ name: date, at: `${date}T02-00-00Z`, good });
const names = (list) => list.map((b) => b.name);

describe('which old backups may go', () => {
  it('keeps the newest ones and the newest of each month', () => {
    const all = [
      '2026-10-30',
      '2026-10-31',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
    ];
    const plan = planRotation(
      all.map((d) => at(d)),
      { keep: 2, keepMonthly: 3 },
    );
    assert.deepEqual(names(plan.keep), ['2026-12-02', '2026-12-01', '2026-11-30', '2026-10-31']);
    assert.deepEqual(names(plan.remove), ['2026-11-29', '2026-10-30']);
  });

  it('never counts a damaged copy as one that is kept, and never removes it', () => {
    const plan = planRotation(
      [at('2026-12-03', false), at('2026-12-02', false), at('2026-12-01')],
      {
        keep: 1,
        keepMonthly: 0,
      },
    );
    assert.deepEqual(names(plan.keep), ['2026-12-01']);
    assert.deepEqual(plan.remove, []);
    assert.deepEqual(names(plan.damaged), ['2026-12-03', '2026-12-02']);
  });

  it('refuses to keep nothing', () => {
    assert.throws(() => planRotation([at('2026-12-01')], { keep: 0, keepMonthly: 0 }));
  });
});

const print = (change = {}) => ({
  tables: [
    { table: 'public.journal_lines', rows: 4, checksum: '10' },
    { table: 'public.products', rows: 2, checksum: '20' },
  ],
  guards: [{ table: 'public.journal_lines', name: 'journal_lines_immutable', enabled: true }],
  books: {
    trialBalance: [
      { code: '1000', debit: '9007199254740993', credit: '0' },
      { code: '3000', debit: '0', credit: '9007199254740993' },
    ],
    unbalancedEntries: 0,
    stockNotExplainedByMovements: 0,
    closedThrough: '2025-12-31',
  },
  ...change,
});

describe('comparing a copy with the original', () => {
  it('accepts an identical copy', () => {
    assert.deepEqual(differences(print(), print()), []);
    assert.deepEqual(unsound(print()), []);
  });

  it('names a table that is missing, shorter, longer or different', () => {
    const [lines, products] = print().tables;
    assert.match(differences(print(), print({ tables: [lines] }))[0], /products is missing/);
    const short = print({ tables: [{ ...lines, rows: 3 }, products] });
    assert.match(differences(print(), short)[0], /3 rows instead of 4/);
    const edited = print({ tables: [lines, { ...products, checksum: '21' }] });
    assert.match(differences(print(), edited)[0], /content of public.products is different/);
    const extra = { table: 'public.other', rows: 0, checksum: '0' };
    assert.match(differences(print(), print({ tables: [...print().tables, extra] }))[0], /other/);
  });

  it('notices a guard that is gone or switched off, and a balance that moved', () => {
    assert.match(differences(print(), print({ guards: [] }))[0], /missing guard/);
    const off = print({ guards: [{ ...print().guards[0], enabled: false }] });
    assert.match(differences(print(), off)[0], /missing guard/);
    assert.match(unsound(off)[0], /switched off/);
    const books = { ...print().books, closedThrough: null };
    assert.match(differences(print(), print({ books }))[0], /closed period/);
  });

  it('compares amounts exactly, also beyond what a floating-point number can hold', () => {
    const trialBalance = [
      { code: '1000', debit: '9007199254740993', credit: '0' },
      { code: '3000', debit: '0', credit: '9007199254740992' },
    ];
    assert.match(
      unsound(print({ books: { ...print().books, trialBalance } }))[0],
      /trial balance does not balance/,
    );
  });

  it('notices books that got shorter, and lets other tables shrink', () => {
    const [lines, products] = print().tables;
    assert.deepEqual(shrunk(print(), print({ tables: [lines, { ...products, rows: 1 }] })), []);
    assert.equal(shrunk(print(), print({ tables: [{ ...lines, rows: 3 }, products] })).length, 1);
    assert.equal(shrunk(print(), print({ tables: [products] })).length, 1);
  });
});

describe('names and addresses', () => {
  it('reads back the name it gives a backup', () => {
    const name = backupName('my shop_1', new Date('2026-12-25T05:02:35.678Z'));
    assert.equal(name, 'retail-os_my-shop_1_2026-12-25T05-02-35Z');
    assert.deepEqual(parseName(name), { database: 'my-shop_1', at: '2026-12-25T05-02-35Z' });
    assert.equal(parseName(`.partial-${name}`), null);
    assert.equal(parseName('holiday photos'), null);
  });

  it('takes a database address apart and refuses one that is not', () => {
    assert.deepEqual(connectionFrom('postgres://me:p%40ss@db.test/shop?sslmode=require'), {
      host: 'db.test',
      port: '5432',
      user: 'me',
      password: 'p@ss',
      sslmode: 'require',
      database: 'shop',
    });
    for (const bad of [undefined, 'shop', 'https://db.test/shop', 'postgres://db.test']) {
      assert.throws(() => connectionFrom(bad), { name: 'Error' });
    }
  });

  it('quotes names and values', () => {
    assert.equal(ident('a"b'), '"a""b"');
    assert.equal(literal("O'Neil"), "'O''Neil'");
  });
});
