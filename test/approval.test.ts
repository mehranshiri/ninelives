import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cli, eventTypes, field, postSignal, startServer } from "./helpers";

/**
 * Seam: the process boundary. A run is driven by the CLI, a signal is delivered over real
 * HTTP to the endpoint process, and everything asserted below is something an operator or
 * a webhook sender can see: exit codes, stdout, HTTP status and body, timeline, jobs.
 */

const INVOICE = { invoiceId: "INV-77", vendor: "Globex", amountCents: 4200 };
const invoiceEnv = {
  NINELIVES_INVOICE: INVOICE.invoiceId,
  NINELIVES_VENDOR: INVOICE.vendor,
  NINELIVES_AMOUNT: String(INVOICE.amountCents),
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ninelives-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the suspension payload", () => {
  it("carries a single-use token and a proposal naming invoice, vendor, and amount", () => {
    const run = cli(dir, "run.ts", ["job-gate"], invoiceEnv);
    expect(run.status).toBe(0);

    const token = field(run.stdout, "token");
    // 32 random bytes in base64url are 43 characters of the URL-safe alphabet.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect(JSON.parse(field(run.stdout, "proposal") ?? "null")).toEqual(INVOICE);
  });
});

describe("approving over HTTP", () => {
  it("returns 200, sets the job back to pending, and a later run finishes it", async () => {
    const run = cli(dir, "run.ts", ["job-approve"], invoiceEnv);
    expect(run.status).toBe(0);
    const token = field(run.stdout, "token") as string;

    const server = await startServer(dir);
    try {
      const response = await postSignal(server, token, { decision: "approve" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ applied: true, jobId: "job-approve", status: "pending" });
    } finally {
      await server.stop();
    }

    const jobs = cli(dir, "jobs.ts", []);
    expect(jobs.stdout).toMatch(/pending\s+job-approve\s+cursor=2/);

    const resume = cli(dir, "run.ts", ["job-approve"], invoiceEnv);
    expect(resume.status).toBe(0);
    expect(field(resume.stdout, "status")).toBe("done");

    expect(eventTypes(dir, "job-approve")).toEqual([
      "job_created",
      "job_claimed",
      "step_started",
      "step_succeeded",
      "suspended",
      "signalled",
      "job_claimed",
      "step_started",
      "step_succeeded",
      "job_finished",
    ]);
  });
});

describe("denying over HTTP", () => {
  it("returns 200, fails the job with reason denied, and starts no later step", async () => {
    const run = cli(dir, "run.ts", ["job-deny"], invoiceEnv);
    expect(run.status).toBe(0);
    const token = field(run.stdout, "token") as string;

    const server = await startServer(dir);
    try {
      const response = await postSignal(server, token, {
        decision: "deny",
        note: "wrong vendor",
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ applied: true, jobId: "job-deny", status: "failed" });
    } finally {
      await server.stop();
    }

    const jobs = cli(dir, "jobs.ts", []);
    expect(jobs.stdout).toMatch(/failed\s+job-deny\s+cursor=1\s+reason=denied/);

    // The job is parked, so the same command does not start the payout either.
    const resume = cli(dir, "run.ts", ["job-deny"], invoiceEnv);
    expect(resume.status).toBe(0);
    expect(field(resume.stdout, "status")).toBe("failed");

    expect(eventTypes(dir, "job-deny")).toEqual([
      "job_created",
      "job_claimed",
      "step_started",
      "step_succeeded",
      "suspended",
      "signalled",
    ]);
    expect(existsSync(join(dir, "effects.log"))).toBe(false);
  });
});
