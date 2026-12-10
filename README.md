# ninelives

A crash-proof agent runtime. Kill the process mid-workflow and it resumes from its last checkpoint without repeating side effects. It can also wait for a human or a webhook with nothing running.

**Status: work in progress, step 2 of 6.** What is here now is the durable core and the approval gate. The mock bank, retries, the crash harness, and multi-worker leasing land next.

## What works today

- Append-only event journal in SQLite, one row per step, written before the effect happens
- Deterministic reducer: `reduce(state, event)` is a pure function, so replaying the journal reproduces the state
- `pnpm run:job <jobId>` executes a workflow and journals every step
- A run that reaches an approval gate journals `suspended` with a single-use token and the proposal, releases its lease, and exits. Nothing waits: there is no process and no poll
- `pnpm signals` serves `POST /signals/:token` so an approval or a denial arrives over HTTP
- `pnpm timeline <jobId>` prints the journal for one job
- `pnpm jobs` lists jobs with status, cursor, reason, and lease holder

## Approving a job

```sh
pnpm run:job job-1          # stops at human_approval, prints the token and the proposal
pnpm signals                # in another terminal
curl -X POST localhost:3000/signals/$TOKEN \
  -H 'content-type: application/json' \
  -d '{"decision":"approve"}'
pnpm run:job job-1          # resumes and finishes the payout
```

`{"decision":"deny"}` parks the job as `failed` with reason `denied`, and the payout never starts. A token is single use: a duplicate delivery answers `200 {"applied":false}` and changes nothing.

## The workflow so far

`validate_invoice -> human_approval -> issue_payout`

The approval gate suspends the run: the process exits and the job waits with a token and no lease until a signal arrives. The payout step writes to a local effect file, so the journal can be checked against something outside the process. A mock bank replaces it in ticket 03.

## Requirements

Node 22.6 or newer, pnpm 10.
