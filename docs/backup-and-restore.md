# Backup and restore

The books are the one thing in the shop that cannot be bought again. This page says how to copy them
every day, how to keep a copy somewhere else, and how to get the shop open again when the computer is
lost, stolen or broken. The first half is for the person who runs the shop's computer; no programming
is needed, only a terminal.

## In short

1. **Back up** at least once a day, by itself, to a folder on the computer.
2. **Copy that folder** to a disk that leaves the shop, at least once a week.
3. **Try a restore** twice a year. It goes beside the real data and does not touch it.

## How much work can be lost

A backup holds everything up to the moment it was made. What was sold after it is lost with the
computer and has to be typed in again from the paper receipts.

| Backups run                       | At worst you lose                                      |
| --------------------------------- | ------------------------------------------------------ |
| Once a day, after closing         | One trading day                                        |
| At lunch and after closing        | Half a day                                             |
| Every hour while the shop is open | One hour                                               |
| Only the weekly disk is left      | Up to a week: the time since the disk was last updated |

The till keeps working during a backup, so running it more often costs only disk space.

## What you need

- This repository and Node 24.
- The PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`), the same version as the server or
  newer. If they are not on the PATH, put their folder in `PG_BIN_DIR`
  (on Windows usually `C:\Program Files\PostgreSQL\18\bin`).
- If PostgreSQL runs in Docker, no tools are needed: put the container's name in
  `BACKUP_PG_CONTAINER` and the tools inside it are used.
- `DATABASE_URL`: the address of the database, **as the owner of the tables** (the one migrations
  use, not the application's restricted role, which may not read everything).

Nothing has to be installed or built with pnpm for `backup` and `restore`.

## Back up

```sh
DATABASE_URL=postgres://... node scripts/backup/backup.mjs --to /var/backups/retail-os
```

It ends with `read back and checked` and exit code 0. Anything else is a failure: the message starts
with `FAILED:`, the exit code is 1, no half-made backup is left behind and no older one is removed.

Each backup is a folder, for example `retail-os_retail_2026-12-25T18-00-00Z` (the time is UTC),
with three files that belong together: the data, a list of what it must contain, and their checksums.

**Old copies** are cleared after a good backup: the newest 14 stay, and the newest one of each of the last 12
months. Change that with `--keep` and `--keep-monthly`. A copy that has become damaged is reported,
does not count, and is never removed. If the books in the new backup are _shorter_ than in the last
one, which cannot happen in normal use, the new backup is kept, nothing old is removed and the
command fails so that somebody looks.

### Every day, by itself

Linux, every day at 21:00 (`crontab -e`). Keep the address in a file only you can read, not in the crontab:

```
0 21 * * * . /etc/retail-os/backup.env && node /opt/retail-os/scripts/backup/backup.mjs --to /var/backups/retail-os >> /var/log/retail-os-backup.log 2>&1 || echo "Retail OS backup FAILED" | mail -s "Backup failed" you@example.com
```

Windows: in Task Scheduler create a daily task that runs a `.cmd` file with these lines, and tick
"Run task as soon as possible after a scheduled start is missed":

```bat
set DATABASE_URL=postgres://...
set PG_BIN_DIR=C:\Program Files\PostgreSQL\18\bin
node C:\retail-os\scripts\backup\backup.mjs --to D:\retail-os-backups
```

A backup nobody watches stops one day without anyone noticing. Once a week, look at the date of the
newest folder.

## Keep a copy off the machine

A backup on the same computer does not survive a thief, a fire or a broken disk.

- Use **two USB disks** and swap them: one plugged in, one at home. Copy the whole backup folder.
- Or copy the folder to online storage you already pay for.
- After copying, check the copy where it is now. This needs no database:

  ```sh
  node scripts/backup/restore.mjs --check /media/usb/retail-os_retail_2026-12-25T18-00-00Z
  ```

- **It holds customers' names, phone numbers and debts, and the staff's password hashes.** Use a
  disk with encryption switched on (BitLocker, LUKS), and never send a backup by email or chat.

Two things are not in it. Keep them with the owner's other important papers: the API's settings
(`JWT_SECRET` and the rest of its environment) and the passwords of the database roles. Without the same
`JWT_SECRET` nobody's one-time codes work on the restored copy; recovery codes still do.

## Restore

```sh
DATABASE_URL=postgres://... node scripts/backup/restore.mjs /var/backups/retail-os/retail-os_retail_2026-12-25T18-00-00Z
```

`DATABASE_URL` says which server; the database it names is not touched. The backup goes into a **new**
database, for example `retail_restored_20261225_190312`. Then the copy is compared with what the
backup says it must hold: every table, row for row, the balance of every account, the closed year,
and the guards that stop the books from being edited. `Restored into the database` is only printed
when all of it matches; otherwise the new database is removed again.

Everyone is signed out of the restored copy, so a session that was ended after the backup does not come
back to life.

### After losing the computer

1. Install PostgreSQL (the same version or newer), Node and this repository on the new one.
2. Restore the newest good backup under the usual name. `--create-roles` makes the database roles
   that a new server does not have yet:

   ```sh
   DATABASE_URL=postgres://postgres:...@localhost:5432/postgres \
     node scripts/backup/restore.mjs <backup folder> --into retail --create-roles
   ```

3. Give the application's role a password (roles come back without one):

   ```sh
   DATABASE_URL=postgres://postgres:...@localhost:5432/retail APP_DB_PASSWORD='...' \
     pnpm --filter @retail/api db:app-role
   ```

4. Start the API, sign in, and look at the last sale: its time is the moment you go on from. Type in
   what was sold after it from the paper receipts.
5. Look at **Staff**. Someone you removed after the backup is active again; remove them again.
6. Make a new backup.

### Going back to an earlier copy on the same machine

Stop the API first. Restoring over a database that holds data is refused unless its name is typed twice:

```sh
node scripts/backup/restore.mjs <backup folder> --into retail --replace retail
```

Even then nothing is deleted. The copy is made and checked beside the old data and then takes its
name, and the old data stays in a database called `retail_before_restore_<date>`. When you are sure you
do not need it: `DROP DATABASE "retail_before_restore_..."`. The next backup will say the books got
shorter; that is expected once, run it with `--accept-smaller`.

## When it says no

| Message                                       | What to do                                                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `The disk is full`                            | Free some space or use another disk, then run it again. The old backups are still there.                                       |
| `is damaged: the checksum ... is wrong`       | This copy cannot be trusted. Use the one before it, or the one off the machine. If it was on a USB disk, stop using that disk. |
| `pg_dump is version 16 and the server is ...` | Install the newer client tools, or set `BACKUP_PG_CONTAINER`.                                                                  |
| `does not have the database role`             | Add `--create-roles`.                                                                                                          |
| `already holds data, so it was not touched`   | Leave out `--into`, or read "Going back to an earlier copy".                                                                   |
| `permission denied`                           | `DATABASE_URL` uses the application's role. Use the owner of the tables.                                                       |
| `This backup holds less than ...`             | Is `DATABASE_URL` the right database? If you just restored an older copy on purpose, use `--accept-smaller`.                   |

## The drill

```sh
pnpm install && pnpm drill
```

One command that proves all of the above from nothing, in under a minute (`scripts/backup/drill.mjs`). It
trades for a day through the real API, closes last year, backs up **while the till is selling**, and
restores. On the copy it checks the row counts, the trial balance account by account, stock against
its movements, that the guards still refuse twelve kinds of tampering, that the closed year stays closed,
and that a sale goes through as the application's restricted role. Then come the bad cases: a changed
byte, a wrong checksum, half a dump, a missing file, a lost row, a database with data, a full disk, a
missing role. CI runs it on every pull request.

Without `DATABASE_URL` it starts PostgreSQL 18 from `compose.dev.yml`. With it, the database name must
end in `_drill`; only that database, its copies and the role `retail_drill_app` are touched.

The drill proves the _method_. It does not prove _your_ backups: for that, restore one of them
twice a year.

## How it works

See [ADR 0006](adr/0006-backups-prove-themselves.md).
