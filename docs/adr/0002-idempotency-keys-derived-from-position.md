# Idempotency keys are derived from position, not generated

A retry after a crash must produce the same key as the attempt that died, otherwise an idempotent receiver cannot absorb the duplicate. The key is `sha256(jobId:stepIndex:stepName)` truncated to 32 hex characters, with no attempt number and no randomness, and it is journaled in `step_started` before the effect runs. Position-derived keys are only stable if the plan is stable, so the plan is materialized at `job_created` and resume never re-decides the shape of the run.

## Considered Options

- **A random UUID per attempt.** Trivial to generate, and precisely wrong: the retry after a crash would carry a fresh key and charge the card twice.
- **A counter row per step.** Extra state to keep consistent, and it can drift from the journal.

## Consequences

Renaming a step or reordering the plan changes every downstream key, so re-planning after a failure is deliberately out of scope. The guarantee is effectively-once, not exactly-once: execution is at-least-once, and duplication is prevented only by a receiver that honours keys.
