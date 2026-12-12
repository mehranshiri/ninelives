# ninelives

A crash-proof agent runtime. Kill the process mid-workflow and it resumes from its last checkpoint without repeating side effects. It can also wait for a human or a webhook with nothing running.

**Status: work in progress, step 3 of 6.** What is here now is the durable core, the approval gate, and an idempotent payout against a mock bank. The crash harness and multi-worker leasing land next.

## What works today

- Append-only event journal in SQLite, one row per step, written before the effect happens
- Deterministic reducer: `reduce(state, event)` is a pure function, so replaying the journal reproduces the state
- `pnpm run:job <jobId>` executes a workflow and journals every step
- A run that reaches an approval gate journals `suspended` with a single-use token and the proposal, releases its lease, and exits. Nothing waits: there is no process and no poll
- `pnpm signals` serves `POST /signals/:token` so an approval or a denial arrives over HTTP
- `pnpm bank` runs the mock bank: its own process, its own SQLite ledger, charged by idempotency key
- The payout step charges the bank with the key derived from the job and the step's position, and journals the receipt the bank returned. A retried attempt presents the same key and is absorbed as `replayed`, so the ledger keeps one row
- A step that fails transiently is journaled as `step_failed` and retried with the same key, three attempts with backoff
- A finished run ends with `EFFECTS bank=1 expected=1`: the journal's count of effects beside the count the bank actually holds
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

The approval gate suspends the run: the process exits and the job waits with a token and no lease until a signal arrives. The payout step charges the bank and journals the receipt it got back. There is no local file standing in for the payment: the effect lives in the bank's ledger, in another process, in another database.

## Charging the payout

```sh
pnpm bank                    # in another terminal, on 127.0.0.1:4310
MOCK_BANK_FAIL_ONCE=1 pnpm bank   # fail each key's first call with a 503

pnpm run:job job-1           # stops at human_approval
pnpm signals                 # in another terminal
curl -X POST localhost:3000/signals/$TOKEN \
  -H 'content-type: application/json' \
  -d '{"decision":"approve"}'
pnpm run:job job-1
```

The last line of a finished run is the proof:

```
EFFECTS bank=1 expected=1
```

`expected` is the number of succeeded steps carrying a receipt in the journal; `bank` is how many of those keys the bank's ledger holds a charge for. They are read from two databases on purpose, so agreement is evidence rather than a claim the runtime makes about itself. If the bank is unreachable the line reads `bank=unavailable`, because a down witness is not a failed job.

Ask the bank directly:

```sh
curl 'localhost:4310/ledger?job=job-1'   # the charges
curl localhost:4310/ledger/$KEY          # one charge plus every attempt: charged, replayed, failed
```

## Requirements

Node 22.6 or newer, pnpm 10.
