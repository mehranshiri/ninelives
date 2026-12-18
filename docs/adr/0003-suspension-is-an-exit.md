# Suspension is an exit, and approval returns the job to `pending`

Waiting on a human must not cost a worker. When the runner reaches an `approval` step it appends `suspended` with a token and a proposal, releases its lease, returns, and the process ends. Approval appends `signalled` and moves the job to `pending` rather than `running`, so the worker that resumes it need not be the one that suspended it.

## Considered Options

- **A parked thread or a poll loop.** The obvious implementation, and the one the design exists to avoid: it costs money while idle and dies with the machine that was waiting.
- **Resuming to `running` with the lease retained.** Rejected because the suspending worker is gone; its expired lease would have to be waited out before anyone could continue.

## Consequences

A suspended job holds no lease and consumes no worker, proven by the worker's pid no longer existing. The other side of that is unbounded waiting: with no timeout and no token expiry, a lost webhook means a job that never finishes. The signal endpoint is therefore a separate process that journals decisions and never claims jobs.
