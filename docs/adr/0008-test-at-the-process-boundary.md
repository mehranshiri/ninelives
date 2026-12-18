# Test only at the process boundary, and never mock the witness

The claim being made is that a real process can be killed and the work still completes without a duplicate effect. Only a test that spawns real processes, kills them, and reads the result from a system outside the runtime can support that. So the primary seam is the process boundary: spawn the CLI, POST over real HTTP, read `timeline`, `jobs`, exit codes, and the external ledger. SQLite and the mock bank are never faked, because mocking the witness removes the proof. The secondary seam is the pure reducer, tested table-driven with no mocks and no I/O.

## Considered Options

- **A mocked journal and in-memory assertions.** Fast, and it cannot distinguish "the effect happened once" from "our fake says it did".
- **Calling `runJob` directly against in-memory SQLite.** Skips the claim path, the process exit, and the lease expiry, which are the parts most likely to be wrong.

## Consequences

Tests cost seconds each and need `tsx`, so a full run is around twelve seconds rather than milliseconds. Every run needs its own data directory, since the default `.data/` is shared state. Ticket worktrees live under `.tmp/` and must be excluded from test collection, or the same tests run twice and the worktree copies execute against the root's `bin/`.
