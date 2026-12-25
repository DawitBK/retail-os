# ADR 0008: A session ends at once

Status: accepted

## Context

The access token carried the person's role and was believed until it ran out, 15 minutes at most. Switching an account
off, taking a role away or signing out only stopped the _next_ token. In a shop that is the moment it matters most:
somebody is dismissed while standing at the till.

## Decision

The token says who and in which session (`sub`, `sid`), and nothing about what they may do. For every request
the guard asks the database, in one query on two indexes, whether the person is active, whether the session still has an
unrevoked refresh token, and what their role is now.

**Rejected:** a list of revoked tokens in memory (lost at a restart, and wrong with two processes); shorter tokens (a
smaller hole, and more refreshes).

## Consequences

- Signing out, a new password, switching off, a changed role, the identity provider's back-channel logout and the reuse
  of a stolen token all take effect on the next request.
- One more small query per request.
- Access tokens from before this change have no `sid` and are refused: everyone signs in once more after the
  upgrade.
