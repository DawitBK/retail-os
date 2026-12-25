/**
 * What a database holds, reduced to something two copies can be compared by: how many rows each
 * table has and a checksum of their content, the balance of every account, and which guards
 * (triggers) are in place. The backup records it from the same snapshot the dump is taken from, and
 * the restore works it out again on the copy.
 */
import { ident } from './postgres.mjs';

/** Rows are only ever added to these. If one gets shorter, the database is not the one it was. */
export const APPEND_ONLY = [
  'public.journal_entries',
  'public.journal_lines',
  'public.inventory_movements',
  'public.audit_log',
  'public.period_closes',
];

/** Everything whose text form depends on a setting is pinned, so two servers write a row the same way. */
const PIN_FORMATS = `set timezone = 'UTC'; set datestyle = 'ISO, MDY'; set intervalstyle = 'postgres';
  set extra_float_digits = 1; set bytea_output = 'hex'; set search_path = public`;

export async function fingerprint(session) {
  await session.exec(PIN_FORMATS);
  const names = await session.query(`
    select n.nspname as schema, c.relname as name
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%'
     order by 1, 2`);
  const tables = [];
  for (const { schema, name } of names) {
    // A sum of row checksums does not depend on the order the rows are read in.
    const [row] = await session.query(`
      select count(*)::int8 as rows,
             coalesce(sum(('x' || substr(md5(t::text), 1, 15))::bit(60)::int8), 0)::text as checksum
        from ${ident(schema)}.${ident(name)} t`);
    tables.push({ table: `${schema}.${name}`, rows: row.rows, checksum: row.checksum });
  }
  const guards = await session.query(`
    select n.nspname || '.' || c.relname as "table", t.tgname as name, t.tgenabled <> 'D' as enabled
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where not t.tgisinternal
     order by 1, 2`);
  const hasBooks = tables.some((t) => t.table === 'public.journal_lines');
  return { tables, guards, books: hasBooks ? await books(session) : null };
}

/** The books and the shelves, checked by their own rules. */
async function books(session) {
  const trialBalance = await session.query(`
    select a.code, sum(l.debit_minor)::text as debit, sum(l.credit_minor)::text as credit
      from journal_lines l join accounts a on a.id = l.account_id
     group by a.code order by a.code`);
  const [problems] = await session.query(`
    select
      (select count(*)::int from journal_entries e
         left join (select entry_id, sum(debit_minor) d, sum(credit_minor) c
                      from journal_lines group by entry_id) l on l.entry_id = e.id
        where l.d is null or l.d <> l.c or l.d <> e.total_minor) as "unbalancedEntries",
      (select count(*)::int from products p
         left join (select product_id, sum(stock_after - stock_before) q, sum(value_delta_minor) v
                      from inventory_movements group by product_id) m on m.product_id = p.id
        where coalesce(m.q, 0) <> p.current_stock
           or coalesce(m.v, 0) <> p.stock_value_minor) as "stockNotExplainedByMovements",
      (select max(closed_through)::text from period_closes) as "closedThrough"`);
  return { trialBalance, ...problems };
}

const sum = (rows, side) => rows.reduce((total, r) => total + BigInt(r[side]), 0n);

/** What is wrong inside one copy, in words; empty when the books are sound. */
export function unsound(print) {
  const problems = print.guards
    .filter((g) => !g.enabled)
    .map((g) => `the guard ${g.name} on ${g.table} is switched off`);
  if (!print.books) return problems;
  const { trialBalance, unbalancedEntries, stockNotExplainedByMovements } = print.books;
  if (unbalancedEntries > 0) problems.push(`${unbalancedEntries} journal entries do not balance`);
  if (sum(trialBalance, 'debit') !== sum(trialBalance, 'credit')) {
    problems.push('the trial balance does not balance');
  }
  if (stockNotExplainedByMovements > 0) {
    problems.push(
      `the stock of ${stockNotExplainedByMovements} products is not the sum of its movements`,
    );
  }
  return problems;
}

/** How a copy differs from the original, in words; empty when they are the same. */
export function differences(original, copy) {
  const found = [];
  const copies = new Map(copy.tables.map((t) => [t.table, t]));
  for (const t of original.tables) {
    const c = copies.get(t.table);
    copies.delete(t.table);
    if (!c) found.push(`table ${t.table} is missing`);
    else if (c.rows !== t.rows) found.push(`${t.table} has ${c.rows} rows instead of ${t.rows}`);
    else if (c.checksum !== t.checksum) found.push(`the content of ${t.table} is different`);
  }
  for (const extra of copies.keys()) found.push(`table ${extra} was not in the backup`);
  const key = (g) => `${g.table}: ${g.name}${g.enabled ? '' : ' (off)'}`;
  const guards = new Set(copy.guards.map(key));
  for (const g of original.guards) if (!guards.has(key(g))) found.push(`missing guard ${key(g)}`);
  if (JSON.stringify(original.books) !== JSON.stringify(copy.books)) {
    found.push('the trial balance, the stock or the closed period is different');
  }
  return found;
}

/** Append-only tables that have fewer rows than they had before. */
export function shrunk(before, after) {
  const rows = new Map(after.tables.map((t) => [t.table, t.rows]));
  return before.tables
    .filter((t) => APPEND_ONLY.includes(t.table) && (rows.get(t.table) ?? 0) < t.rows)
    .map((t) => `${t.table} had ${t.rows} rows and now has ${rows.get(t.table) ?? 0}`);
}
