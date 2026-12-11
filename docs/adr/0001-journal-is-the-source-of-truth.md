# The journal is the source of truth, and `jobs` is a cache of the fold

A job has to survive its own process dying, so its history cannot live in memory or in a row that is edited in place. `events` is append-only and authoritative; `JobState` is `Journal.fold`, a pure `reduce` over that log; the `jobs` row is a projection written in the same transaction, used to claim and list work but never trusted over the events. The cost of the decision is that the cache can drift from the log, which is why `verify` refolds and compares rather than assuming.

## Considered Options

- **A mutable `jobs` row updated in place.** Simplest, and what most job runners do. Rejected because a hard kill leaves no record of what was attempted, and there is nothing to replay.
- **Events plus a separate read database.** Rejected as disproportionate: one SQLite file already gives atomic append-and-project in a single transaction.

## Consequences

Every write goes through `Journal.append`, which folds, appends, and writes the projection inside one transaction. Any code that reads `jobs` is reading a cache, so a divergence is a bug to detect, not a fact to act on.
