import { describe, expect, it } from "vitest";
import { openDb } from "../src/runtime/db";
import type { Plan } from "../src/runtime/events";
import { Journal } from "../src/runtime/journal";
import { runJob, type Workflow } from "../src/runtime/runner";

/**
 * Seam: the runner's public contract. The journal is real SQLite, not mocked, and the
 * assertion is about what the runner does before it touches a step.
 */

const PLAN: Plan = {
  name: "vendor-payout",
  steps: [
    { name: "validate_invoice", kind: "task" },
    { name: "human_approval", kind: "approval" },
    { name: "issue_payout", kind: "task" },
  ],
};

describe("idempotency key drift", () => {
  it("refuses a step whose journaled key differs from the recomputed one, running nothing", async () => {
    const journal = new Journal(openDb(":memory:"));
    journal.append("drift", { type: "job_created", plan: PLAN, input: null });
    journal.claim("drift", "w_1", -1_000);
    journal.append("drift", {
      type: "step_started",
      stepIndex: 0,
      step: "validate_invoice",
      key: "a-different-key",
      attempt: 1,
      request: null,
    });

    let executions = 0;
    const workflow: Workflow = {
      plan: PLAN,
      steps: {
        validate_invoice: async () => {
          executions += 1;
          return { output: null, receiptId: null };
        },
      },
    };

    await expect(runJob({ journal, workflow, worker: "w_2" }, "drift")).rejects.toThrow(
      /idempotency key/,
    );

    expect(executions).toBe(0);
    expect(journal.read("drift").filter((event) => event.type === "step_started")).toHaveLength(1);
  });
});
