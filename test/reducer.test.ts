import { describe, expect, it } from "vitest";
import type { Event, EventBody, Plan } from "../src/runtime/events";
import { canRetry, initialState, reduce } from "../src/runtime/reducer";

/**
 * Seam: the pure reducer. No mocks, no I/O, no clock, no randomness. The expected statuses
 * come from the transition table in docs/spec.md, not from running the implementation.
 */

const PLAN: Plan = {
  name: "vendor-payout",
  steps: [
    { name: "validate_invoice", kind: "task" },
    { name: "human_approval", kind: "approval" },
    { name: "issue_payout", kind: "task" },
  ],
};

function event(seq: number, body: EventBody): Event {
  return { ...body, jobId: "job", seq, at: "2026-01-01T00:00:00.000Z" } as Event;
}

function foldState(...bodies: EventBody[]) {
  return bodies
    .map((body, index) => event(index + 1, body))
    .reduce(reduce, initialState("job"));
}

function fold(...bodies: EventBody[]) {
  const state = foldState(...bodies);
  return { status: state.status, cursor: state.cursor, reason: state.reason };
}

const CREATED: EventBody = { type: "job_created", plan: PLAN, input: null };
const CLAIMED: EventBody = { type: "job_claimed", worker: "w_1", leaseUntil: "2026-01-01T00:00:10.000Z" };
const CLAIMED_AGAIN: EventBody = {
  type: "job_claimed",
  worker: "w_2",
  leaseUntil: "2026-01-01T00:00:20.000Z",
};
const VALIDATED: EventBody = {
  type: "step_succeeded",
  stepIndex: 0,
  attempt: 1,
  output: { invoiceId: "INV-77", vendor: "Globex", amountCents: 4200 },
  receiptId: null,
};
const SUSPENDED: EventBody = {
  type: "suspended",
  stepIndex: 1,
  step: "human_approval",
  token: "token-token-token-token-token-token-token-abc",
  proposal: { invoiceId: "INV-77", vendor: "Globex", amountCents: 4200 },
};
const JOB_FAILED: EventBody = {
  type: "job_failed",
  stepIndex: 2,
  step: "issue_payout",
  reason: "retries_exhausted",
  error: "bank unreachable",
};

function signalled(decision: "approve" | "deny"): EventBody {
  return {
    type: "signalled",
    stepIndex: 1,
    step: "human_approval",
    token: "token-token-token-token-token-token-token-abc",
    decision,
    note: null,
  };
}

describe("the state machine", () => {
  const cases: Array<{ name: string; events: EventBody[]; expected: ReturnType<typeof fold> }> = [
    {
      name: "job_created leaves the job pending at the first step",
      events: [CREATED],
      expected: { status: "pending", cursor: 0, reason: null },
    },
    {
      name: "job_claimed starts the job",
      events: [CREATED, CLAIMED],
      expected: { status: "running", cursor: 0, reason: null },
    },
    {
      name: "step_succeeded advances the cursor past the step",
      events: [CREATED, CLAIMED, VALIDATED],
      expected: { status: "running", cursor: 1, reason: null },
    },
    {
      name: "suspended holds the cursor at the gate",
      events: [CREATED, CLAIMED, VALIDATED, SUSPENDED],
      expected: { status: "suspended", cursor: 1, reason: null },
    },
    {
      name: "approving returns the job to pending, past the gate",
      events: [CREATED, CLAIMED, VALIDATED, SUSPENDED, signalled("approve")],
      expected: { status: "pending", cursor: 2, reason: null },
    },
    {
      name: "denying parks the job at the gate with reason denied",
      events: [CREATED, CLAIMED, VALIDATED, SUSPENDED, signalled("deny")],
      expected: { status: "failed", cursor: 1, reason: "denied" },
    },
    {
      name: "job_failed parks the job with its reason and holds the cursor",
      events: [CREATED, CLAIMED, JOB_FAILED],
      expected: { status: "failed", cursor: 0, reason: "retries_exhausted" },
    },
    {
      name: "job_finished closes the job at the end of the plan",
      events: [CREATED, CLAIMED, VALIDATED, SUSPENDED, signalled("approve"), { type: "job_finished", output: null }],
      expected: { status: "done", cursor: 3, reason: null },
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(fold(...testCase.events)).toEqual(testCase.expected);
    });
  }
});

describe("the retry budget", () => {
  const started = (attempt: number): EventBody => ({
    type: "step_started",
    stepIndex: 0,
    step: "validate_invoice",
    key: "key-0",
    attempt,
    request: null,
  });
  const failed = (attempt: number): EventBody => ({
    type: "step_failed",
    stepIndex: 0,
    step: "validate_invoice",
    attempt,
    error: "boom",
    retryable: true,
  });

  it("spends an Attempt when step_started is journaled", () => {
    const state = foldState(CREATED, CLAIMED, started(1));

    expect(state.attempts).toEqual({ "0": 1 });
    expect(canRetry(state, 0)).toBe(true);
  });

  it("leaves the count alone on step_failed and step_succeeded", () => {
    const failedState = foldState(CREATED, CLAIMED, started(1), failed(1));
    expect(failedState.attempts).toEqual({ "0": 1 });

    const succeededState = foldState(CREATED, CLAIMED, started(1), VALIDATED);
    expect(succeededState.attempts).toEqual({ "0": 1 });
  });

  it("allows three Attempts and refuses a fourth", () => {
    const fresh = foldState(CREATED, CLAIMED);
    expect(canRetry(fresh, 0)).toBe(true);

    const one = foldState(CREATED, CLAIMED, started(1));
    expect(canRetry(one, 0)).toBe(true);

    const two = foldState(CREATED, CLAIMED, started(1), started(2));
    expect(canRetry(two, 0)).toBe(true);

    const three = foldState(CREATED, CLAIMED, started(1), started(2), started(3));
    expect(three.attempts).toEqual({ "0": 3 });
    expect(canRetry(three, 0)).toBe(false);
  });

  it("counts a crashed execution, with no outcome before the next claim", () => {
    const state = foldState(CREATED, CLAIMED, started(1), CLAIMED_AGAIN, started(2));

    expect(state.attempts).toEqual({ "0": 2 });
    expect(canRetry(state, 0)).toBe(true);
  });

  it("job_retried reopens the job and resets only the named step's budget", () => {
    const state = foldState(
      CREATED,
      CLAIMED,
      started(1),
      VALIDATED,
      {
        type: "step_started",
        stepIndex: 2,
        step: "issue_payout",
        key: "key-2",
        attempt: 1,
        request: null,
      },
      JOB_FAILED,
      { type: "job_retried", stepIndex: 2, step: "issue_payout" },
    );

    expect(state.status).toBe("pending");
    expect(state.reason).toBeNull();
    expect(state.cursor).toBe(1);
    expect(state.attempts["0"]).toBe(1);
    expect(state.attempts["2"] ?? 0).toBe(0);
    expect(canRetry(state, 2)).toBe(true);
  });
});
