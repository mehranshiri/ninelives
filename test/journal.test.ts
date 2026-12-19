import { describe, expect, it } from "vitest";
import { openDb } from "../src/runtime/db";
import type { Plan } from "../src/runtime/events";
import { ConflictError, Journal } from "../src/runtime/journal";

/**
 * Seam: the journal module's public contract. SQLite is real, not mocked; mocking the
 * witness would remove the point. What is asserted is sequence numbering and that an
 * illegal transition fails loudly instead of being quietly ignored.
 */

const PLAN: Plan = {
  name: "vendor-payout",
  steps: [
    { name: "validate_invoice", kind: "task" },
    { name: "human_approval", kind: "approval" },
    { name: "issue_payout", kind: "task" },
  ],
};

function freshJournal(): Journal {
  return new Journal(openDb(":memory:"));
}

function runningJob(journal: Journal): void {
  journal.append("job", { type: "job_created", plan: PLAN, input: null });
  journal.claim("job", "w_1", 10_000);
}

describe("sequence numbering", () => {
  it("numbers each event from one, in order, without gaps", () => {
    const journal = freshJournal();
    journal.append("job", { type: "job_created", plan: PLAN, input: null });
    journal.claim("job", "w_1", 10_000);

    expect(journal.read("job").map((event) => event.seq)).toEqual([1, 2]);
  });
});

describe("illegal transitions", () => {
  it("rejects a signal on a job that never reached a gate", () => {
    const journal = freshJournal();
    runningJob(journal);

    expect(() =>
      journal.append("job", {
        type: "signalled",
        stepIndex: 1,
        step: "human_approval",
        token: "t",
        decision: "approve",
        note: null,
      }),
    ).toThrow(ConflictError);
  });

  it("rejects a suspension before the job is running", () => {
    const journal = freshJournal();
    journal.append("job", { type: "job_created", plan: PLAN, input: null });

    expect(() =>
      journal.append("job", {
        type: "suspended",
        stepIndex: 1,
        step: "human_approval",
        token: "t",
        proposal: null,
      }),
    ).toThrow(ConflictError);
  });

  it("rejects any event once the job is done", () => {
    const journal = freshJournal();
    runningJob(journal);
    journal.append("job", { type: "job_finished", output: null });

    expect(() =>
      journal.append("job", {
        type: "suspended",
        stepIndex: 1,
        step: "human_approval",
        token: "t",
        proposal: null,
      }),
    ).toThrow(ConflictError);
  });
});

describe("parking and reopening", () => {
  const failure = {
    type: "job_failed",
    stepIndex: 0,
    step: "validate_invoice",
    reason: "terminal",
    error: "bad invoice",
  } as const;

  it("parks a running job as failed and reopens it only with job_retried", () => {
    const journal = freshJournal();
    runningJob(journal);

    journal.append("job", failure);
    expect(journal.fold("job")).toMatchObject({ status: "failed", reason: "terminal" });

    journal.append("job", { type: "job_retried", stepIndex: 0, step: "validate_invoice" });
    expect(journal.fold("job")).toMatchObject({ status: "pending", reason: null });
  });

  it("rejects job_retried while the job is still running", () => {
    const journal = freshJournal();
    runningJob(journal);

    expect(() =>
      journal.append("job", { type: "job_retried", stepIndex: 0, step: "validate_invoice" }),
    ).toThrow(ConflictError);
  });

  it("rejects job_failed once the job is done", () => {
    const journal = freshJournal();
    runningJob(journal);
    journal.append("job", { type: "job_finished", output: null });

    expect(() => journal.append("job", failure)).toThrow(ConflictError);
  });
});
