import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bankLedger, cli, eventTypes, field, postSignal, startBank, startServer } from "./helpers";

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

    // The payout step now charges a bank, so one has to be running to finish the job.
    const bank = await startBank(dir);
    let resume: ReturnType<typeof cli>;
    try {
      resume = cli(dir, "run.ts", ["job-approve"], invoiceEnv);
      expect((await bankLedger(bank.url, "job-approve")).charges).toHaveLength(1);
    } finally {
      await bank.stop();
    }

    expect(resume.status).toBe(0);
    expect(field(resume.stdout, "status")).toBe("done");

    // A finished job is not being worked on, so it must not advertise a lease holder.
    expect(cli(dir, "jobs.ts", []).stdout).toMatch(/done\s+job-approve\s+cursor=3\s+lease=-/);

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
    const bank = await startBank(dir);
    let resume: ReturnType<typeof cli>;
    try {
      resume = cli(dir, "run.ts", ["job-deny"], invoiceEnv);
      // Nothing was charged, because the step that would have charged never ran.
      expect((await bankLedger(bank.url, "job-deny")).charges).toHaveLength(0);
    } finally {
      await bank.stop();
    }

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
  });
});

describe("while the job is suspended", () => {
  it("holds no lease and the worker process is gone", () => {
    const run = cli(dir, "run.ts", ["job-idle"], invoiceEnv);
    expect(run.status).toBe(0);
    expect(field(run.stdout, "status")).toBe("suspended");

    const jobs = cli(dir, "jobs.ts", []);
    expect(jobs.stdout).toMatch(/suspended\s+job-idle\s+cursor=1\s+lease=-/);

    // The worker recorded on the claim is a real pid. Signal 0 asks the kernel whether it exists.
    const timeline = cli(dir, "timeline.ts", ["job-idle"]);
    const claimed = /worker=w_(\d+)/.exec(timeline.stdout);
    expect(claimed).not.toBeNull();
    const workerPid = Number(claimed?.[1]);
    expect(() => process.kill(workerPid, 0)).toThrow();
  });
});

describe("a duplicate delivery", () => {
  it("returns 200 applied:false and appends nothing", async () => {
    const run = cli(dir, "run.ts", ["job-dupe"], invoiceEnv);
    const token = field(run.stdout, "token") as string;

    const server = await startServer(dir);
    try {
      expect((await postSignal(server, token, { decision: "approve" })).status).toBe(200);
      const afterFirst = eventTypes(dir, "job-dupe");

      const second = await postSignal(server, token, { decision: "approve" });

      expect(second.status).toBe(200);
      expect(second.body).toEqual({ applied: false, jobId: "job-dupe" });
      expect(eventTypes(dir, "job-dupe")).toEqual(afterFirst);
    } finally {
      await server.stop();
    }

    expect(eventTypes(dir, "job-dupe").filter((type) => type === "signalled")).toHaveLength(1);
  });

  it("cannot be overturned: a later deny on a spent token changes nothing", async () => {
    const run = cli(dir, "run.ts", ["job-spent"], invoiceEnv);
    const token = field(run.stdout, "token") as string;

    const server = await startServer(dir);
    try {
      await postSignal(server, token, { decision: "approve" });
      const late = await postSignal(server, token, { decision: "deny" });

      expect(late.status).toBe(200);
      expect(late.body).toEqual({ applied: false, jobId: "job-spent" });
    } finally {
      await server.stop();
    }

    const jobs = cli(dir, "jobs.ts", []);
    expect(jobs.stdout).toMatch(/pending\s+job-spent\s+cursor=2/);
  });
});
