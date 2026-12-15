# Spec: ninelives, a crash-proof agent runtime

Status: agreed, ready for implementation.
Scope: a single SQLite-backed runtime, one workflow, one proof harness.
Repository: `github.com/mehranshiri/ninelives`.

## Problem Statement

An agent that does real work lives longer than a process. It calls an API that charges a card, sends a message, opens a ticket, then does four more steps. Today that work is all-or-nothing:

- If the process dies at step nine of twelve, the run is lost, or it restarts from zero.
- If it restarts, the side effects repeat. A retry after a crash is not a retry for the customer who just got charged twice.
- If the agent must wait on a human or a webhook, the usual implementation keeps a process alive, a thread parked, or a polling loop. Waiting costs money and dies with the machine that was waiting.
- Durable execution engines solve this properly, but adopting one is a large dependency, and almost no agent demo shows what actually happens on a hard kill.

The reviewer has the symmetric problem: there is no small, readable artifact that demonstrates checkpointing, crash resume, non-duplicated effects, and real suspension, with evidence rather than a log line.

## Solution

A small TypeScript runtime built on three ideas.

1. **The journal is the truth.** Every step write is an append-only event with the intent recorded before the effect happens. State is a pure fold over that journal.
2. **Keys are derived, not generated.** Each step's idempotency key is a hash of its position in the work, so a retry after a crash reproduces the same key and an idempotent receiver absorbs it.
3. **Suspension is an exit.** A job waiting on approval is not a parked process. The run loop returns, the process exits, the job becomes claimable again only after a signal arrives.

The proof lives outside the runtime. A mock bank process owns its own ledger of accepted keys. The demo kills the agent with an external `kill -9` in the window where the bank has accepted the charge but the agent has not journaled the outcome, resumes it, and then asserts that the bank recorded exactly one payout.

## Objectives and Evidence

Four objectives, each paired with the artifact that proves it. A claim without an artifact does not count.

1. **Crash recovery.** Start a workflow, execute several steps, kill the process, restart it, and show that execution resumes from the correct checkpoint. Evidence: `timeline` shows no step with two `step_succeeded` events, the cursor after resume equals the number of completed steps, and `verify` exits 0. Demo: `demo/crash.sh`.
2. **Side-effect safety.** Interrupt a payment-like call and show that idempotency prevents a duplicate effect. Evidence: the bank's own ledger has exactly one charge carrying the step's key, the competing attempt is recorded as `replayed`, and the payout step has exactly one `step_succeeded`. Assertion line: `EFFECTS bank=1`.
3. **Human in the loop.** Pause execution, approve over HTTP, resume, with no worker alive while waiting. Evidence: `ps` shows no agent process during the wait, the job is `suspended` with no lease holder, the approval returns 200, and the run finishes. Demo: `demo/approval.sh`.
4. **Failure injection.** Crash at every execution stage, including after an external effect and before checkpoint persistence, and document what is guaranteed. Evidence: the crash-point matrix below, the failure-injection tests, and `verify` run after every kill. Demo: `demo/chaos.sh`.

## User Stories

1. As a workflow author, I want to describe a task as a named plan of ordered steps, so the shape of the work is explicit and durable.
2. As a workflow author, I want each step to be a plain async function, so I do not have to learn a new DSL to get durability.
3. As a workflow author, I want to declare that a step needs human approval, so pauses are part of the plan instead of bolted on.
4. As a workflow author, I want terminal and transient errors to be distinguishable, so retries are an explicit decision.
5. As a workflow author, I want a terminal error to stop the job immediately, so a validation bug does not burn three attempts.
6. As a workflow author, I want the attempt count per step, so I can tell flakiness from breakage.
7. As a workflow author, I want the plan fixed when the job starts, so a resume never re-decides the shape of the run behind my back.
8. As a workflow author, I want the approval gate to show the previous step's output, so the human approves a concrete proposal.
9. As an operator, I want to start a job from the command line and get its identifier, so I can script it.
10. As an operator, I want to resume a job with the same command, so I need only one entry point.
11. As an operator, I want to read a job's journal as a timeline, so I can explain what happened without opening SQLite.
12. As an operator, I want to list jobs with their status, so I can find the ones that need attention.
13. As an operator, I want a job whose process was killed to be picked up without manual repair, so a dead worker is not an incident.
14. As an operator, I want to distinguish "waiting" from "crashed", so I do not chase a phantom failure.
15. As an on-call engineer, I want a job that exhausted its retries to stay parked with a reason, so the system does not amplify an outage by retrying forever.
16. As an on-call engineer, I want to reopen a parked job after fixing the cause, so recovery does not mean editing the database.
17. As an on-call engineer, I want a reopened job to reuse its original idempotency keys, so recovery cannot double-charge.
18. As an on-call engineer, I want a command that refolds the journal and compares it with the cached state, so I can trust the cache or prove it wrong.
19. As an on-call engineer, I want that command to fail with a non-zero exit code, so CI can enforce it.
20. As an approver, I want the proposal to include amount, vendor, and invoice, so I approve a number rather than a job id.
21. As an approver, I want to approve or deny with a single HTTP call, so any tool I already use can do it.
22. As an approver, I want a denial to stop the run before money moves, so my "no" is final.
23. As a webhook sender, I want a duplicate delivery of the same signal to be harmless, so my retry policy does not corrupt the job.
24. As a second worker, I want to claim a job atomically, so two processes never run the same job at once.
25. As a second worker, I want an expired lease to become claimable, so a killed worker's job does not stay locked forever.
26. As a reviewer, I want to see the process actually gone while a job waits, so "frees up compute" is a measurement and not a claim.
27. As a reviewer, I want the crash to be a real external `kill -9`, so the demo cannot be dismissed as a test hook.
28. As a reviewer, I want a ledger outside the runtime proving one payout, so non-duplication is evidence.
29. As a reviewer, I want a chaos run that kills the job dozens of times and reports duplicates and losses, so I see robustness magnitude instead of one lucky anecdote.
30. As a reviewer, I want the entire demo to run offline, with no API key and no network, so I can evaluate it in minutes.
31. As a reviewer, I want a README with the problem, the design, and the honest limits, so I can judge the engineering in one sitting.
32. As a reviewer, I want the repository name and description to state the guarantee, so I know what I am looking at before reading code.
33. As a maintainer, I want the idempotency key to be recomputable, so I can detect drift before it becomes a duplicate effect.
34. As a maintainer, I want events to be append-only, so history stays auditable and replay stays possible.
35. As a maintainer, I want an explicit out-of-scope list, so feature requests do not blur what this is.
36. As a maintainer, I want the cache to be verifiable rather than authoritative, so a bug in the projection is detectable instead of silent.
37. As a reviewer, I want each crash point exercised by a test, so I can see which windows are covered instead of trusting a single kill.
38. As a reviewer, I want the guarantees and the non-guarantees written down side by side, so I can tell what the repository proves and what it merely hopes.

## Implementation Decisions

### Storage

One SQLite file, WAL mode, three tables.

- `events`: `id` (autoincrement, global order), `job_id`, `seq` (per job, unique with `job_id`), `type`, `step_index` (nullable, for querying), `payload` (JSON), `created_at`. Append-only. No update, no delete.
- `jobs`: `id`, `status`, `cursor`, `reason`, `lease_owner`, `lease_expires_at`, `created_at`, `updated_at`. This is a **cache of the fold**, never the source of truth.
- `meta`: `schema_version`.

No migration framework. Reset is deleting the data directory. Events are immutable, so a future schema change is a replay plus backfill. Payloads are truncated at 64KB with an explicit marker, because dumping whole model responses into rows is how this design rots.

### Event set

`job_created`, `job_claimed`, `step_started`, `step_succeeded`, `step_failed`, `suspended`, `signalled`, `job_finished`, `job_failed`, `job_retried`.

Every non-deterministic value (timestamp, token, model output, external receipt) is captured in a payload at append time. Nothing is re-derived during replay.

### The state machine

Five states. The transition function is a pure fold, and the reducer takes no clock, no randomness, and performs no I/O.

| From | Event | To | Note |
|---|---|---|---|
| new | `job_created` | pending | creates the row |
| pending | `job_claimed` | running | atomic, writes lease |
| running | `job_claimed` | running | only when the previous lease expired |
| running | `step_started` | running | intent recorded before the effect; consumes an Attempt |
| running | `step_succeeded` | running | advances cursor, stores output and receipt |
| running | `step_failed` | running | records the failed Attempt, already counted at `step_started` |
| running | `suspended` | suspended | writes token and proposal, releases lease |
| running | `job_finished` | done | cursor reached the end of the plan |
| running | `job_failed` | failed | terminal error or attempts exhausted |
| suspended | `signalled` (approve) | pending | advances past the gate |
| suspended | `signalled` (deny) | failed | reason `denied`, gate never runs |
| failed | `job_retried` | pending | resets the attempt budget for the failed step |
| done | any | rejected | absorbing |

Two things are deliberate. **Process death is not a transition.** A crash leaves `step_started` with no terminal event, so the job is still `running` with a lease that will expire, and the claim query treats an expired lease as claimable. Recovery needs no repair step and no extra state. **Approval returns the job to `pending`, not `running`**, so any worker can resume it, including one that did not suspend it.

Illegal transitions raise a conflict error rather than being ignored, and the status write is a compare-and-set against the status the writer observed, so a lost race fails loudly.

### Idempotency

- Key is `sha256(jobId:stepIndex:stepName)`, truncated to 32 hex characters. No attempt number, no randomness.
- The key is journaled in `step_started` **before** the effect executes.
- On resume, the runner recomputes the key for the in-flight step and refuses to run if it differs from any key already journaled for that step. Drift is a bug, and it is cheaper to fail than to charge twice.
- The guarantee is **effectively-once**, not exactly-once: execution is at-least-once and effects are exactly-once only when the receiver honors keys. Two failure modes are documented rather than hidden: a receiver that ignores keys, and a receiver that loses its key store.

### Retries and parking

- Attempts are **derived**, not stored: the count of `step_started` events for `(job, step)` since the last `job_retried` naming that step.
- Three attempts total, backoff `50ms * 2^(n-1)` capped at 2s, jitter included.
- An Attempt is counted when its `step_started` is journaled, so a crash after that point consumes one; a crash before it consumes none.
- Terminal error, or the third failure, appends `job_failed` with reason `terminal` or `retries_exhausted`, and parks the job as `failed`.
- `retry <job>` appends `job_retried`, resets that step's budget, and returns the job to `pending`. Keys are unchanged, so recovery is still duplicate-free.
- The failed list is the dead letter view. There is no separate queue.

### Suspension and signals

- An `approval` step emits `suspended` with a token and a proposal. Convention: the proposal is the previous step's output.
- The run loop returns. The process exits. Nothing polls.
- Signal endpoint: `POST /signals/:token` with `{"decision":"approve"|"deny","note":?}`.
- Token: 32 random bytes, base64url, bound to `(job, step)`, single use, generated at suspension time and stored in the event.
- A duplicate delivery returns `200 {"applied":false}` because a webhook retry is normal, not an error.
- Deny appends `signalled` with decision `deny` and fails the job with reason `denied`; the post-approval steps never start.
- No editing of the proposal, no HMAC, no expiry. Documented as production gaps.
- A suspended job holds no lease, so it consumes no worker.

### Leases and multi-worker

- Claim is one atomic update: `status = 'pending'` or `status = 'running'` with `lease_expires_at < now`.
- Default lease 10s, heartbeat every 2s, both overridable for demos.
- A worker loop is a plain poll, roughly 60 lines, no pool library.
- Phase one runs two workers in one process for the demo; separate processes are a packaging detail, and `ps` output is part of the evidence.

### Workflow under test

`validate_invoice -> human_approval -> issue_payout -> send_receipt`, always gated. Conditional gates are deliberately avoided: a fixed plan makes the state machine and the demo simpler, and conditional approval would be a new step kind.

### Mock bank

- A separate process with its own database, so killing the agent cannot roll back a committed charge.
- Accepts a charge with an idempotency key, stores it, returns a receipt.
- Replaying the same key returns the original receipt with `replayed: true`.
- `MOCK_BANK_LATENCY_MS` delays the response **after** the charge is committed. This is the crash window, and it is realistic: it is just a slow API.
- `MOCK_BANK_FAIL_ONCE` makes the first call fail with a 503 so the retry path is demonstrable.

### Crash injection and crash points

- No fault hook inside the runtime. A demo script watches for an observable condition, then sends `kill -9` to the agent process from outside.
- Self-killing from inside the engine would be a test hook wearing a costume, and a reviewer is entitled to dismiss it.
- The chaos harness repeats this at randomized points, resumes, and prints a table: kills, duplicate effects, lost effects, recovery time.

Each crash point is reached by watching, not by instrumenting:

| Crash point | Condition the harness watches | What is durable at the kill | Expected after resume |
|---|---|---|---|
| Before the effect | `step_started` for the step is journaled, the bank has no row for the key | intent only | step re-executes, one charge |
| After the effect, before the checkpoint | the bank ledger has the key and the journal has no `step_succeeded` for that step | effect committed, outcome unjournaled | re-executes with the same key, bank returns the original receipt as `replayed`, one charge |
| After the checkpoint | `step_succeeded` for the step is journaled | effect committed, outcome journaled | step is skipped, one charge |
| While suspended | job status is `suspended` | token and proposal, no lease, no process | nothing happens until a signal arrives |
| While holding a lease | `job_claimed` is journaled and nothing follows | lease live, owner dead | another worker claims after expiry, same keys |
| Between retries | `step_failed` is journaled with attempts below the limit | intent plus failure, no success | retries with the same key |

Windows are widened on purpose so a kill can land inside them. `MOCK_BANK_LATENCY_MS` makes the bank commit the charge and then wait before responding, which widens the post-effect window because it is simply a slow API. A demo-level step delay widens the pre-effect window. Both live in the demo harness and the mock external system, never in the engine.

### Observability and verification

- `timeline <job>` prints the journal, one line per event: seq, timestamp, type, detail. This output is the demo asset.
- `verify [job]` refolds the journal, compares status, cursor, and reason with the cache, and checks that no step used two different idempotency keys. Exit code is non-zero on divergence.
- `jobs` lists jobs with status, cursor, reason, and lease holder.

### Proof line

Every demo ends with the same machine-checkable block, for example `EFFECTS bank=1 outbox=1 expected=1`. Tests assert the same facts the README claims.

### Stack

TypeScript strict, Node 22.6 or newer, pnpm 10, `better-sqlite3` for synchronous transactions (append and status write in one transaction is the core requirement), `tsx` to run, Vitest to test, MIT license. No Docker anywhere in the demo path.

## Testing Decisions

### What makes a good test here

Test only what an outsider can observe:

- process exit codes and printed output,
- HTTP status and body,
- the journal as printed by `timeline`,
- the bank's ledger, which is a separate system,
- whether a process exists.

Never assert on private functions, internal call order, or counters that are not in the journal. Asserting on journal event types is allowed because the journal is a product surface, not an implementation detail.

### Seams

One primary seam: **the process boundary**. Tests spawn real processes, `kill -9` them, drive the signal endpoint over HTTP, and assert on the bank ledger, the timeline output, and `verify`'s exit code. This is the highest seam available and it is the only one that can prove the actual claim.

One secondary seam: **the pure reducer**. Determinism is a contract that `verify` exposes, so the transition table is worth testing directly: table-driven, no mocks, no I/O.

The journal module is also exercised directly for its contract: sequence numbering, illegal transitions, compare-and-set conflicts, and cache divergence detection. These are behaviors of a public module, not internal details.

Deliberately not mocked: SQLite, and the bank in integration tests. Mocking the witness would remove the proof.

### Prior art

None yet; the repository is new. Vitest defaults for unit tests, `node:child_process` for the process seam, one temporary data directory per test.

### Failure injection

Every row of the crash-point matrix becomes a test driven through the process seam. A helper polls the journal and the bank, kills the child as soon as that row's condition holds, then resumes the job and asserts the same three facts every time:

- the bank ledger holds exactly one charge for the key,
- `verify` exits 0,
- no step has more than one `step_succeeded`.

The post-effect window matters most, because it is the only one where an effect exists without a recorded outcome, so it is covered by both the deterministic test and the chaos run. The chaos run is local and asserts zero duplicate and zero lost effects across 50 randomized kills before printing its table. A kill during suspension must be treated as an expected outcome rather than a failure: the job is `suspended` afterward, not `failed`, and the test must not resume it without a signal.

The tests are written first, per the `tdd` skill: each crash point starts as a failing test, then the runtime is fixed until it passes.

### CI

Unit and journal tests on every push, plus one real kill and resume integration test on `ubuntu-latest`. The chaos run stays local because it takes minutes, and its output is committed as evidence instead of run in CI.

## Guarantees and Limitations

Guaranteed under the assumptions named below:

- The journal for a job never contains two different keys for the same step, and `verify` fails if it does.
- A step with a `step_succeeded` is never executed again, in any process, after any number of crashes.
- A job is never executed by two workers holding live leases at the same time.
- Every external effect is applied at most once per step across any number of crashes and retries, given a receiver that honors idempotency keys.
- After any process death, the cached status, cursor, and reason equal the fold of the journal.
- A denied approval never executes the steps after the gate.
- An Attempt is counted when its `step_started` is journaled: a crash after that point consumes one, and a crash before it consumes none.

Not guaranteed, and stated plainly in the README:

- **Exactly once.** The guarantee is effectively-once: execution is at least once, and the receiver dedupes. A receiver that ignores keys, or loses its key store, can still produce a duplicate.
- **Progress.** A job can wait forever for a signal. There is no timeout, and a lost webhook means a job that never finishes.
- **Delivery of the signal.** No at-least-once guarantee for the webhook itself. The token is single use, so the sender must retry on its own.
- **Distribution.** One SQLite file means one host. The lease is correct there, and not for a replicated store.
- **Ordering across jobs.** There is none, by design.

## Out of Scope

- A real LLM as a requirement. An optional OpenAI-compatible adapter exists behind an environment variable; the scripted planner is the default and every test runs offline.
- Dashboards, web UI, hosted service, Docker images.
- Postgres or any second storage backend.
- HMAC signing, signal expiry, RBAC, multi-tenant auth.
- Editing a proposal during approval.
- Re-planning after a failure, or retrying with a fresh model decision.
- Tool registry, memory, streaming, guardrails, multi-agent orchestration.
- Schema migrations with live data.
- Publishing to npm.
- Coordination across machines. The lease is correct for one SQLite file, not for a distributed store.
- Timeout for jobs that are never signalled. This is a known gap and is documented.

## Further Notes

- One-word name, descriptive description, GitHub topics do the search work. The README is a landing page for engineers, not documentation.
- The shareable asset is a short terminal recording of the crash demo, followed by the chaos table. Both are produced by scripts, so the recording is reproducible.
- Time budget: two weekends of evenings. If it slips, cut in this order: real LLM adapter, second ADR, chaos badge, approval note field. The crash demo, the chaos run, and the leases are not cuttable.
- A short "what a production version needs" section names Temporal and Inngest and says plainly what this is not. Senior reviewers trust a repo that states its own limits.
- Known honest gaps to state in the README: effectively-once depends on the receiver, a suspended job can wait forever, one SQLite file is one machine.
