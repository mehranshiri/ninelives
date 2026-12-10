import { describe, expect, it } from "vitest";
import type { Event, EventBody, Plan } from "../src/runtime/events";
import { initialState, reduce } from "../src/runtime/reducer";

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

function fold(...bodies: EventBody[]) {
  const state = bodies
    .map((body, index) => event(index + 1, body))
    .reduce(reduce, initialState("job"));
  return { status: state.status, cursor: state.cursor, reason: state.reason };
}

const CREATED: EventBody = { type: "job_created", plan: PLAN, input: null };
const CLAIMED: EventBody = { type: "job_claimed", worker: "w_1", leaseUntil: "2026-01-01T00:00:10.000Z" };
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
