export type Status = "pending" | "running" | "done";

export type StepSpec = { name: string; kind: "task" };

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
  | { type: "job_finished"; output: unknown };

export type EventType = EventBody["type"];

/** An event as stored: the domain body plus its position in one job's log. */
export type Event = EventBody & { jobId: string; seq: number; at: string };

/** Convenience member type for narrowing on step_started. */
export type StepStartedEvent = Extract<Event, { type: "step_started" }>;
