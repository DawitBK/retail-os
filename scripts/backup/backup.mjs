/**
 * Back up the database: one consistent copy, checked before it counts.
 *
 *   DATABASE_URL=postgres://... node scripts/backup/backup.mjs --to <folder> [--keep 14] [--keep-monthly 12]
 *
 * Exits 0 only when a complete, readable backup is on the disk. On any failure nothing with a
 * backup's name is left behind, no older backup is touched, and the exit code is 1.
 * See docs/backup-and-restore.md.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { fingerprint, shrunk, unsound } from './fingerprint.mjs';
import { BackupError, finished, Postgres } from './postgres.mjs';
import { planRotation } from './rotation.mjs';
import * as store from './store.mjs';
import { runCommand, say, warn, wholeNumber } from './cli.mjs';

/** The roles this database cannot be restored without: its owner, and whoever owns or may use something in it. */
const ROLES = `
  select r.rolname as name, r.rolcanlogin as "canLogin"
    from pg_roles r
   where r.rolname not like 'pg\\_%'
     and (r.oid = (select datdba from pg_database where datname = current_database())
          or r.oid in (select refobjid from pg_shdepend
                        where refclassid = 'pg_authid'::regclass
                          and dbid = (select oid from pg_database where datname = current_database())))
   order by 1`;

/** Stream the dump to a file, hashing what is written, and wait until both the tool and the disk are done. */
async function dumpTo(postgres, file, snapshot) {
  const child = postgres.spawn('pg_dump', [
    '--format=custom',
    '--no-password',
    `--snapshot=${snapshot}`,
  ]);
  child.stdin.end();
  const done = finished(child, 'pg_dump');
  done.catch(() => {});
  const hash = createHash('sha256');
  let bytes = 0;
  const measure = new Transform({
    transform(chunk, _encoding, next) {
      hash.update(chunk);
      bytes += chunk.length;
      next(null, chunk);
    },
  });
  try {
    await pipeline(child.stdout, measure, createWriteStream(file, { mode: 0o600, flush: true }));
  } catch (error) {
    child.kill();
    throw error;
  }
  await done;
  return { bytes, sha256: hash.digest('hex') };
}

/** Read the whole archive back the way a restore would, and see that every table is in it. */
async function readBack(postgres, file, tables) {
  await postgres.run('pg_restore', ['--file=-'], { input: createReadStream(file) });
  let list = '';
  await postgres.run('pg_restore', ['--list'], {
    input: createReadStream(file),
    onData: (d) => (list += d),
  });
  for (const { table } of tables) {
    const [schema, name] = table.split('.');
    if (!list.includes(` TABLE DATA ${schema} ${name} `)) {
      throw new BackupError(`The dump does not contain the rows of ${table}`);
    }
  }
}

const isGood = (dir) =>
  store.openBackup(dir).then(
    () => true,
    () => false,
  );

async function rotate(folder, database, fresh, options) {
  const all = await store.listBackups(folder, database);
  for (const b of all) {
    // The one just made was checked a moment ago; the others may have been damaged since they were made.
    b.good = b.name === fresh || (await isGood(b.dir));
  }
  const plan = planRotation(all, options);
  if (!plan.keep.some((b) => b.name === fresh)) {
    throw new BackupError(
      'The new backup is not the newest one here; is the clock wrong? Nothing old was removed',
    );
  }
  for (const b of plan.damaged) {
    warn(`${b.name} is damaged. It was left alone and does not count as a copy`);
  }
  for (const b of plan.remove) {
    await rm(b.dir, { recursive: true });
    say(`Removed ${b.name} (older than the copies to keep)`);
  }
  say(`${plan.keep.length} good backup${plan.keep.length === 1 ? '' : 's'} in ${folder}`);
}

/** The newest older backup that can still be read, to compare the new one with. */
async function previousManifest(folder, database) {
  for (const b of await store.listBackups(folder, database)) {
    const manifest = await store.openBackup(b.dir).catch(() => null);
    if (manifest) return { name: b.name, manifest };
  }
  return null;
}

await runCommand(async () => {
  const { values } = parseArgs({
    options: {
      to: { type: 'string' },
      keep: { type: 'string', default: '14' },
      'keep-monthly': { type: 'string', default: '12' },
      'accept-smaller': { type: 'boolean', default: false },
    },
  });
  const target = values.to ?? process.env.BACKUP_DIR;
  if (!target) throw new BackupError('Say where to: --to <folder>, or set BACKUP_DIR');
  const keep = wholeNumber(values.keep, '--keep', 1);
  const keepMonthly = wholeNumber(values['keep-monthly'], '--keep-monthly', 0);
  const folder = path.resolve(target);
  const postgres = Postgres.fromEnv();
  const { database } = postgres.connection;

  await mkdir(folder, { recursive: true, mode: 0o700 });
  const now = new Date();
  await store.removeStalePartials(folder, now);
  const name = store.backupName(database, now);
  const final = path.join(folder, name);
  const partial = path.join(folder, store.partialName(name));
  if (await stat(final).catch(() => null)) throw new BackupError(`${final} already exists`);
  await mkdir(partial, { mode: 0o700 });

  let manifest;
  let previous;
  try {
    const dumpFile = path.join(partial, store.DUMP);
    manifest = await postgres.withSession(async (session) => {
      const [server] = await session.query(`
        select current_setting('server_version_num')::int / 10000 as major,
               current_setting('server_version') as version,
               pg_encoding_to_char(encoding) as encoding
          from pg_database where datname = current_database()`);
      const tool = await postgres.toolVersion('pg_dump');
      if (tool < server.major) {
        throw new BackupError(
          `pg_dump is version ${tool} and the server is version ${server.major}. ` +
            `Install the version ${server.major} client tools, or set BACKUP_PG_CONTAINER`,
        );
      }
      // The dump and the figures it is checked against are read from one and the same moment, while the shop goes on selling.
      await session.exec('begin isolation level repeatable read read only');
      const [{ snapshot }] = await session.query('select pg_export_snapshot() as snapshot');
      const dump = await dumpTo(postgres, dumpFile, snapshot);
      const contents = await fingerprint(session);
      const roles = await session.query(ROLES);
      await session.exec('commit');
      return {
        format: store.FORMAT,
        createdAt: now.toISOString(),
        database,
        server: server.version,
        serverMajor: server.major,
        encoding: server.encoding,
        roles,
        dump,
        contents,
      };
    });
    if (manifest.contents.tables.length === 0) {
      throw new BackupError(`"${database}" has no tables. Is DATABASE_URL the right database?`);
    }
    await readBack(postgres, dumpFile, manifest.contents.tables);
    if ((await store.sha256(dumpFile)) !== manifest.dump.sha256) {
      throw new BackupError('The disk did not give back what was written to it. Use another disk');
    }

    const manifestFile = path.join(partial, store.MANIFEST);
    await store.writeDurably(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    await store.writeDurably(
      path.join(partial, store.SUMS),
      `${manifest.dump.sha256}  ${store.DUMP}\n${await store.sha256(manifestFile)}  ${store.MANIFEST}\n`,
    );
    previous = await previousManifest(folder, database);
    await store.publish(partial, final);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }

  const rows = manifest.contents.tables.reduce((n, t) => n + t.rows, 0);
  say(`Backed up "${database}" to ${final}`);
  say(
    `${manifest.contents.tables.length} tables, ${rows} rows, ${(manifest.dump.bytes / 1024 / 1024).toFixed(1)} MB; read back and checked`,
  );

  const trouble = unsound(manifest.contents);
  for (const problem of trouble) warn(`In the live database, ${problem}`);
  const smaller = previous ? shrunk(previous.manifest.contents, manifest.contents) : [];
  if (smaller.length > 0 && !values['accept-smaller']) {
    for (const problem of smaller) warn(problem);
    throw new BackupError(
      `This backup was kept, but it holds less than ${previous.name}, and records are never deleted here. ` +
        'No old backup was removed. If you restored an older copy on purpose, run again with --accept-smaller',
    );
  }
  if (trouble.length > 0) {
    throw new BackupError(
      'This backup was kept, but the books above need attention. No old backup was removed',
    );
  }
  await rotate(folder, database, name, { keep, keepMonthly });
});
