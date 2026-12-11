import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/auth.service.js';
import { addDays, configureTimezone } from '../src/common/time.js';
import { runMigrations } from '../src/db/migrate.js';
import { lastTradingDay, seedDemo } from '../src/seed/demo.js';

/**
 * A demo that is left alone goes stale (every "last 30 days" panel empties once the newest sale is a month old), so the
 * seed can carry a finished demo forward. Tests cannot wait for days to pass, so the first seed is told that its "today"
 * was a while ago (`endDate`), and the top-up then catches up to the real today.
 */
const DAYS = 40;
const GAP = 15;
const TZ = 'Africa/Addis_Ababa';
let admin: pg.Pool;
let pool: pg.Pool;
let app: INestApplicationContext;

const base = new URL(process.env['DATABASE_URL']!);
const NAME = 'retail_topup_test';
const urlFor = (db: string) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};
const scalar = async (text: string, values: unknown[] = []) =>
  (await pool.query(text, values)).rows[0];
const quiet = () => undefined;
const staffEmailDomain = 'seed.test';

const oldEnd = addDays(lastTradingDay(), -GAP);
/** A fingerprint of everything dated on or before the day the first seed stopped: it must not change when the demo is carried forward. */
const historyFingerprint = () =>
  scalar(
    `select
       (select count(*)::int from sales where (sale_date at time zone $1)::date <= $2::date) as sales,
       (select md5(coalesce(string_agg(id::text || ':' || number::text || ':' || total_minor::text || ':' || sale_date::text, ',' order by number), ''))
          from sales where (sale_date at time zone $1)::date <= $2::date) as sales_md5,
       (select count(*)::int from journal_entries where entry_date <= $2::date) as entries,
       (select count(*)::int from purchases where order_date <= $2::date) as purchases,
       (select count(*)::int from expenses where expense_date <= $2::date) as expenses`,
    [TZ, oldEnd],
  );

const DAILY_RUNS = 5;
let beforeTopUp: Awaited<ReturnType<typeof historyFingerprint>>;
const dailyRuns: Awaited<ReturnType<typeof seedDemo>>[] = [];
let carried: Awaited<ReturnType<typeof seedDemo>>;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: urlFor('postgres'), max: 1 });
  await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`, [
    NAME,
  ]);
  await admin.query(`drop database if exists "${NAME}"`);
  await admin.query(`create database "${NAME}"`);
  const version = (await admin.query(`select current_setting('server_version_num')::int as v`))
    .rows[0].v;
  pool = new pg.Pool({ connectionString: urlFor(NAME), max: 3 });
  if (version < 180000) {
    await pool.query(`create or replace function uuidv7() returns uuid language sql volatile as $$
      select encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3) from 1 for 6), 52, 1), 53, 1), 'hex')::uuid $$`);
  }
  await runMigrations(urlFor(NAME));
  await pool.query(
    `insert into users (email, password_hash, first_name, last_name, role) values ('owner@seed.test', $1, 'Seed', 'Owner', 'owner')`,
    [await hashPassword('correct horse battery staple')],
  );
  configureTimezone(TZ);
  app = await NestFactory.createApplicationContext(
    AppModule.register(urlFor(NAME), {
      jwtSecret: 'test-secret-test-secret-test-secret-123456',
      accessTtlSeconds: 900,
      refreshTtlSeconds: 86400,
    }),
    { logger: false },
  );
  // The first seed, as if it had been run GAP days ago.
  const first = await seedDemo(app, {
    days: DAYS,
    endDate: oldEnd,
    log: quiet,
    staffPassword: 'a long staff passphrase',
    staffEmailDomain,
  });
  expect(first.alreadySeeded).toBe(false);
  for (const c of first.checks) expect(c, c.name).toMatchObject({ ok: true });
  beforeTopUp = await historyFingerprint();
  // A hosted demo is kept current by a daily run, so first: five runs one day apart, as the daily job would make them.
  for (let i = 1; i <= DAILY_RUNS; i += 1) {
    dailyRuns.push(
      await seedDemo(app, {
        days: DAYS,
        topUp: true,
        endDate: addDays(oldEnd, i),
        log: quiet,
        staffEmailDomain,
      }),
    );
  }
  // Then one run that catches up the rest of the way to the real today.
  carried = await seedDemo(app, { days: DAYS, topUp: true, log: quiet, staffEmailDomain });
}, 280_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await admin?.end();
});

describe('carrying a finished demo forward', () => {
  it('replays the missing days and every consistency check passes', () => {
    expect(carried.alreadySeeded).toBe(false);
    expect(carried.days).toBe(DAYS + GAP);
    for (const c of carried.checks) expect(c, c.name).toMatchObject({ ok: true });
    expect(carried.counts['sales']).toBeGreaterThan((GAP - DAILY_RUNS) * 3);
    expect(carried.counts['skipped']).toBe(0);
  });

  it('a daily run adds exactly one day, and a run each day keeps the ordinary rhythm', () => {
    expect(dailyRuns.map((r) => r.days)).toEqual(
      Array.from({ length: DAILY_RUNS }, (_, i) => DAYS + i + 1),
    );
    for (const run of dailyRuns) {
      expect(run.alreadySeeded).toBe(false);
      for (const c of run.checks) expect(c, c.name).toMatchObject({ ok: true });
      expect(run.counts['sales']).toBeGreaterThan(0);
    }
    // The one-off picture a first seed leaves in its last days (a damage report on each of the last two days, say) is
    // for that seed alone. If every daily run counted as "the last day" there would be a report a day: five here, not one.
    const reports = dailyRuns.reduce((sum, r) => sum + (r.counts['damageReports'] ?? 0), 0);
    expect(reports).toBeLessThanOrEqual(2);
  });

  it('reaches today, never goes past it, and keeps the first day', async () => {
    const today = lastTradingDay();
    const range = await scalar(
      `select min((sale_date at time zone $1)::date)::text as first, max((sale_date at time zone $1)::date)::text as last from sales`,
      [TZ],
    );
    expect(range.first).toBe(addDays(oldEnd, -(DAYS - 1)));
    expect(range.last).toBe(today);
    expect((await scalar(`select count(*)::int as n from sales where sale_date > now()`)).n).toBe(
      0,
    );
  });

  it('does not rewrite the history that was already there', async () => {
    expect(await historyFingerprint()).toEqual(beforeTopUp);
  });

  it('keeps the books and the stock in agreement with each other', async () => {
    const drift =
      await scalar(`select count(*)::int as n from products p where p.current_stock <> coalesce((
      select sum(case when m.movement_type in ('OPENING_BALANCE','PURCHASE_RECEIPT','SALE_VOID','SALE_RETURN','STOCK_ADJUSTMENT_INCREASE') then m.quantity else -m.quantity end)
        from inventory_movements m where m.product_id = p.id), 0)`);
    expect(drift.n).toBe(0);
    const order = await scalar(
      `select count(*)::int as n from (select sale_date, lag(sale_date) over (order by number) as prev from sales) t where prev > sale_date`,
    );
    expect(order.n).toBe(0);
    const entries = await scalar(
      `select count(*)::int as n from journal_entries e join sales s on s.journal_entry_id = e.id where e.entry_date <> (s.sale_date at time zone $1)::date`,
      [TZ],
    );
    expect(entries.n).toBe(0);
    // Only one opening of the books and one finished-seed mark: a top-up adds neither.
    expect(
      (
        await scalar(
          `select count(*)::int as n from journal_entries where reference_type = 'OPENING_BALANCE'`,
        )
      ).n,
    ).toBe(1);
    expect(
      (
        await scalar(
          `select count(*)::int as n from audit_log where action = 'demo.step' and after->>'tag' = 'seeded'`,
        )
      ).n,
    ).toBe(1);
  });

  it('is safe to run again: a database that is current is left alone', async () => {
    const count = async () =>
      await scalar(
        `select (select count(*) from sales)::int as s, (select count(*) from purchases)::int as p, (select count(*) from journal_entries)::int as j, (select count(*) from expenses)::int as e, (select count(*) from audit_log)::int as a`,
      );
    const before = await count();
    const again = await seedDemo(app, { days: DAYS, topUp: true, log: quiet, staffEmailDomain });
    expect(again.alreadySeeded).toBe(true);
    expect(again.days).toBe(DAYS + GAP);
    expect(await count()).toEqual(before);
  });

  it('refuses a database that was never seeded, and a plain seed still stops at a finished one', async () => {
    const plain = await seedDemo(app, { days: DAYS, log: quiet, staffEmailDomain });
    expect(plain.alreadySeeded).toBe(true);
    const bare = 'retail_topup_bare_test';
    await admin.query(`drop database if exists "${bare}"`);
    await admin.query(`create database "${bare}"`);
    const barePool = new pg.Pool({ connectionString: urlFor(bare), max: 2 });
    try {
      if (
        (await barePool.query(`select current_setting('server_version_num')::int as v`)).rows[0].v <
        180000
      ) {
        await barePool.query(`create or replace function uuidv7() returns uuid language sql volatile as $$
          select encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3) from 1 for 6), 52, 1), 53, 1), 'hex')::uuid $$`);
      }
      await runMigrations(urlFor(bare));
      await barePool.query(
        `insert into users (email, password_hash, first_name, last_name, role) values ('owner@bare.test', $1, 'Bare', 'Owner', 'owner')`,
        [await hashPassword('correct horse battery staple')],
      );
      const bareApp = await NestFactory.createApplicationContext(
        AppModule.register(urlFor(bare), {
          jwtSecret: 'test-secret-test-secret-test-secret-123456',
          accessTtlSeconds: 900,
          refreshTtlSeconds: 86400,
        }),
        { logger: false },
      );
      try {
        await expect(
          seedDemo(bareApp, { days: DAYS, topUp: true, log: quiet, staffEmailDomain }),
        ).rejects.toThrow(/run the seed first/);
      } finally {
        await bareApp.close();
      }
    } finally {
      await barePool.end();
      await admin.query(`drop database if exists "${bare}"`);
    }
  });
});
