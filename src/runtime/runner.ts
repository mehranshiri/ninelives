import type { JobState } from "./reducer";
import type { Journal } from "./journal";
import { idempotencyKey } from "./keys";
import type { Plan } from "./events";
import { randomBytes } from "node:crypto";

/** Retryable failure. Anything that is not a TerminalError will be treated as transient. */
export class TerminalError extends Error {
  override name = "TerminalError";
}

export type StepContext = {
  jobId: string;
  stepIndex: number;
  step: string;
  /** Deterministic, stable across attempts and across process restarts. */
  key: string;
  attempt: number;
  input: unknown;
  outputs: Record<string, unknown>;
};

export type StepResult = { output: unknown; receiptId: string | null };

export type StepFn = (ctx: StepContext) => Promise<StepResult>;

export type Workflow = {
  plan: Plan;
  steps: Record<string, StepFn>;
};

export type RunOptions = {
  journal: Journal;
  workflow: Workflow;
  worker: string;
  leaseMs?: number;
};

/**
 * Drives one job until it finishes. Safe to call on a job another process was running:
 * the claim is atomic, and an expired lease means the previous owner is gone.
 */
export async function runJob(options: RunOptions, jobId: string): Promise<JobState> {
  const { journal, workflow, worker } = options;

  const before = journal.fold(jobId);
  if (before.status === "done") return before;

  if (!journal.claim(jobId, worker, options.leaseMs ?? 30_000)) {
    // Someone else holds a live lease. Not an error, just not our job right now.
    return journal.fold(jobId);
  }

  for (;;) {
    const state = journal.fold(jobId);
    if (state.status !== "running") return state;

    const plan = state.plan;
    if (!plan) throw new Error(`job ${jobId} has no plan`);

    const spec = plan.steps[state.cursor];
    if (!spec) {
      journal.append(jobId, { type: "job_finished", output: state.outputs });
      return journal.fold(jobId);
    }

    if (spec.kind === "approval") {
      // Suspension is an exit: journal the token and the proposal, then hand the job back.
      // The proposal is the previous step's output, so the human approves a number, not an id.
      journal.append(jobId, {
        type: "suspended",
        stepIndex: state.cursor,
        step: spec.name,
        token: randomBytes(32).toString("base64url"),
        proposal: state.outputs[String(state.cursor - 1)] ?? null,
      });
      return journal.fold(jobId);
    }

    const run = workflow.steps[spec.name];
    if (!run) throw new Error(`no implementation for step ${spec.name}`);

    const key = idempotencyKey(jobId, state.cursor, spec.name);
    const context: StepContext = {
      jobId,
      stepIndex: state.cursor,
      step: spec.name,
      key,
      attempt: 1,
      input: state.input,
      outputs: state.outputs,
    };

    journal.append(jobId, {
      type: "step_started",
      stepIndex: state.cursor,
      step: spec.name,
      key,
      attempt: 1,
      request: state.input,
    });

    const result = await run(context);

    journal.append(jobId, {
      type: "step_succeeded",
      stepIndex: state.cursor,
      attempt: 1,
      output: result.output,
      receiptId: result.receiptId,
    });
  }
}
