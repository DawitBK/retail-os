/**
 * The restore drill: proof, from nothing, that the books survive losing the database.
 *
 *   pnpm drill                                     starts PostgreSQL 18 in Docker for itself
 *   DATABASE_URL=postgres://user:pass@host:5432/retail_drill pnpm drill       uses a server you have
 *
 * It trades for a day through the real API (as the restricted database role), closes last year,
 * backs up while the till is selling, restores into a new database, and then checks the copy: the
 * same rows, the same balances, the guards still refusing, the closed year still closed, and a sale
 * going through. After that it breaks things on purpose: every bad case must be refused.
 *
 * The database name must end in `_drill`. That database, its copies and the role
 * `retail_drill_app` are dropped and recreated; nothing else on the server is touched.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { say } from './cli.mjs';
import { fingerprint, unsound } from './fingerprint.mjs';
import { ident, literal, Postgres } from './postgres.mjs';
import { sha256 } from './store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const API_PORT = 3110;
const API = `http://127.0.0.1:${API_PORT}`;
const APP_ROLE = 'retail_drill_app';
const APP_PASSWORD = randomBytes(18).toString('hex');
const JWT_SECRET = randomBytes(32).toString('hex');
const OWNER = { email: 'owner@drill.test', password: randomBytes(18).toString('hex') };
const LAST_YEAR = new Date().getFullYear() - 1;

const work = mkdtempSync(path.join(tmpdir(), 'retail-drill-'));
const folder = path.join(work, 'backups');
const results = [];
let api;

function check(name, ok, detail = '') {
  results.push(ok);
  say(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || !detail ? '' : `  -> ${detail}`}`);
}

/** With no DATABASE_URL, use the development PostgreSQL from compose.dev.yml, tools included. */
function ensureServer() {
  if (process.env.DATABASE_URL) return;
  const compose = ['compose', '-f', path.join(root, 'compose.dev.yml')];
  say('No DATABASE_URL: starting PostgreSQL with Docker');
  const up = spawnSync('docker', [...compose, 'up', '-d', '--wait'], { encoding: 'utf8' });
  if (up.status !== 0) {
    throw new Error(`Set DATABASE_URL, or start Docker:\n${up.error?.message ?? up.stderr}`);
  }
  const id = spawnSync('docker', [...compose, 'ps', '-q', 'postgres'], { encoding: 'utf8' });
  process.env.BACKUP_PG_CONTAINER = id.stdout.trim();
  process.env.DATABASE_URL = 'postgres://retail:retail@localhost:5432/retail_drill';
}

/** Run one of the commands the way a person would, and keep what it said. */
function command(script, args = [], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, script), ...args], {
      cwd: root,
      env: { ...process.env, ...env },
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ ok: code === 0, output: output.trim() }));
  });
}
const backup = (args = [], env) =>
  command('scripts/backup/backup.mjs', ['--to', folder, ...args], env);
const restore = (...args) => command('scripts/backup/restore.mjs', args);

async function must(promise, what) {
  const r = await promise;
  if (!r.ok) throw new Error(`${what} failed:\n${r.output}`);
  return r.output;
}

const urlFor = (database, user, password) => {
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = `/${database}`;
  if (user) [url.username, url.password] = [user, password];
  return url.toString();
};

async function startApi(database) {
  const child = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: urlFor(database, APP_ROLE, APP_PASSWORD),
      JWT_SECRET,
      PORT: String(API_PORT),
      NODE_ENV: 'production',
      LOG_LEVEL: 'warn',
      OUTBOX_POLL_MS: '250',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  api = child;
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) break;
    const up = await fetch(`${API}/health/ready`).catch(() => null);
    if (up?.ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`The API did not start on ${database}:\n${log.slice(-2000)}`);
}

async function stopApi() {
  if (!api || api.exitCode !== null) return;
  const gone = new Promise((resolve) => api.once('exit', resolve));
  api.kill();
  await gone;
}

async function call(token, method, route, body) {
  const res = await fetch(`${API}/api/v1${route}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

async function signIn() {
  const r = await call(null, 'POST', '/auth/login', OWNER);
  if (r.status !== 200) throw new Error(`sign-in failed: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

/** Purchases, sales, returns both ways, a void, and a closed year, all through the API. */
async function trade(token) {
  const post = async (route, body) => {
    const r = await call(token, 'POST', route, body);
    if (r.status >= 300) throw new Error(`${route}: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  await post('/expenses', {
    accountCode: '6000',
    description: 'Rent, last year',
    amountMinor: 1_200_00,
    paymentMethod: 'CASH',
    expenseDate: `${LAST_YEAR}-06-30`,
  });
  await post('/accounting/close-year', { year: LAST_YEAR });
  const phones = await post('/categories', { name: 'Phones', type: 'ELECTRONICS' });
  const paper = await post('/categories', { name: 'Paper ወረቀት', type: 'STATIONERY' });
  const supplier = await post('/suppliers', { name: 'Drill Supplier', paymentTermsDays: 0 });
  const phone = await post('/products', {
    sku: 'DR-001',
    name: 'Drill Phone',
    categoryId: phones.id,
    sellingPriceMinor: 1_500_00,
  });
  const pad = await post('/products', {
    sku: 'DR-002',
    name: 'Drill Pad',
    categoryId: paper.id,
    sellingPriceMinor: 33_33,
  });
  const order = await post('/purchases', {
    supplierId: supplier.id,
    items: [
      { productId: phone.id, orderedQty: 500, unitCostMinor: 999_99 },
      { productId: pad.id, orderedQty: 300, unitCostMinor: 11_11 },
    ],
  });
  await post(`/purchases/${order.id}/receive`, {
    items: order.items.map((i) => ({ itemId: i.id, quantity: i.orderedQty })),
  });
  const sell = (quantity) =>
    post('/sales', {
      paymentMethod: 'CASH',
      items: [
        { productId: phone.id, quantity },
        { productId: pad.id, quantity },
      ],
    });
  const sales = [await sell(1), await sell(2), await sell(3)];
  await post(`/sales/${sales[1].id}/void`, { reason: 'Rung up twice' });
  await post(`/sales/${sales[2].id}/returns`, {
    reason: 'Wrong colour',
    refundMethod: 'CASH',
    items: [{ saleItemId: sales[2].items[0].id, quantity: 1, restockable: true }],
  });
  await post(`/purchases/${order.id}/returns`, {
    reason: 'Arrived broken',
    items: [{ purchaseItemId: order.items[0].id, quantity: 4 }],
  });
  return { sell, product: phone.id };
}

/** Try something the database must refuse. Resolves to what it said, or null if it went through. */
const refusal = (postgres, statement) =>
  postgres
    .withSession((s) => s.exec(statement))
    .then(
      () => null,
      (error) => error.message,
    );

async function checkGuards(copy, asApp) {
  const refused = async (what, statement, words, who = copy) => {
    const said = await refusal(who, statement);
    check(`the copy refuses ${what}`, said?.includes(words) ?? false, said ?? 'it was accepted');
  };
  await refused(
    'a changed journal line',
    'update journal_lines set debit_minor = debit_minor + 1',
    'append-only',
  );
  await refused('a deleted journal entry', 'delete from journal_entries', 'append-only');
  await refused(
    'an edited journal entry',
    "update journal_entries set description = 'x'",
    'immutable',
  );
  await refused('a changed audit record', "update audit_log set actor = 'x'", 'append-only');
  await refused('an emptied audit log', 'truncate audit_log', 'append-only');
  await refused('a deleted stock movement', 'delete from inventory_movements', 'append-only');
  await refused(
    'stock changed by hand',
    'update products set current_stock = current_stock + 1',
    'only through inventory movements',
  );
  const entry = (date, lines) => `begin;
    with e as (insert into journal_entries (entry_number, entry_date, description, total_minor, created_by)
      select 'JE-DRILL', ${date}, 'drill', 100, id from users limit 1 returning id)
    ${lines} select 1; commit`;
  await refused(
    'an entry in the closed year',
    entry(literal(`${LAST_YEAR}-12-31`), ''),
    'books are closed',
  );
  await refused(
    'an entry that does not balance',
    `begin;
     insert into journal_entries (id, entry_number, entry_date, description, total_minor, created_by)
       select '00000000-0000-7000-8000-000000000001', 'JE-DRILL', current_date, 'drill', 100, id from users limit 1;
     insert into journal_lines (entry_id, account_id, debit_minor)
       select '00000000-0000-7000-8000-000000000001', id, 100 from accounts where code = '1000';
     commit`,
    'does not balance',
  );
  await refused('a reopened year', 'delete from period_closes', 'cannot be changed or reopened');
  await refused(
    "the application's role switching a guard off",
    'alter table journal_lines disable trigger all',
    'must be owner',
    asApp,
  );
  await refused(
    "the application's role deleting a sale",
    'delete from sale_items',
    'permission denied',
    asApp,
  );
}

/** A tiny disk that really fills up. Needs the right to mount one; CI has it. */
function tinyDisk() {
  const dir = path.join(work, 'tiny');
  mkdirSync(dir);
  const mount = ['mount', '-t', 'tmpfs', '-o', 'size=64k,mode=777', 'tmpfs', dir];
  for (const [prefix, un] of [
    [[], ['umount', dir]],
    [
      ['sudo', '-n'],
      ['sudo', '-n', 'umount', dir],
    ],
  ]) {
    const line = [...prefix, ...mount];
    if (spawnSync(line[0], line.slice(1)).status === 0) {
      return { dir, remove: () => spawnSync(un[0], un.slice(1)) };
    }
  }
  return null;
}

/** A copy of a backup to damage, with its checksums made right again when asked. */
async function damagedCopy(source, name, damage, { fixChecksums = false } = {}) {
  const dir = path.join(work, 'damaged', name);
  cpSync(source, dir, { recursive: true });
  damage(dir);
  if (fixChecksums) await sumAgain(dir);
  return dir;
}

async function sumAgain(dir) {
  const lines = [];
  for (const f of ['database.dump', 'manifest.json']) {
    lines.push(`${await sha256(path.join(dir, f))}  ${f}\n`);
  }
  writeFileSync(path.join(dir, 'SHA256SUMS'), lines.join(''));
}

/** Change what a backup says about itself, checksums and all. */
async function rewrite(dir, change) {
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  change(manifest);
  writeFileSync(file, JSON.stringify(manifest));
  await sumAgain(dir);
}

const backupsIn = (dir) => readdirSync(dir).sort();

async function main() {
  ensureServer();
  const postgres = Postgres.fromEnv();
  const source = postgres.connection.database;
  if (!/^[a-z0-9_]+_drill$/.test(source)) {
    throw new Error(`Refusing to use "${source}": the drill's database name must end in _drill`);
  }
  const copyName = `${source}_copy`;
  const server = postgres.on('postgres');
  const databases = () =>
    server.withSession(async (s) =>
      (
        await s.query(
          `select datname as name from pg_database
            where datname = ${literal(source)} or datname like ${literal(`${source.replaceAll('_', '\\_')}\\_%`)}
            order by 1`,
        )
      ).map((r) => r.name),
    );
  const dropAll = async () => {
    const names = await databases();
    await server.withSession(async (s) => {
      for (const name of names) await s.exec(`drop database ${ident(name)} with (force)`);
      await s.exec(`drop role if exists ${ident(APP_ROLE)}`);
    });
  };
  const appRole = (database) =>
    must(
      command('apps/api/dist/db/app-role.js', [], {
        DATABASE_URL: urlFor(database),
        APP_DB_ROLE: APP_ROLE,
        APP_DB_PASSWORD: APP_PASSWORD,
      }),
      "creating the application's role",
    );

  say(`Restore drill on "${source}"\n\n1. A shop that trades`);
  await dropAll();
  try {
    await server.withSession((s) => s.exec(`create database ${ident(source)}`));
    await prepareOldServer(postgres);
    await must(command('apps/api/dist/db/migrate.js'), 'the migrations');
    await must(
      command('apps/api/dist/bootstrap-admin.js', [], {
        OWNER_EMAIL: OWNER.email,
        OWNER_PASSWORD: OWNER.password,
      }),
      'creating the owner',
    );
    await appRole(source);
    await startApi(source);
    const before = await signIn();
    const { sell, product } = await trade(before.accessToken);
    check('sales, purchases, returns, a void and a closed year are in the books', true);
    let told = 0;
    for (let i = 0; i < 40 && told === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      told = (await call(before.accessToken, 'GET', '/notifications/unread-count')).json?.count;
    }
    check("the application's role can also send the notifications", told > 0);

    say('\n2. Back up while the till is selling');
    let selling = true;
    let soldMeanwhile = 0;
    const till = (async () => {
      while (selling) {
        await sell(1);
        soldMeanwhile += 1;
      }
    })();
    const made = await backup().finally(() => (selling = false));
    await till;
    check('the backup command succeeds', made.ok, made.output);
    check(`the till never stopped (${soldMeanwhile} sales meanwhile)`, soldMeanwhile > 0);
    const [first] = backupsIn(folder);
    const good = path.join(folder, first);
    await stopApi();

    say('\n3. Restore into a new database');
    const restored = await restore(good, '--into', copyName);
    check('the restore command succeeds', restored.ok, restored.output);
    const manifest = JSON.parse(readFileSync(path.join(good, 'manifest.json'), 'utf8'));
    const copy = postgres.on(copyName);
    const print = await copy.withSession(fingerprint);
    const rows = (p) => JSON.stringify(p.tables.map((t) => [t.table, t.rows]));
    check('every table has the same number of rows', rows(print) === rows(manifest.contents));
    check(
      'the trial balance is identical, account by account',
      print.books.trialBalance.length > 0 &&
        JSON.stringify(print.books.trialBalance) ===
          JSON.stringify(manifest.contents.books.trialBalance),
    );
    const problems = unsound(print);
    check(
      'every entry balances, and stock on hand is the sum of its movements',
      problems.length === 0,
      problems.join('; '),
    );
    check(
      'the closed year is still closed',
      print.books.closedThrough === `${LAST_YEAR}-12-31`,
      String(print.books.closedThrough),
    );

    say('\n4. The guards still refuse');
    const asApp = Postgres.fromEnv({
      ...process.env,
      DATABASE_URL: urlFor(copyName, APP_ROLE, APP_PASSWORD),
    });
    await checkGuards(copy, asApp);

    say('\n5. The shop opens again on the restored copy');
    await startApi(copyName);
    const old = await call(null, 'POST', '/auth/refresh', { refreshToken: before.refreshToken });
    check('a session from before the backup no longer works', old.status === 401, `${old.status}`);
    const { accessToken } = await signIn();
    const late = await call(accessToken, 'POST', '/expenses', {
      accountCode: '6000',
      description: 'Too late',
      amountMinor: 100,
      paymentMethod: 'CASH',
      expenseDate: `${LAST_YEAR}-12-31`,
    });
    check('the API refuses an expense in the closed year', late.status >= 400 && late.status < 500);
    const sale = await call(accessToken, 'POST', '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: product, quantity: 1 }],
    });
    check(
      "a sale goes through as the application's restricted role",
      sale.status === 201,
      JSON.stringify(sale.json),
    );
    const today = new Date();
    const range = `from=${today.getFullYear() - 1}-01-01&to=${today.getFullYear() + 1}-12-31`;
    const tb = await call(accessToken, 'GET', `/accounting/trial-balance?${range}`);
    const stock = await call(accessToken, 'GET', '/inventory/valuation');
    check('the trial balance still balances after it', tb.json?.balanced === true);
    check('the shelves and the inventory account agree', stock.json?.reconciled === true);
    await stopApi();

    say('\n6. Bad cases');
    const listed = JSON.stringify(await databases());
    const refuses = async (what, run, words) => {
      const r = await run;
      const same = JSON.stringify(await databases()) === listed;
      check(what, !r.ok && r.output.includes(words) && same, r.output);
    };
    const dumpOf = (dir) => path.join(dir, 'database.dump');
    const flip = (dir) => {
      const bytes = readFileSync(dumpOf(dir));
      bytes[Math.floor(bytes.length / 2)] ^= 0xff;
      writeFileSync(dumpOf(dir), bytes);
    };
    const flipped = await damagedCopy(good, 'flipped', flip);
    await refuses('one changed byte is noticed', restore(flipped), 'checksum of database.dump');
    const wrongSum = await damagedCopy(good, 'wrong-sum', (dir) => {
      const file = path.join(dir, 'SHA256SUMS');
      const sums = readFileSync(file, 'utf8');
      writeFileSync(
        file,
        sums.replace(/^./, (c) => (c === '0' ? '1' : '0')),
      );
    });
    await refuses('a wrong checksum is noticed', restore(wrongSum), 'checksum of database.dump');
    const cut = (dir) => truncateSync(dumpOf(dir), 60_000);
    const short = await damagedCopy(good, 'short', cut, { fixChecksums: true });
    await refuses(
      'half a dump leaves no database behind, even with a matching checksum',
      restore(short),
      'pg_restore failed',
    );
    const unfinished = await damagedCopy(good, 'unfinished', (dir) => rmSync(dumpOf(dir)));
    await refuses('a missing file is noticed', restore(unfinished), 'database.dump is missing');
    const lying = await damagedCopy(good, 'lying', () => {});
    await rewrite(lying, (m) => {
      m.contents.tables.find((t) => t.table === 'public.sales').rows += 1;
    });
    await refuses('a copy that lost a sale is not accepted', restore(lying), 'public.sales has');
    await refuses(
      'a database with data is not overwritten',
      restore(good, '--into', copyName),
      'already holds data',
    );
    await refuses(
      'nor when the name typed is another one',
      restore(good, '--into', copyName, '--replace', source),
      '--replace must repeat',
    );

    const kept = backupsIn(folder).join();
    const failsCleanly = async (what, run, words) => {
      const r = await run;
      check(what, !r.ok && r.output.includes(words) && backupsIn(folder).join() === kept, r.output);
    };
    await failsCleanly(
      'a backup of a database that is not there fails and leaves nothing',
      backup([], { DATABASE_URL: urlFor(`${source}_missing`) }),
      'does not exist',
    );
    await failsCleanly(
      'a backup that may not read everything fails and leaves nothing',
      backup([], { DATABASE_URL: urlFor(source, APP_ROLE, APP_PASSWORD) }),
      'permission denied',
    );
    const tiny = tinyDisk();
    if (tiny) {
      try {
        const r = await command('scripts/backup/backup.mjs', ['--to', tiny.dir]);
        const left = backupsIn(tiny.dir);
        check(
          'a full disk fails loudly and leaves nothing',
          !r.ok && r.output.includes('The disk is full') && left.length === 0,
          `${r.output} ${left}`,
        );
      } finally {
        tiny.remove();
      }
    } else if (process.env.CI) {
      check('a full disk fails loudly and leaves nothing', false, 'could not mount a small disk');
    } else {
      say('  --   a full disk: NOT CHECKED, it needs the right to mount a small disk');
    }

    say('\n7. Old copies are cleared, never the last good one');
    appendFileSync(dumpOf(good), 'x');
    const second = await backup(['--keep', '1', '--keep-monthly', '0']);
    check(
      'a damaged old copy is reported, not counted and not removed',
      second.ok && second.output.includes('is damaged') && backupsIn(folder).length === 2,
      second.output,
    );
    await new Promise((r) => setTimeout(r, 1100)); // a backup's name holds the second it was made
    const third = await backup(['--keep', '1', '--keep-monthly', '0']);
    const after = backupsIn(folder);
    check(
      'with --keep 1, the newest good copy stays and the one before it goes',
      third.ok && after.length === 2 && after[0] === first,
      `${third.output} ${after}`,
    );
    const newest = path.join(folder, after[1]);
    const whole = await restore(newest, '--check');
    check('and that copy is whole', whole.ok, whole.output);

    const claims = path.join(work, 'claims');
    cpSync(newest, path.join(claims, path.basename(newest)), { recursive: true });
    await rewrite(path.join(claims, path.basename(newest)), (m) => {
      m.contents.tables.find((t) => t.table === 'public.journal_lines').rows += 1;
    });
    await new Promise((r) => setTimeout(r, 1100));
    const less = await command('scripts/backup/backup.mjs', ['--to', claims, '--keep', '1']);
    check(
      'books that got shorter are reported, and no old copy is removed',
      !less.ok && less.output.includes('holds less than') && backupsIn(claims).length === 2,
      less.output,
    );

    say('\n8. Put it in the place of the old database');
    const stillOpen = await copy.session(); // someone left the application running
    const replaced = await restore(newest, '--into', copyName, '--replace', copyName);
    await stillOpen.close();
    const beside = (await databases()).filter((n) => n.startsWith(`${copyName}_before_restore_`));
    check(
      'the old data is kept under another name',
      replaced.ok && beside.length === 1,
      replaced.output,
    );

    say('\n9. A new machine, without the roles');
    await dropAll();
    const roleless = await restore(newest, '--into', copyName);
    check(
      'a missing role is named and nothing is restored',
      !roleless.ok && roleless.output.includes(APP_ROLE) && (await databases()).length === 0,
      roleless.output,
    );
    const fresh = await restore(newest, '--into', copyName, '--create-roles');
    check('--create-roles creates it and restores', fresh.ok, fresh.output);
    await appRole(copyName);
    await startApi(copyName);
    const token = (await signIn()).accessToken;
    const again = await call(token, 'POST', '/sales', {
      paymentMethod: 'CASH',
      items: [{ productId: product, quantity: 1 }],
    });
    check('and the shop can sell there', again.status === 201, JSON.stringify(again.json));
  } finally {
    await stopApi();
    await dropAll();
  }
}

/** PostgreSQL 18 has uuidv7(); an older local server gets an equivalent for the drill. */
async function prepareOldServer(postgres) {
  await postgres.withSession(async (s) => {
    const [{ v }] = await s.query("select current_setting('server_version_num')::int as v");
    if (v >= 180000) return;
    await s.exec(`create function uuidv7() returns uuid language sql volatile as $$
      select encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) placing
        substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3) from 1 for 6), 52, 1), 53, 1), 'hex')::uuid $$`);
  });
}

const started = Date.now();
try {
  await main();
} catch (error) {
  check('the drill ran to its end', false, error.stack ?? String(error));
} finally {
  rmSync(work, { recursive: true, force: true });
  const passed = results.filter(Boolean).length;
  const seconds = Math.round((Date.now() - started) / 1000);
  say(`\n${passed}/${results.length} checks passed in ${seconds} seconds`);
  process.exitCode = passed === results.length ? 0 : 1;
}
