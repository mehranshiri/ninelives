# The bank owns the proof, and its receipt is stored rather than recomputed

The evidence that an effect happened exactly once cannot come from the system that claims to have made it. So the mock bank is a process with its own SQLite file, the runtime reaches it only over HTTP, and the proof line reads `expected` from the journal and `bank` from the ledger. Agreement between two databases is evidence; a number the runtime computed about itself is not. A charge is keyed by the idempotency key as a primary key, so the second call with the same key loses the insert and gets the winner's stored receipt back with `replayed: true`. The receipt is stored, never re-derived: recomputing it from the key would prove nothing about what the bank recorded.

## Considered Options

- **A `charges` table in the runtime's database.** One file to manage, but killing the agent and deleting its database would then also erase the witness, and the demo's central claim would rest on the same file it is meant to check.
- **Recomputing the receipt from the idempotency key.** Cheaper than a read, and indistinguishable in output, but it makes a replay look correct even if nothing was charged.
- **A `replays` counter on the charge row.** Adequate for the count, but a replay then has no timestamp and no order, so the attempt history a reviewer wants to see is gone.
- **Silently reusing a key for a different amount.** Would let a retry with drifted input book the wrong number while reporting success.

## Consequences

The bank is a third process in every demo and every test that finishes a job, and its ledger survives `pnpm clean` only because `clean` deletes `.data/` where both databases live. The proof line degrades to `bank=unavailable` rather than failing a job, so a demo with no bank prints an honest line instead of a red run. `MOCK_BANK_FAIL_ONCE` is an in-memory set, so the forced failure is per key and per bank process, never persisted.
