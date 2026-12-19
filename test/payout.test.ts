import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bankCharge,
  bankLedger,
  cli,
  eventTypes,
  field,
  postSignal,
  startBank,
  startServer,
} from "./helpers";

/**
 * Seam: the process boundary. A job is driven by the CLI, approved over real HTTP, and the
 * result is checked against three independent surfaces: the journal, the bank's ledger, and
 * the proof line the run ends with.
 */

const INVOICE = { invoiceId: "INV-9", vendor: "Initech", amountCents: 9_900 };
const invoiceEnv = {
  NINELIVES_INVOICE: INVOICE.invoiceId,
  NINELIVES_VENDOR: INVOICE.vendor,
  NINELIVES_AMOUNT: String(INVOICE.amountCents),
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ninelives-payout-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Run to the gate, approve it, and run again until the job finishes. */
async function runToDone(jobId: string): Promise<string> {
  const first = cli(dir, "run.ts", [jobId], invoiceEnv);
  expect(first.status).toBe(0);
  const token = field(first.stdout, "token") as string;

  const signals = await startServer(dir);
  try {
    const response = await postSignal(signals, token, { decision: "approve" });
    expect(response.status).toBe(200);
  } finally {
    await signals.stop();
  }

  const resume = cli(dir, "run.ts", [jobId], invoiceEnv);
  expect(resume.status).toBe(0);
  return resume.stdout;
}

describe("a payout the bank fails once", () => {
  it("retries with the same key, charges once, and ends with the proof line", async () => {
    const bank = await startBank(dir, { MOCK_BANK_FAIL_ONCE: "1" });
    try {
      const stdout = await runToDone("job-payout");

      expect(field(stdout, "status")).toBe("done");
      // The run ends with the line, so this is the last thing an operator sees.
      expect(stdout.trimEnd().split("\n").at(-1)).toBe("EFFECTS bank=1 expected=1");

      const types = eventTypes(dir, "job-payout");
      expect(types.filter((type) => type === "step_started")).toHaveLength(3);
      expect(types.filter((type) => type === "step_failed")).toHaveLength(1);
      expect(types.filter((type) => type === "step_succeeded")).toHaveLength(2);
      expect(types.at(-1)).toBe("job_finished");

      const timeline = cli(dir, "timeline.ts", ["job-payout"]);
      expect(timeline.status).toBe(0);

      // Both attempts presented the key derived from the step's position, not a fresh one.
      const keys = [...timeline.stdout.matchAll(/issue_payout attempt=\d+ key=(\w+)/g)].map(
        (match) => match[1],
      );
      expect(keys).toHaveLength(2);
      expect(keys[0]).toBe(keys[1]);

      // One ledger row, and the receipt the journal recorded is the one the bank issued.
      const ledger = await bankLedger(bank.url, "job-payout");
      expect(ledger.charges).toHaveLength(1);
      expect(timeline.stdout).toContain(`receipt=${ledger.charges[0]?.receiptId}`);

      // No local file stands in for the charge.
      expect(existsSync(join(dir, "effects.log"))).toBe(false);
    } finally {
      await bank.stop();
    }
  });

  it("counts an extra charge the journal never recorded", async () => {
    const bank = await startBank(dir);
    try {
      await runToDone("job-witness");

      const extra = await bankCharge(bank.url, {
        key: "extra-key-not-in-the-journal",
        jobId: "job-witness",
        step: "issue_payout",
        ...INVOICE,
      });
      expect(extra.status).toBe(201);

      const rerun = cli(dir, "run.ts", ["job-witness"], invoiceEnv);
      expect(rerun.status).toBe(0);
      expect(rerun.stdout.trimEnd().split("\n").at(-1)).toBe("EFFECTS bank=2 expected=1");
    } finally {
      await bank.stop();
    }
  });

  it("keeps the charge when the runtime's database goes away", async () => {
    const bank = await startBank(dir, { MOCK_BANK_FAIL_ONCE: "1" });
    try {
      await runToDone("job-durable");
      expect((await bankLedger(bank.url, "job-durable")).charges).toHaveLength(1);

      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(join(dir, `ninelives.db${suffix}`), { force: true });
      }

      // The effect outlived the process and the database that recorded its outcome.
      expect((await bankLedger(bank.url, "job-durable")).charges).toHaveLength(1);
    } finally {
      await bank.stop();
    }
  });
});

describe("a run with the bank down", () => {
  it("reports the failure through the journal instead of claiming an effect", async () => {
    // No bank is started, so the URL a test gets points at a closed port.
    const first = cli(dir, "run.ts", ["job-nobank"], invoiceEnv);
    expect(first.status).toBe(0);
    const token = field(first.stdout, "token") as string;

    const signals = await startServer(dir);
    try {
      expect((await postSignal(signals, token, { decision: "approve" })).status).toBe(200);
    } finally {
      await signals.stop();
    }

    const resume = cli(dir, "run.ts", ["job-nobank"], invoiceEnv);
    expect(resume.status).toBe(0);
    expect(field(resume.stdout, "status")).toBe("failed");

    const types = eventTypes(dir, "job-nobank");
    expect(types.filter((type) => type === "step_failed")).toHaveLength(3);
    expect(types.filter((type) => type === "step_succeeded")).toHaveLength(1);
    expect(types.filter((type) => type === "job_failed")).toHaveLength(1);
    expect(types).not.toContain("job_finished");
  });
});
