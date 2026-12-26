import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grantAppRole } from '../src/db/app-role.js';

const OWNER_URL = process.env['DATABASE_URL']!;
const ROLE = `retail_app_${randomUUID().slice(0, 8)}`;
const PASSWORD = randomUUID();

let owner: pg.Client;
let app: pg.Client;

const connectAs = async (password: string) => {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = password;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  return client;
};

beforeAll(async () => {
  owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  await grantAppRole(OWNER_URL, ROLE, PASSWORD);
  app = await connectAs(PASSWORD);
});
afterAll(async () => {
  await app.end();
  await owner.query(`drop owned by ${ROLE}`);
  await owner.query(`drop role ${ROLE}`);
  await owner.end();
});

describe('the role the API runs as', () => {
  it('may read every table and take the next number of every sequence', async () => {
    const { rows } = await app.query<{ name: string }>(
      `select tablename as name from pg_tables where schemaname = 'public'`,
    );
    expect(rows.length).toBeGreaterThan(20);
    for (const { name } of rows) await app.query(`select 1 from "${name}" limit 1`);
    await app.query(`select nextval('sale_number_seq')`);
  });

  it('cannot delete, cannot change what is add-only, and cannot touch the guards', async () => {
    for (const statement of [
      'delete from sales',
      'truncate sales',
      'update journal_lines set debit_minor = 1',
      'update inventory_movements set quantity = 1',
      `update audit_log set actor = 'x'`,
      'update period_closes set fiscal_year = 1990',
      'alter table journal_lines disable trigger all',
      'drop trigger audit_log_no_update_delete on audit_log',
      'create table public.mine (id int)',
    ]) {
      await expect(app.query(statement), statement).rejects.toThrow(
        /permission denied|must be owner/,
      );
    }
  });

  it('reaches a table that a later migration adds, and can be granted again', async () => {
    await owner.query('create table added_later (id int)');
    try {
      await app.query('insert into added_later values (1)');
      await expect(app.query('delete from added_later')).rejects.toThrow('permission denied');
    } finally {
      await owner.query('drop table added_later');
    }
    const changed = randomUUID();
    await grantAppRole(OWNER_URL, ROLE, changed);
    await (await connectAs(changed)).end();
    await expect(connectAs(PASSWORD)).rejects.toThrow('password authentication failed');
  });

  it('is never a role that could get round the guards', async () => {
    const self = decodeURIComponent(new URL(OWNER_URL).username);
    await expect(grantAppRole(OWNER_URL, self, PASSWORD)).rejects.toThrow('Choose another name');
  });
});
