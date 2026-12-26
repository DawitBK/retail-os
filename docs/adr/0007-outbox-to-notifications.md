# ADR 0007: The outbox feeds notifications

Status: accepted

## Context

Sales, purchases, returns and closes have written to `outbox_events` from the start, and nothing read it.
An outbox without a reader is only a table that grows. The first question was what should read it.

## Decision

- **Two things are worth telling a person:** a product that has to be reordered, and a year that was closed
  for good. The rest stays on record. The alerts page keeps showing the present state; a
  notification marks the moment, which a live list cannot do.
- **The crossing counts, not the level.** The stock movements of the event say what the stock was before and
  after, so only the sale that reaches the reorder point makes a message. No "already told" flag is needed, and
  a product that is restocked and runs low again is announced again.
- **A loop inside the API process**, not a queue or a second service: a shop runs one process. Rows are
  claimed with `FOR UPDATE SKIP LOCKED`, so more processes are safe.
- **The event and what it causes are committed together**, each event in its own savepoint, and
  `(event_id, user_id)` is unique. That gives exactly one message, because the message lives in the same
  database. An email or SMS could not have that guarantee; if one is added, it must go out after the commit and
  keep its own delivery state.
- **Timestamps come from the application clock**, like everywhere else (`common/time.ts`), and events older than
  a week are passed over, so replayed or imported history is not announced as news.

## Consequences

- Handled events stay in the table. They are small; clearing them is not done yet.
- A message comes up to `OUTBOX_POLL_MS` after the event.
