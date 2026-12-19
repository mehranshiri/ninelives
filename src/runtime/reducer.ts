import type { Event, Plan, Status } from "./events";

/**
 * The projection of a journal. Everything here is a pure function of the events,
 * which is what lets `verify` refold the log and compare.
 */
export type JobState = {
  jobId: string;
  status: Status;
  /** Why a job parked, or null. Part of the fold so `verify` can compare it with the cache. */
  reason: string | null;
  plan: Plan | null;
  input: unknown;
  cursor: number;
  outputs: Record<string, unknown>;
  receipts: Record<string, string>;
  /** Attempts started per Step, keyed by `String(stepIndex)`. Counted at `step_started`. */
  attempts: Record<string, number>;
  lastSeq: number;
};

export function initialState(jobId: string): JobState {
  return {
    jobId,
    status: "pending",
    reason: null,
    plan: null,
    input: null,
    cursor: 0,
    outputs: {},
    receipts: {},
    attempts: {},
    lastSeq: 0,
  };
}

/** Three Attempts per Step. Counted when `step_started` is journaled, so a crash consumes one. */
export const MAX_ATTEMPTS = 3;

/** True while the Step still has an Attempt left in its retry budget. */
export function canRetry(state: JobState, stepIndex: number): boolean {
  return (state.attempts[String(stepIndex)] ?? 0) < MAX_ATTEMPTS;
}

/** Pure: no clock, no randomness, no I/O. Same journal in, same state out. */
export function reduce(state: JobState, event: Event): JobState {
  const next: JobState = { ...state, lastSeq: event.seq };

  switch (event.type) {
    case "job_created":
      return { ...next, status: "pending", plan: event.plan, input: event.input, cursor: 0 };

    case "job_claimed":
      return { ...next, status: "running" };

    case "step_started": {
      // In flight. The Attempt is spent the moment the Step starts, so a crash cannot erase it.
      const slot = String(event.stepIndex);
      return {
        ...next,
        attempts: { ...next.attempts, [slot]: (next.attempts[slot] ?? 0) + 1 },
      };
    }

    case "step_succeeded": {
      const slot = String(event.stepIndex);
      return {
        ...next,
        status: "running",
        cursor: event.stepIndex + 1,
        outputs: { ...next.outputs, [slot]: event.output },
        receipts:
          event.receiptId === null
            ? next.receipts
            : { ...next.receipts, [slot]: event.receiptId },
      };
    }

    case "step_failed":
      // A failed attempt is not a transition: the step is still in flight, and the cursor
      // must not move, otherwise the retry would run a step past the one that failed. The
      // Attempt was already counted when `step_started` was journaled.
      return next;

    case "suspended":
      // The gate sits at the cursor. Nothing advances until a signal arrives.
      return { ...next, status: "suspended" };

    case "signalled":
      // Approval hands the job back to the pool as pending, so any worker can resume it.
      // A denial is final: the gate and everything after it never run.
      return event.decision === "approve"
        ? { ...next, status: "pending", cursor: event.stepIndex + 1 }
        : { ...next, status: "failed", reason: "denied" };

    case "job_failed":
      // The step has spent its budget or hit a terminal error. The cursor stays on the
      // failing step so a retry resumes there with the same key.
      return { ...next, status: "failed", reason: event.reason };

    case "job_retried": {
      // Reopening resets only the failed step's budget; attempts on other steps stay spent.
      const slot = String(event.stepIndex);
      return {
        ...next,
        status: "pending",
        reason: null,
        attempts: { ...next.attempts, [slot]: 0 },
      };
    }

    case "job_finished":
      return {
        ...next,
        status: "done",
        cursor: next.plan ? next.plan.steps.length : next.cursor,
      };

    default: {
      const exhaustive: never = event;
      throw new Error(`unhandled event: ${JSON.stringify(exhaustive)}`);
    }
  }
}
