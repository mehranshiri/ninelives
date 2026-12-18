import { randomBytes } from "node:crypto";
import type { BankDb } from "./db";
import type {
  BankAttempt,
  BankAttemptOutcome,
  ChargeIdentity,
  ChargeRequest,
  KeyMismatch,
  LedgerEntry,
  Receipt,
} from "./protocol";

/**
 * The ledger. Idempotency is enforced by the primary key, not by a check-then-insert, so
 * two concurrent calls with the same key cannot both commit: the insert that loses is a
 * no-op and the caller gets the winner's receipt.
 */

export class KeyReuseError extends Error {
  override name = "KeyReuseError";
  readonly detail: KeyMismatch;

  constructor(detail: KeyMismatch) {
    super(`key ${detail.key} was already charged with different ${detail.fields.join(", ")}`);
    this.detail = detail;
  }
}

type ChargeRow = {
  key: string;
  receipt_id: string;
  job_id: string;
  step: string;
  invoice_id: string;
  vendor: string;
  amount_cents: number;
  created_at: string;
};

type BankAttemptRow = { key: string; outcome: string; at: string };

const COLUMNS = `key, receipt_id, job_id, step, invoice_id, vendor, amount_cents, created_at`;

const IDENTITY_FIELDS: ReadonlyArray<keyof ChargeIdentity> = [
  "jobId",
  "step",
  "invoiceId",
  "vendor",
  "amountCents",
];

function toEntry(row: ChargeRow): LedgerEntry {
  return {
    receiptId: row.receipt_id,
    key: row.key,
    jobId: row.job_id,
    step: row.step,
    invoiceId: row.invoice_id,
    vendor: row.vendor,
    amountCents: row.amount_cents,
    chargedAt: row.created_at,
  };
}

function identityOf(row: ChargeRow): ChargeIdentity {
  return {
    jobId: row.job_id,
    step: row.step,
    invoiceId: row.invoice_id,
    vendor: row.vendor,
    amountCents: row.amount_cents,
  };
}

function identityOfRequest(request: ChargeRequest): ChargeIdentity {
  return {
    jobId: request.jobId,
    step: request.step,
    invoiceId: request.invoiceId,
    vendor: request.vendor,
    amountCents: request.amountCents,
  };
}

function mismatchedFields(
  charged: ChargeIdentity,
  requested: ChargeIdentity,
): Array<keyof ChargeIdentity> {
  return IDENTITY_FIELDS.filter((field) => charged[field] !== requested[field]);
}

export function recordBankAttempt(
  db: BankDb,
  key: string,
  outcome: BankAttemptOutcome,
  at: string = new Date().toISOString(),
): void {
  db.prepare("INSERT INTO bank_attempts (key, outcome, at) VALUES (?, ?, ?)").run(key, outcome, at);
}

/**
 * Charges, or returns the receipt the key already earned. The receipt is minted at commit
 * time and stored, never re-derived from the key, so a replay returns what the bank
 * actually recorded. The transaction commits the Bank attempt row before a mismatch is
 * raised, so refusals are visible in the ledger too.
 */
export function charge(db: BankDb, request: ChargeRequest): Receipt {
  const outcome = db.transaction(() => {
    const at = new Date().toISOString();
    const inserted = db
      .prepare(
        `INSERT INTO charges (${COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .run(
        request.key,
        `rcpt_${randomBytes(12).toString("hex")}`,
        request.jobId,
        request.step,
        request.invoiceId,
        request.vendor,
        request.amountCents,
        at,
      );

    const row = db
      .prepare(`SELECT ${COLUMNS} FROM charges WHERE key = ?`)
      .get(request.key) as ChargeRow | undefined;
    if (!row) throw new Error(`charge ${request.key} disappeared inside its own transaction`);

    const replayed = inserted.changes === 0;
    if (replayed) {
      const fields = mismatchedFields(identityOf(row), identityOfRequest(request));
      if (fields.length > 0) {
        recordBankAttempt(db, request.key, "mismatch", at);
        return { kind: "mismatch" as const, row, fields };
      }
    }

    recordBankAttempt(db, request.key, replayed ? "replayed" : "charged", at);
    return { kind: replayed ? ("replayed" as const) : ("charged" as const), row };
  })();

  if (outcome.kind === "mismatch") {
    throw new KeyReuseError({
      key: request.key,
      fields: outcome.fields,
      charged: identityOf(outcome.row),
      requested: identityOfRequest(request),
    });
  }

  return { ...toEntry(outcome.row), replayed: outcome.kind === "replayed" };
}

/** Every charge a job has landed. The witness count in the proof line comes from here. */
export function chargesForJob(db: BankDb, jobId: string): LedgerEntry[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM charges WHERE job_id = ? ORDER BY created_at, key`)
    .all(jobId) as ChargeRow[];
  return rows.map(toEntry);
}

export function findCharge(db: BankDb, key: string): LedgerEntry | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM charges WHERE key = ?`).get(key) as
    | ChargeRow
    | undefined;
  return row ? toEntry(row) : null;
}

export function bankAttemptsFor(db: BankDb, key: string): BankAttempt[] {
  const rows = db
    .prepare("SELECT key, outcome, at FROM bank_attempts WHERE key = ? ORDER BY id")
    .all(key) as BankAttemptRow[];
  return rows.map((row) => ({
    key: row.key,
    outcome: row.outcome as BankAttemptOutcome,
    at: row.at,
  }));
}
