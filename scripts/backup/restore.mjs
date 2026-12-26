/**
 * Restore a backup, into a NEW database unless told otherwise, and prove the copy is right.
 *
 *   DATABASE_URL=postgres://... node scripts/backup/restore.mjs <backup folder>
 *       [--into <name>]        the database to restore into (default: a new name with the date in it)
 *       [--replace <name>]     needed when that database already holds data: type its name again. The
 *                              old one is not deleted, it is renamed and kept
 *       [--create-roles]       create the database roles the backup needs and this server lacks
 *       [--check]              only check that the backup is whole; restore nothing
 *
 * DATABASE_URL says which server; the database it names is not touched. Nothing is written when the
 * backup is damaged, and a restore that fails half-way leaves no database behind.
 * See docs/backup-and-restore.md.
 */
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runCommand, say } from './cli.mjs';
import { differences, fingerprint, unsound } from './fingerprint.mjs';
import { BackupError, ident, literal, Postgres } from './postgres.mjs';
import * as store from './store.mjs';

const compact = (at) => store.stamp(at).replaceAll('-', '').replace('T', '_').replace('Z', '');

/** PostgreSQL cuts names at 63 bytes; cut the readable part so the date survives. */
const datedName = (name, word, at) => {
  const suffix = `_${word}_${compact(at)}`;
  return Buffer.from(name)
    .subarray(0, 63 - suffix.length)
    .toString('utf8')
    .replace(/\uFFFD+$/, '')
    .concat(suffix);
};

const databaseExists = async (admin, name) =>
  (await admin.query(`select 1 as one from pg_database where datname = ${literal(name)}`)).length >
  0;

/** Anything a person made: tables, views, sequences or functions outside PostgreSQL's own schemas. */
const holdsSomething = async (session) => {
  const [row] = await session.query(`
    select (exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                     where n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema')
         or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema')) as found`);
  return row.found;
};

async function ensureVersions(postgres, admin, manifest) {
  const [{ major }] = await admin.query(
    `select current_setting('server_version_num')::int / 10000 as major`,
  );
  if (major < manifest.serverMajor) {
    throw new BackupError(
      `The backup comes from PostgreSQL ${manifest.serverMajor} and this server is version ${major}. Restore to version ${manifest.serverMajor} or newer`,
    );
  }
  const tool = await postgres.toolVersion('pg_restore');
  if (tool < manifest.serverMajor) {
    throw new BackupError(
      `pg_restore is version ${tool} and the backup needs version ${manifest.serverMajor} or newer`,
    );
  }
}

async function ensureRoles(admin, roles, create) {
  const present = new Set(
    (await admin.query('select rolname as name from pg_roles')).map((r) => r.name),
  );
  const missing = roles.filter((r) => !present.has(r.name));
  if (missing.length === 0) return;
  const names = missing.map((r) => r.name).join(', ');
  if (!create) {
    throw new BackupError(
      `This server does not have the database role the backup needs: ${names}. ` +
        'Create it, or run again with --create-roles. Nothing was restored',
    );
  }
  for (const role of missing) {
    // An ordinary role, whatever the old one was: a backup file must not be able to hand out more.
    await admin.exec(`create role ${ident(role.name)} ${role.canLogin ? 'login' : 'nologin'}`);
  }
  say(`Created the role ${names}, without a password. Set one before anything signs in with it`);
}

async function load(postgres, database, dump) {
  await postgres.run(
    'pg_restore',
    ['--exit-on-error', '--single-transaction', '--no-password', `--dbname=${database}`],
    { input: createReadStream(dump) },
  );
}

/** Compare the copy with what the backup says it must hold. */
async function prove(postgres, manifest) {
  await postgres.withSession(async (session) => {
    const copy = await fingerprint(session);
    const wrong = differences(manifest.contents, copy);
    if (wrong.length > 0) {
      throw new BackupError(`The restored copy is not the same as the backup: ${wrong.join('; ')}`);
    }
    const rows = copy.tables.reduce((n, t) => n + t.rows, 0);
    say(`Checked: ${copy.tables.length} tables and ${rows} rows are exactly what was backed up`);
    say(`Checked: all ${copy.guards.length} database guards are in place`);
    const problems = unsound(copy);
    if (problems.length > 0) {
      say(
        `NOTE: the books already had this problem when they were backed up: ${problems.join('; ')}`,
      );
    } else if (copy.books) {
      say('Checked: every entry balances, and stock on hand is the sum of its movements');
    }
    // Someone signed out or dismissed after the backup must not find their old session working again.
    if (copy.tables.some((t) => t.table === 'public.refresh_tokens')) {
      await session.exec(
        'update public.refresh_tokens set revoked_at = now() where revoked_at is null',
      );
      say('Everyone was signed out of the restored copy');
    }
  });
}

/** Put the checked copy in the place of the old database, which keeps its data under another name. */
async function swap(server, admin, copy, name, keptAs) {
  await admin.exec(`alter database ${ident(name)} allow_connections false`);
  try {
    await admin.query(
      `select count(pg_terminate_backend(pid))::int as n from pg_stat_activity
        where datname in (${literal(name)}, ${literal(copy)}) and pid <> pg_backend_pid()`,
    );
    await waitUntilUnused(admin, name);
    await admin.exec(`begin;
      alter database ${ident(name)} rename to ${ident(keptAs)};
      alter database ${ident(copy)} rename to ${ident(name)};
      commit`);
  } catch (error) {
    // Both names changed or neither did, so the old database is still in its place: open it again.
    await server.withSession((s) => s.exec(`alter database ${ident(name)} allow_connections true`));
    throw error;
  }
  await admin.exec(`alter database ${ident(keptAs)} allow_connections true`);
}

async function waitUntilUnused(admin, name) {
  for (let i = 0; i < 50; i += 1) {
    const [{ n }] = await admin.query(
      `select count(*)::int as n from pg_stat_activity where datname = ${literal(name)}`,
    );
    if (n === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new BackupError(`"${name}" is still in use. Stop the application and try again`);
}

await runCommand(async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      into: { type: 'string' },
      replace: { type: 'string' },
      'create-roles': { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      'maintenance-db': { type: 'string', default: 'postgres' },
    },
  });
  if (positionals.length !== 1) throw new BackupError('Say which backup folder to restore');
  const dir = path.resolve(positionals[0]);
  const manifest = await store.openBackup(dir);
  say(`The backup of "${manifest.database}" from ${manifest.createdAt} is whole`);
  if (values.check) return;

  const now = new Date();
  const postgres = Postgres.fromEnv();
  const into = values.into ?? datedName(manifest.database, 'restored', now);
  if (values.replace !== undefined && values.replace !== into) {
    throw new BackupError(`--replace must repeat the name given to --into. Nothing was changed`);
  }

  const server = postgres.on(values['maintenance-db']);
  await server.withSession(async (admin) => {
    await ensureVersions(postgres, admin, manifest);
    const exists = await databaseExists(admin, into);
    const inUse = exists && (await postgres.on(into).withSession(holdsSomething));
    if (inUse && values.replace !== into) {
      throw new BackupError(
        `"${into}" already holds data, so it was not touched. Leave --into out to restore beside it, ` +
          `or type its name again with --replace ${into} (the old data is kept under another name)`,
      );
    }
    await ensureRoles(admin, manifest.roles, values['create-roles']);

    // An empty database that is already there is used as it is; otherwise the copy is made beside
    // the old data and only takes its place once it has been checked.
    const copy = inUse ? datedName(into, 'restoring', now) : into;
    const ours = !exists || inUse;
    if (ours) {
      await admin.exec(
        `create database ${ident(copy)} template template0 encoding ${literal(manifest.encoding)}`,
      );
    }
    try {
      await load(postgres, copy, path.join(dir, store.DUMP));
      await prove(postgres.on(copy), manifest);
      if (inUse) {
        const keptAs = datedName(into, 'before_restore', now);
        await swap(server, admin, copy, into, keptAs);
        say(`The old data was not deleted: it is in the database "${keptAs}"`);
      }
    } catch (error) {
      // A new connection: the failure may have ended the one above.
      if (ours) {
        await server.withSession((s) => s.exec(`drop database if exists ${ident(copy)}`));
      }
      throw error;
    }
    say(`Restored into the database "${into}"`);
  });
});
