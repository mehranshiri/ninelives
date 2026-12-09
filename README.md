# ninelives

A crash-proof agent runtime. Kill the process mid-workflow and it resumes from its last checkpoint without repeating side effects. It can also wait for a human or a webhook with nothing running.

**Status: work in progress, step 1 of 6.** What is here now is the durable core. The mock bank, idempotency keys, suspend and resume over HTTP, and multi-worker leasing land next.

## What works today

- Append-only event journal in SQLite, one row per step, written before the effect happens
- Deterministic reducer: `reduce(state, event)` is a pure function, so replaying the journal reproduces the state
- `pnpm run:job <jobId>` executes a workflow and journals every step
- `pnpm timeline <jobId>` prints the journal for one job
- `pnpm verify [jobId]` refolds the journal and asserts the cached status matches
- `pnpm jobs` lists jobs and their status

## The workflow so far

`validate_invoice -> human_approval -> issue_payout -> send_receipt`

The approval step suspends the run. In step 1 the payout and receipt steps write to local effect files so the journal can be checked against something outside the process.

## Requirements

Node 22.6 or newer, pnpm 10.
