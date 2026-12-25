/**
 * The folder backups are kept in. One backup is one folder:
 *
 *   retail-os_retail_2026-12-25T05-02-35Z/
 *     database.dump    everything in the database (PostgreSQL custom format, compressed)
 *     manifest.json    when, from where, which roles it needs, and what the copy must contain
 *     SHA256SUMS       the checksum of both, in the format `sha256sum -c` reads
 *
 * It is written under a temporary name and renamed when it is complete and checked, so a folder with
 * a proper name is always a finished backup.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BackupError } from './postgres.mjs';

export const DUMP = 'database.dump';
export const MANIFEST = 'manifest.json';
export const SUMS = 'SHA256SUMS';
export const FORMAT = 1;

const NAME = /^retail-os_(.+)_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)$/;
const PARTIAL = '.partial-';
const STALE_MS = 24 * 60 * 60 * 1000;

/** 2026-12-25T05-02-35Z: sorts by date, and has no character a file system refuses. */
export const stamp = (at) => `${at.toISOString().slice(0, 19).replaceAll(':', '-')}Z`;

export const backupName = (database, at) =>
  `retail-os_${database.replace(/[^A-Za-z0-9._-]/g, '-')}_${stamp(at)}`;

export const partialName = (name) => `${PARTIAL}${name}`;

export function parseName(name) {
  const match = NAME.exec(name);
  return match ? { database: match[1], at: match[2] } : null;
}

export async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Write a small file and make sure it is on the disk, not only in memory. */
export async function writeDurably(file, content) {
  await writeFile(file, content, { mode: 0o600, flush: true });
}

/** Give a finished backup its real name. */
export async function publish(partial, final) {
  await rename(partial, final);
  // Record the new name on the disk too. Windows cannot open a folder this way and does not need it.
  const dir = await open(path.dirname(final), 'r').catch(() => null);
  try {
    await dir?.sync().catch(() => {});
  } finally {
    await dir?.close();
  }
}

/**
 * Read a backup and prove its files are the ones that were written. Throws a BackupError that says
 * what is wrong; returns the manifest when all is well.
 */
export async function openBackup(dir) {
  const read = async (name) => {
    try {
      return await readFile(path.join(dir, name), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        throw new BackupError(`${dir} is not a complete backup: ${name} is missing`);
      }
      throw error;
    }
  };
  const sums = new Map(
    (await read(SUMS))
      .split('\n')
      .map((line) => /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim()))
      .filter((m) => m !== null)
      .map((m) => [m[2], m[1]]),
  );
  for (const name of [DUMP, MANIFEST]) {
    const expected = sums.get(name);
    if (!expected) throw new BackupError(`${dir} is damaged: ${SUMS} does not list ${name}`);
    const file = path.join(dir, name);
    const found = await stat(file).catch(() => null);
    if (!found) throw new BackupError(`${dir} is not a complete backup: ${name} is missing`);
    if ((await sha256(file)) !== expected) {
      throw new BackupError(
        `${dir} is damaged: the checksum of ${name} is wrong. Use another copy`,
      );
    }
  }
  const manifest = JSON.parse(await read(MANIFEST));
  if (manifest.format !== FORMAT) {
    throw new BackupError(
      `${dir} was written by another version of this tool (format ${manifest.format})`,
    );
  }
  return manifest;
}

/** The finished backups of one database, newest first. */
export async function listBackups(folder, database) {
  const wanted = parseName(backupName(database, new Date(0)))?.database;
  const names = await readdir(folder);
  return names
    .map((name) => ({ name, parsed: parseName(name) }))
    .filter((b) => b.parsed?.database === wanted)
    .sort((a, b) => b.parsed.at.localeCompare(a.parsed.at))
    .map((b) => ({ name: b.name, dir: path.join(folder, b.name), at: b.parsed.at }));
}

/** Leftovers of a run that was killed. A run that is still going is younger than a day. */
export async function removeStalePartials(folder, now) {
  for (const name of await readdir(folder)) {
    if (!name.startsWith(PARTIAL) || !parseName(name.slice(PARTIAL.length))) continue;
    const { mtimeMs } = await stat(path.join(folder, name));
    if (now.getTime() - mtimeMs > STALE_MS) await rm(path.join(folder, name), { recursive: true });
  }
}
