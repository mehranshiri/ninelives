import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cli, field } from "./helpers";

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
