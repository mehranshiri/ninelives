import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bankCharge, bankKey, bankLedger, startBank } from "./helpers";

/**
 * Seam: the process boundary. The bank is spawned as a process and driven over HTTP, so
 * every assertion below is about what the witness holds, not about what the runtime believes.
 */

const KEY = "6f1a4f2c3d5e6a7b8c9d0e1f2a3b4c5d";
const INVOICE = { invoiceId: "INV-501", vendor: "Initech", amountCents: 9_900 };
const charge = { key: KEY, jobId: "job-bank", step: "issue_payout", ...INVOICE };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ninelives-bank-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("charging a key", () => {
  it("returns the original receipt with replayed true and leaves one ledger row", async () => {
    const bank = await startBank(dir);
    try {
      const first = await bankCharge(bank.url, charge);
      expect(first.status).toBe(201);
      expect(first.body.replayed).toBe(false);

      const second = await bankCharge(bank.url, charge);
      expect(second.status).toBe(200);
      expect(second.body.replayed).toBe(true);
      expect(second.body.receiptId).toBe(first.body.receiptId);
      expect(second.body.amountCents).toBe(INVOICE.amountCents);

      const ledger = await bankLedger(bank.url, charge.jobId);
      expect(ledger.charges).toHaveLength(1);
    } finally {
      await bank.stop();
    }
  });

  it("records every Bank attempt, so a replay is evidence rather than an inference", async () => {
    const bank = await startBank(dir);
    try {
      await bankCharge(bank.url, charge);
      await bankCharge(bank.url, charge);
      await bankCharge(bank.url, charge);

      const detail = await bankKey(bank.url, KEY);

      expect(detail.status).toBe(200);
      expect(detail.body.bankAttempts).toEqual([
        expect.objectContaining({ key: KEY, outcome: "charged" }),
        expect.objectContaining({ key: KEY, outcome: "replayed" }),
        expect.objectContaining({ key: KEY, outcome: "replayed" }),
      ]);
      expect((await bankLedger(bank.url, charge.jobId)).charges).toHaveLength(1);
    } finally {
      await bank.stop();
    }
  });

  it("refuses the same key for a different amount instead of silently replaying it", async () => {
    const bank = await startBank(dir);
    try {
      await bankCharge(bank.url, charge);

      const mismatched = await bankCharge(bank.url, { ...charge, amountCents: 1 });

      expect(mismatched.status).toBe(409);
      const ledger = await bankLedger(bank.url, charge.jobId);
      expect(ledger.charges).toHaveLength(1);
      expect(ledger.charges[0]?.amountCents).toBe(INVOICE.amountCents);
    } finally {
      await bank.stop();
    }
  });

  it("refuses the same key with the same amount but a different vendor", async () => {
    const bank = await startBank(dir);
    try {
      await bankCharge(bank.url, charge);

      const mismatched = await bankCharge(bank.url, { ...charge, vendor: "Globex" });

      expect(mismatched.status).toBe(409);
      expect(mismatched.body.fields).toContain("vendor");
      const ledger = await bankLedger(bank.url, charge.jobId);
      expect(ledger.charges).toHaveLength(1);
      expect(ledger.charges[0]?.vendor).toBe(INVOICE.vendor);
    } finally {
      await bank.stop();
    }
  });

  it("rejects a charge with no key", async () => {
    const bank = await startBank(dir);
    try {
      const response = await bankCharge(bank.url, { jobId: "job-bank", step: "issue_payout" });
      expect(response.status).toBe(400);
    } finally {
      await bank.stop();
    }
  });
});

describe("MOCK_BANK_FAIL_ONCE", () => {
  it("fails the first call for a key with a 503, commits nothing, then charges the retry", async () => {
    const bank = await startBank(dir, { MOCK_BANK_FAIL_ONCE: "1" });
    try {
      const failed = await bankCharge(bank.url, charge);
      expect(failed.status).toBe(503);
      expect((await bankLedger(bank.url, charge.jobId)).charges).toHaveLength(0);

      const retried = await bankCharge(bank.url, charge);
      expect(retried.status).toBe(201);
      expect(retried.body.replayed).toBe(false);

      const ledger = await bankLedger(bank.url, charge.jobId);
      expect(ledger.charges).toHaveLength(1);

      const detail = await bankKey(bank.url, KEY);
      expect(detail.body.bankAttempts).toEqual([
        expect.objectContaining({ outcome: "failed" }),
        expect.objectContaining({ outcome: "charged" }),
      ]);
    } finally {
      await bank.stop();
    }
  });

  it("fails each key once, not the bank once", async () => {
    const bank = await startBank(dir, { MOCK_BANK_FAIL_ONCE: "1" });
    try {
      expect((await bankCharge(bank.url, charge)).status).toBe(503);
      expect((await bankCharge(bank.url, charge)).status).toBe(201);

      const other = { ...charge, key: "0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e", jobId: "job-other" };
      expect((await bankCharge(bank.url, other)).status).toBe(503);
      expect((await bankCharge(bank.url, other)).status).toBe(201);
    } finally {
      await bank.stop();
    }
  });
});

describe("its own database", () => {
  it("writes to its own file, never the runtime's", async () => {
    const bank = await startBank(dir);
    try {
      await bankCharge(bank.url, charge);

      expect(existsSync(join(dir, "bank.db"))).toBe(true);
      expect(existsSync(join(dir, "ninelives.db"))).toBe(false);
    } finally {
      await bank.stop();
    }
  });
});
