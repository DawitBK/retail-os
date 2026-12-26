# ADR 0006: A backup proves itself

Status: accepted

## Context

The scorecard called the books "the data that must survive", and nothing showed that they would. A
dump that was never restored is a hope. The people who run this are shop owners, not database
administrators, so the tool has to notice what they would not.

## Decision

- **PostgreSQL's own `pg_dump` in the custom format**, driven by small Node scripts without
  dependencies (`scripts/backup/`). They need the client tools and nothing else, so they work on a
  machine where the application does not. The tools can also be run inside the database's container,
  where their version always fits.
- **The backup says what it must contain.** The dump and a fingerprint (rows and a checksum per table,
  every account's balance, the guards) are read from the same exported snapshot while the shop goes on
  selling. A restore works the fingerprint out again on the copy and refuses to call it restored
  unless they are equal.
- **A name means finished.** A backup is written under a temporary name, read back in full, and renamed
  last. A failure leaves nothing that looks like a backup, and rotation only happens after a success.
- **Nothing is overwritten.** A restore makes a new database. Taking the place of an existing one needs
  its name typed again, and the old one is renamed, not dropped.
- **Rotation assumes the worst.** Copies are checked again before they are counted, damaged ones are
  left for a person, and when an append-only table has become shorter nothing is removed at all.
- **Roles are named, not copied.** The backup lists the roles it needs; `--create-roles` makes them as
  ordinary roles without a password. Password hashes and superuser rights do not travel in a file.
- **The API can run as a role that owns nothing** (`db:app-role`). The owner of a table can switch its
  triggers off, so a guard only holds against someone who is not the owner. Migrations and backups use
  the owner; the API does not have to.

## Consequences

- What happened since the last backup is lost. Continuous archiving (WAL) would shrink that to minutes,
  but needs a second machine and someone to look after it; it can be added beside this later.
- The checksum finds damage, not forgery: whoever can write to the folder can write a new checksum.
  Keep the copy off the machine where others cannot reach it.
- Backups are not encrypted by the tool. The runbook says to use an encrypted disk.
- The fingerprint reads every row at every backup and restore. That takes seconds for a shop's database.
