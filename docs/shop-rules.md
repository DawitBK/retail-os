# Rules a shop can set

These say how much one person may do alone. Each is a setting of the API with a default, so a shop can choose its
own. Why they work the way they do is in [ADR 0010](adr/0010-owner-approval-and-cash-count.md).

| Rule                                                                                | Setting                | Default | Other values                                         |
| ----------------------------------------------------------------------------------- | ---------------------- | ------- | ---------------------------------------------------- |
| A manager's refund, void or discount above this many birr waits for the owner       | `OWNER_APPROVAL_ABOVE` | `5000`  | `0`: every one waits; `off`: none does               |
| The Alerts page says so when cash moved on an earlier day and was not counted since | `CASH_COUNT_REMINDER`  | `true`  | `false`: counting stays possible, nobody is reminded |
| A session at a shared till ends this many hours after signing in                    | `TILL_SESSION_HOURS`   | `12`    | 1 to 24                                              |
| A session in an office ends this many days after signing in                         | `OFFICE_SESSION_DAYS`  | `7`     | 1 to 90                                              |
| Cashiers see cost prices, stock value and profit                                    | `CASHIERS_SEE_COSTS`   | `false` | `true`                                               |

A new value counts from the next start of the API. A session that is already open keeps the end it was given.

## The owner's approval

When a manager asks for more than the limit, nothing happens yet: they are told that the owner has to agree, and the
owner finds the question under _Approvals_ and as a notification. After a yes the manager does the same thing
again, and it goes through **once**, for exactly what was asked, within 24 hours. After a no they see the reason.

- **Refund**: refunds on one sale are added up, so it does not help to split them.
- **Void**: the total of the sale, or the amount of the expense.
- **Discount**: what the sale is below the list prices, whether as a discount or as a lower price on a line.

The owner is never asked. A cashier cannot refund, void or give a discount at all.

It does not cover everything: amounts on **different** sales are not added up, and a manager can still change
a list price in the catalogue. Both are in the audit trail.

## The cash count

At closing, whoever has the till counts **all the cash in the shop** and hands in the amount under _Cash count_.
The page does not say what should be there, and does not tell a cashier afterwards either.

- When it is what the books say (account 1000), that is all.
- A difference waits, and is on the Alerts page. A manager who did not count, or the owner, either **accepts** it, which
  books it to 6130 Cash Short and Over, or has the cash **counted again**. Above `OWNER_APPROVAL_ABOVE` only the owner can accept.
- A new count takes the place of one that still waits.

There is one cash account for the whole shop, so a count says that cash is missing, not at which till.

## Sessions

A cashier is always at a till. Everyone else says so when signing in, with _This computer is a shared till_; the browser
remembers it. Half an hour before the end the page says when it is. These are the longest a session can last; one that is
not used at all ends after `REFRESH_TOKEN_TTL_SECONDS` if that comes first. There is no shorter limit for a till that
nobody touches: sign out, or lock the screen.
