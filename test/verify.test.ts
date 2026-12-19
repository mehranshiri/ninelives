import { describe, expect, it } from "vitest";
import { openDb } from "../src/runtime/db";
import type { Plan } from "../src/runtime/events";
import { Journal } from "../src/runtime/journal";
import { verifyJob } from "../src/runtime/verify";

/**
 * Seam: the verification module against a real SQLite journal and cache. A healthy job
 * verifies clean; a cache that disagrees with the fold, or two keys for one step, is
 * reported instead of hidden.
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

describe("verifyJob", () => {
  it("reports no divergence for a healthy journal and cache", () => {
    const journal = freshJournal();
    runningJob(journal);

    expect(verifyJob(journal, "job")).toEqual([]);
  });

  it("reports a cache that disagrees with the fold", () => {
    const db = openDb(":memory:");
    const journal = new Journal(db);
    runningJob(journal);

    db.prepare("UPDATE jobs SET cursor = 99 WHERE id = 'job'").run();

    expect(verifyJob(journal, "job").join("\n")).toContain("cursor");
  });

  it("reports two different idempotency keys for the same step", () => {
    const journal = freshJournal();
    runningJob(journal);
    journal.append("job", {
      type: "step_started",
      stepIndex: 0,
      step: "validate_invoice",
      key: "key-a",
      attempt: 1,
      request: null,
    });
    journal.append("job", {
      type: "step_started",
      stepIndex: 0,
      step: "validate_invoice",
      key: "key-b",
      attempt: 2,
      request: null,
    });

    expect(verifyJob(journal, "job").join("\n")).toContain("key");
  });
});
