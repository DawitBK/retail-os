# Notifications

Every change that matters writes a row to `outbox_events` in the same transaction. The API reads those
rows every few seconds and turns some of them into notifications, one per person, on the
**Notifications** page of the web app.

| What happened                                                                                        | Who hears it                | When                                                        |
| ---------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------- |
| A sale, a return to a supplier, approved damage or a stock count took a product to its reorder point | Owner, managers             | Once, when it gets there; not again for every sale after it |
| The same took the last one                                                                           | Owner, managers             | Once                                                        |
| A financial year was closed                                                                          | Owner, managers, accountant | Once                                                        |
| Five wrong passwords or one-time codes locked an account                                             | Owner                       | Once per lock, with the address the last one came from      |
| A manager's refund, void or discount waits for the owner                                             | Owner                       | Once per question                                           |
| The owner said yes or no                                                                             | The person who asked        | Once                                                        |

One sale that takes several products down makes one message with all of them. If the shelf was filled up
again before the message was made, there is no message. The **Alerts** page is something else: it shows
how things stand now, worked out each time it is opened. A notification says that something happened.

Nothing is sent by email or SMS.

## What it promises

- **One message per person per event**, also when several API processes run, when one crashes half-way, and
  when an event is handled again (a unique index makes sure).
- **A failure does not get lost and does not hold up the others.** A failing event is tried five times,
  after 5 seconds, 20 seconds, 80 seconds and about 5 minutes. Then it is kept with the reason in
  `last_error`, and the API log has an error line.
- **No flood.** Events older than seven days are passed over, for example after the API was off for a month.
  Everything that was waiting before the dispatcher existed was marked as done by migration `0007`.

## Looking after it

`OUTBOX_POLL_MS` (default 5000) says how often to look; 0 turns it off in a process.

```sql
-- what is waiting, and what was given up on
select topic, count(*) filter (where failed_at is null) as waiting, count(failed_at) as failed
  from outbox_events where processed_at is null group by topic;

-- after the cause is fixed, try the failed ones again
update outbox_events set failed_at = null, attempts = 0, next_attempt_at = now()
 where failed_at is not null;
```
