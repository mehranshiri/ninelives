# Process death is not a transition

There is no crash event and no `crashed` status. A `kill -9` simply leaves `step_started` with no terminal event, so the job stays `running` holding a lease that will expire, and `Journal.claim` treats an expired lease as claimable. Recovery needs no repair step, no supervisor, and no extra state.

## Considered Options

- **A `worker_lost` event written by a supervisor or reaper.** Rejected because it needs a second process whose own death is unhandled, and because deciding when a worker is "lost" is exactly the lease expiry it duplicates.
- **An explicit `crashed` status.** Rejected as a state that must be reconciled rather than derived.

## Consequences

`running` is ambiguous: it means either "a worker is on it" or "a worker died recently". The only evidence separating the two is the lease deadline, so a job cannot be declared dead faster than the lease expires. Because a crash leaves only an intent, an Attempt is counted when `step_started` is journaled: a crash after that point consumes one, while a crash before it consumes none.
