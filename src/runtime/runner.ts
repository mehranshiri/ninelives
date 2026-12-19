import { canRetry, type JobState } from "./reducer";
import type { Journal } from "./journal";
import { idempotencyKey } from "./keys";
import type { FailReason, Plan } from "./events";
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

/** 50ms doubling, capped at 2s, with jitter so two workers do not retry in lockstep. */
function backoffMs(attempt: number): number {
  const base = Math.min(2_000, 50 * 2 ** (attempt - 1));
  return base + Math.floor(Math.random() * 25);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs one step until it succeeds, fails terminally, or spends its retry budget. The budget
 * is read from the fold on every Attempt, so a crash after `step_started` cannot erase it.
 * Every Attempt reuses the key it was handed, which makes the retry indistinguishable from
 * the first call at the receiver.
 */
async function attemptStep(
  journal: Journal,
  jobId: string,
  base: Omit<StepContext, "attempt">,
  run: StepFn,
): Promise<StepResult> {
  for (;;) {
    const state = journal.fold(jobId);
    if (!canRetry(state, base.stepIndex)) {
      throw new Error(`step ${base.step} spent its retry budget`);
    }
    const attempt = (state.attempts[String(base.stepIndex)] ?? 0) + 1;

    // Journaled before the call, so a crash leaves an intent carrying the key the retry reuses.
    journal.append(jobId, {
      type: "step_started",
      stepIndex: base.stepIndex,
      step: base.step,
      key: base.key,
      attempt,
      request: base.input,
    });

    try {
      const result = await run({ ...base, attempt });
      journal.append(jobId, {
        type: "step_succeeded",
        stepIndex: base.stepIndex,
        attempt,
        output: result.output,
        receiptId: result.receiptId,
      });
      return result;
    } catch (error) {
      const retryable = !(error instanceof TerminalError);
      journal.append(jobId, {
        type: "step_failed",
        stepIndex: base.stepIndex,
        step: base.step,
        attempt,
        error: errorMessage(error),
        retryable,
      });

      // The failed Attempt is journaled; the caller parks the job when it cannot continue.
      if (!retryable || !canRetry(journal.fold(jobId), base.stepIndex)) throw error;
      await sleep(backoffMs(attempt));
    }
  }
}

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

    // Derived from position, so a retry and a resume after a crash both land on this key.
    const key = idempotencyKey(jobId, state.cursor, spec.name);

    // A changed derivation would present a fresh key and charge twice. Drift is a bug, so
    // refuse before journaling another intent or running anything.
    for (const event of journal.read(jobId)) {
      if (event.type === "step_started" && event.stepIndex === state.cursor && event.key !== key) {
        throw new Error(
          `idempotency key drift on step ${spec.name} at [${state.cursor}]: journal has ${event.key}, recomputed ${key}`,
        );
      }
    }

    try {
      await attemptStep(
        journal,
        jobId,
        {
          jobId,
          stepIndex: state.cursor,
          step: spec.name,
          key,
          input: state.input,
          outputs: state.outputs,
        },
        run,
      );
    } catch (error) {
      // A step that cannot continue parks the job instead of crashing the worker. The
      // cursor stays on the failing step so a retry resumes there with the same key.
      const reason: FailReason = error instanceof TerminalError ? "terminal" : "retries_exhausted";
      journal.append(jobId, {
        type: "job_failed",
        stepIndex: state.cursor,
        step: spec.name,
        reason,
        error: errorMessage(error),
      });
      return journal.fold(jobId);
    }
  }
}
