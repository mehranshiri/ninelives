# Leases are operational state, not part of the fold

`lease_owner` and `lease_expires_at` live only in the `jobs` projection. Suspension, completion, and failure clear them in that same `UPDATE`; no event records a release. Leases answer "who is holding this right now", which is a question about processes, not about the history of the work, and the fold is meant to be a pure function of the journal alone.

## Considered Options

- **A `lease_released` event.** Replayable, but it puts worker identity into the domain fold and doubles the event count for bookkeeping nobody replays.
- **Deriving the lease from claim and suspension events plus a clock.** This would require a clock inside the reducer, which is the one thing the reducer must never have.

## Consequences

Lease state cannot be rebuilt by replay, so `verify` must compare status, cursor, and reason only, and must not compare leases. If worker identity ever needs to be audited, this decision has to change into an event, which is why it is written down.
