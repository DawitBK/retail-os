# ADR 0010: The owner's approval, and counting the cash

Status: accepted

## Context

One manager could refund, void or discount any amount, and nobody was told. Nobody ever counted the drawer against the
books either, so cash that was missing stayed unseen.

## Decision

- **Refused first, then asked.** Above the limit the request is refused with `owner-approval-required`, and the same
  request is kept as a question for the owner. Nothing is recorded half-way: there is no sale "waiting to be void".
- **A yes is a permit, not the act.** The person asks again and it goes through once. So every rule is checked at the
  time it happens (stock, credit, an earlier refund), not at the time of the yes. A permit belongs to one person and one
  request, compared by a hash of what was asked; another amount is another question. It ends after 24 hours.
- **Asking twice is one question.** The question is written after the refused transaction was rolled back, and a second one
  finds the first.
- **The count is blind.** Whoever counts is asked for an amount and is shown nothing, and a cashier is not told the result.
  A count that knows the answer proves nothing.
- **Expected is what the books say at that moment**, read inside the transaction of the count. A difference stays that number
  however much is sold until it is decided.
- **A difference is booked only when somebody else accepts it**, to an account of its own (6130), so that it can be
  seen over the months. The owner may accept an own count: in a small shop there is nobody else.
- **Settings, not code.** A shop with one manager who is family and a shop with ten branches want other limits.

## Consequences

- A manager has to do a large refund twice, with the owner in between. If the owner cannot be reached, it waits.
- One cash account means one count for the shop. A count per till needs tills with an opening float and shifts, which this does not have.
- Amounts are compared per sale. Many small ones on different sales ask nobody; they are in the audit trail and in the
  counts of voids and returns.
