# ADR 0009: One-time codes as the second factor

Status: accepted

## Context

A password was all it took to be the owner. It can be watched over a shoulder at the till, reused from a site that
leaked it, or given away on the phone.

## Decision

- **A code from an authenticator app (TOTP, RFC 6238).** It works without a network on the phone, costs nothing and
  needs no other company. Text messages cost money and can be redirected; passkeys are stronger, and can be added
  beside this later.
- **No new package.** The code is a few lines around Node's own HMAC, tested with the numbers in the RFCs. The QR code
  is drawn by our own code in the browser, because it holds the secret and must not go to a drawing service.
- **Two steps, one session.** A right password is answered with a challenge that lives five minutes, has a token type of its
  own and opens nothing. The session starts with the code. Any change to the account voids the challenge.
- **Each code works once**, and none older than the last one used. Wrong codes count with wrong passwords: five, then
  the account is locked for 15 minutes. The right password in between does not start the count again.
- **The secret is encrypted** with a key made from `JWT_SECRET`, so a copy of the database is not enough to make codes.
- **Eight recovery codes**, 120 random bits each, stored as hashes, each good once.
- **Turning it on takes the password and a first code; turning it off takes the password and a code.** The owner
  can turn it off for someone who lost everything. For an owner whom nobody else can help there is a
  command on the server, `owner:second-factor-off`.
- **Everyone may, an installation can insist.** With `REQUIRE_SECOND_FACTOR=true`, owners and managers who sign in with a
  password reach nothing before their codes are set up. It is off by default, so that an upgrade does not stop a
  shop at its door, and so that a demo with shared accounts keeps working. Single sign-on is left to its provider.

## Consequences

- **`JWT_SECRET` can no longer be changed without thought.** After a change nobody's codes can be checked: people use
  a recovery code, or have their codes turned off and set up again.
- The clocks of the server and the phone have to agree to about half a minute. A code is accepted one step early or late, so it
  lives for up to 90 seconds instead of the 30 that ASVS 6.5.5 asks for; it still works only once.
- A code can be asked for on a false page and passed on within that time. Only passkeys stop that.
