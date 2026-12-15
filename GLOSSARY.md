# Ninelives

A crash-proof agent runtime. A **Job** outlives the process running it, and every **Effect** it causes is applied once even though the work may be executed more than once.

## Work

**Job**:
A unit of work described by a **Plan**, identified by an id that outlives any process.
_Avoid_: task, workflow run

**Plan**:
The ordered **Steps** of a **Job**, fixed when the job is created so that resuming never re-decides the shape of the run.
_Avoid_: workflow, pipeline

**Workflow**:
The code that implements a **Plan**'s steps and hands it to the runtime. A workflow is written once and reused by many **Jobs**.

**Step**:
One unit of progress in a **Plan**: either work or an **Approval gate**.

**Cursor**:
How far a **Job**'s **Journal** has advanced: the position of the next **Step** to run.
_Avoid_: counter, index, offset

**Run**:
One execution of a **Job** by a **Worker**. A job may be run many times and finish once.
_Avoid_: invocation, execution, session

**Attempt**:
One execution of a single **Step**. An Attempt is counted from the moment the Step starts, so one that dies with its process still consumes the **Retry budget**.
_Avoid_: try; a retry is the attempt that follows a failure, not an attempt itself

**Retry budget**:
The Attempts a single **Step** may consume before its **Job** parks. It is part of a **Fold** of the **Journal**, never stored on its own.
_Avoid_: retry count, attempts left

## Journal

**Journal**:
The append-only record of everything that happened to a **Job**, and the only source of truth about it.
_Avoid_: log, event log, audit trail, history

**Event**:
One immutable entry in a **Journal**.

**Fold**:
Recomputing a **Job**'s current state by reading its **Journal** from the start. State is derived this way, never trusted from a stored copy.

**Replay**:
Reading a **Journal** again and folding it. A replay must not consult a clock or the network.
_Avoid_: retry, re-run; and never confuse it with a **Replayed charge**

**Suspend**:
To end a **Run** with a **Job** waiting on an **Approval gate**: no process, no lease, no poll.

**Approval gate**:
A **Step** that cannot run until a **Signal** arrives.

**Signal**:
A decision delivered for a suspended **Job**, accepted once per **Token**.

**Token**:
The single-use credential authorising one **Signal** for one **Approval gate**. Never interchangeable with an **Idempotency key**.

**Proposal**:
The value a human is asked to approve, captured at suspension so the decision is about a number rather than an id.

**Decision**:
Approve or deny, recorded in the **Journal**. A denial is final: nothing after the gate runs.

## Workers and leases

**Claim**:
Taking responsibility for running a **Job** right now.

**Lease**:
A **Claim** with an expiry. An expired lease means the previous holder is presumed gone, not that the work is undone.

**Worker**:
A process that claims and runs **Jobs**.

## Effects

**Effect**:
A consequence outside the runtime that cannot be taken back: money moved, a message sent, a file written.

**Idempotency key**:
A name for one intended **Effect**, derived from where its **Step** sits in the **Job**, so a retry or a resumption presents the same name.
_Avoid_: request id, dedupe key, correlation id

**Charge**:
One movement of money that a bank accepts under one **Idempotency key**. A key yields at most one charge.
_Avoid_: payment, transaction, transfer

**Receipt**:
The bank's record of a **Charge**, returned to whoever charged it and journaled with the outcome.

**Ledger**:
The bank's own record of what it has charged. Evidence about a **Charge** exists only here.

**Replayed charge**:
A **Charge** request a bank absorbed because its **Idempotency key** was already charged; the original **Receipt** comes back unchanged.
_Avoid_: duplicate, second charge

**Bank attempt**:
One call that reached the bank under one **Idempotency key**, whether it charged, replayed, or failed. Distinct from an **Attempt**, which is about a step.

## Proof

**Witness**:
Something outside the runtime whose own records can confirm an **Effect**, such as the **Ledger**. A witness is never the runtime asking itself.
_Avoid_: monitor, auditor, telemetry

**Proof line**:
The last line of a finished **Run**: how many **Effects** the **Journal** claims beside how many the **Witness** holds.

**Effectively-once**:
The guarantee this system offers: execution is at-least-once, and an **Effect** lands exactly once only when its receiver honours the **Idempotency key**. Never "exactly once".
