export type Status = "pending" | "running" | "suspended" | "failed" | "done";

export type StepSpec = { name: string; kind: "task" | "approval" };

/** The plan is materialized at job creation, so resume never re-decides the shape of the run. */
export type Plan = { name: string; steps: StepSpec[] };

/**
 * The domain events. Everything that cannot be derived (timestamps, keys, external receipts)
 * is captured here at append time so replay stays pure.
 */
export type EventBody =
  | { type: "job_created"; plan: Plan; input: unknown }
  | { type: "job_claimed"; worker: string; leaseUntil: string }
  | {
      type: "step_started";
      stepIndex: number;
      step: string;
      key: string;
      attempt: number;
      request: unknown;
    }
  | {
      type: "step_succeeded";
      stepIndex: number;
      attempt: number;
      output: unknown;
      receiptId: string | null;
    }
  // An attempt ended without an effect. The key is not repeated here because it is already
  // in the matching `step_started`; this event only says the attempt produced nothing.
  | {
      type: "step_failed";
      stepIndex: number;
      step: string;
      attempt: number;
      error: string;
      retryable: boolean;
    }
  // An approval gate is a suspension, not a wait: the run loop stops and the process exits.
  // Token and proposal are minted once, here, so the reducer stays a pure fold of the log.
  | {
      type: "suspended";
      stepIndex: number;
      step: string;
      token: string;
      proposal: unknown;
    }
  // The only way out of suspension. The decision is recorded in the log so the fold never
  // has to ask anyone anything, and the token here marks the gate as spent.
  | {
      type: "signalled";
      stepIndex: number;
      step: string;
      token: string;
      decision: "approve" | "deny";
      note: string | null;
    }
  // A step has no Attempts left or failed terminally. The failing step is recorded here so
  // the dead letter view and `retry` know which step's budget to reset.
  | {
      type: "job_failed";
      stepIndex: number;
      step: string;
      reason: FailReason;
      error: string;
    }
  // An operator reopened a parked job. Only the named step gets its budget back; the job
  // returns to pending so any worker can resume it from the same cursor.
  | {
      type: "job_retried";
      stepIndex: number;
      step: string;
    }
  | { type: "job_finished"; output: unknown };

export type FailReason = "terminal" | "retries_exhausted";

export type EventType = EventBody["type"];

/** An event as stored: the domain body plus its position in one job's log. */
export type Event = EventBody & { jobId: string; seq: number; at: string };

/** Convenience member type for narrowing on step_started. */
export type StepStartedEvent = Extract<Event, { type: "step_started" }>;
