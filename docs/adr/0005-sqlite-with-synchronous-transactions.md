# One SQLite file, with synchronous transactions and compare-and-set status writes

Appending an event and projecting it into `jobs` must happen atomically, or the cache can disagree with the log at exactly the moment a worker dies. `better-sqlite3` gives a synchronous transaction for that, so the whole write path is one `db.transaction(...)` with no await points inside. The status write is a compare-and-set against the status the writer observed, so a lost race raises `ConflictError` instead of silently overwriting.

## Considered Options

- **Postgres.** Correct for many hosts, but it puts a server on the demo path, and the demo has to run offline with no Docker.
- **An async driver.** Every await inside the transaction is a chance to interleave, which is the hazard this design is trying to remove.
- **No migration framework, reset by deleting the data directory.** Events are immutable, so a schema change is a replay and backfill rather than a migration script.

## Consequences

One SQLite file is one host. The lease is correct there and is not correct for a replicated store, so multi-machine coordination is out of scope by construction.
