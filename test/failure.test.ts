import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bankLedger, cli, eventTypes, field, postSignal, startBank, startServer } from "./helpers";

/**
 * Seam: the process boundary. A job is driven by the CLI, approved over real HTTP, and the
 * parking and reopening behavior is checked on the exit code, the timeline, and the cache
 * as `jobs` prints it.
 */

const INVOICE_ENV = {
  NINELIVES_INVOICE: "INV-4",
  NINELIVES_VENDOR: "Initech",
  NINELIVES_AMOUNT: "9900",
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ninelives-failure-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function approveGate(token: string): Promise<void> {
  const signals = await startServer(dir);
  try {
    expect((await postSignal(signals, token, { decision: "approve" })).status).toBe(200);
  } finally {
    await signals.stop();
  }
}

function runToGate(jobId: string): string {
  const run = cli(dir, "run.ts", [jobId], INVOICE_ENV);
  expect(run.status).toBe(0);
  return field(run.stdout, "token") as string;
}

describe("the failure budget", () => {
  it("parks a step that fails three times with reason retries_exhausted and the failing step", async () => {
    const first = cli(dir, "run.ts", ["job-retries"], INVOICE_ENV);
    expect(first.status).toBe(0);
    await approveGate(field(first.stdout, "token") as string);

    // No bank is running, so the payout step fails transiently on every attempt.
    const resume = cli(dir, "run.ts", ["job-retries"], INVOICE_ENV);

    expect(resume.status).toBe(0);
    expect(field(resume.stdout, "status")).toBe("failed");

    const types = eventTypes(dir, "job-retries");
    expect(types.filter((type) => type === "step_started")).toHaveLength(4);
    expect(types.filter((type) => type === "step_failed")).toHaveLength(3);
    expect(types.filter((type) => type === "job_failed")).toHaveLength(1);

    const timeline = cli(dir, "timeline.ts", ["job-retries"]);
    expect(timeline.status).toBe(0);
    expect(timeline.stdout).toMatch(/job_failed\s+\[2\] issue_payout reason=retries_exhausted/);
  });

  it("parks a terminal error immediately after a single attempt", () => {
    const run = cli(dir, "run.ts", ["job-terminal"], { ...INVOICE_ENV, NINELIVES_AMOUNT: "0" });

    expect(run.status).toBe(0);
    expect(field(run.stdout, "status")).toBe("failed");

    expect(eventTypes(dir, "job-terminal")).toEqual([
      "job_created",
      "job_claimed",
      "step_started",
      "step_failed",
      "job_failed",
    ]);

    const timeline = cli(dir, "timeline.ts", ["job-terminal"]);
    expect(timeline.stdout).toMatch(/job_failed\s+\[0\] validate_invoice reason=terminal/);
  });
});

describe("the dead letter list", () => {
  it("lists parked jobs with --status failed and omits finished ones", async () => {
    const bank = await startBank(dir);
    try {
      const token = runToGate("job-done");
      await approveGate(token);
      expect(field(cli(dir, "run.ts", ["job-done"], INVOICE_ENV).stdout, "status")).toBe("done");
    } finally {
      await bank.stop();
    }

    const token = runToGate("job-parked");
    await approveGate(token);
    expect(cli(dir, "run.ts", ["job-parked"], INVOICE_ENV).status).toBe(0);

    const failed = cli(dir, "jobs.ts", ["--status", "failed"]);
    expect(failed.status).toBe(0);
    expect(failed.stdout).toContain("job-parked");
    expect(failed.stdout).toContain("reason=retries_exhausted");
    expect(failed.stdout).not.toContain("job-done");

    const all = cli(dir, "jobs.ts", []);
    expect(all.status).toBe(0);
    expect(all.stdout).toContain("job-parked");
    expect(all.stdout).toContain("job-done");
  });
});

describe("verification", () => {
  it("exits 0 for a parked job", () => {
    const run = cli(dir, "run.ts", ["job-verify"], { ...INVOICE_ENV, NINELIVES_AMOUNT: "0" });
    expect(run.status).toBe(0);

    const verify = cli(dir, "verify.ts", ["job-verify"]);
    expect(verify.status).toBe(0);
  });
});

describe("reopening a parked job", () => {
  it("retry reopens it, a later run finishes, and the ledger keeps one charge", async () => {
    const first = cli(dir, "run.ts", ["job-reopen"], INVOICE_ENV);
    expect(first.status).toBe(0);
    await approveGate(field(first.stdout, "token") as string);

    // No bank: three transient failures park the payout step.
    expect(cli(dir, "run.ts", ["job-reopen"], INVOICE_ENV).status).toBe(0);
    expect(cli(dir, "verify.ts", ["job-reopen"]).status).toBe(0);

    const retry = cli(dir, "retry.ts", ["job-reopen"]);
    expect(retry.status).toBe(0);
    expect(cli(dir, "verify.ts", ["job-reopen"]).status).toBe(0);

    const pending = cli(dir, "jobs.ts", ["--status", "pending"]);
    expect(pending.status).toBe(0);
    expect(pending.stdout).toContain("job-reopen");

    const timeline = cli(dir, "timeline.ts", ["job-reopen"]);
    expect(timeline.stdout).toMatch(/job_retried\s+\[2\] issue_payout/);

    const bank = await startBank(dir);
    try {
      const done = cli(dir, "run.ts", ["job-reopen"], INVOICE_ENV);
      expect(done.status).toBe(0);
      expect(field(done.stdout, "status")).toBe("done");
      expect(done.stdout.trimEnd().split("\n").at(-1)).toBe("EFFECTS bank=1 expected=1");
      expect((await bankLedger(bank.url, "job-reopen")).charges).toHaveLength(1);
    } finally {
      await bank.stop();
    }

    expect(cli(dir, "verify.ts", ["job-reopen"]).status).toBe(0);
  });
});
