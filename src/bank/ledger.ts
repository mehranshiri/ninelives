import { createHash } from "node:crypto";
import type { BankDb } from "./db";
import type { Attempt, AttemptOutcome, ChargeRequest, KeyMismatch, LedgerEntry, Receipt } from "./protocol";

/**
 * The ledger. Idempotency is enforced by the primary key, not by a check-then-insert, so
 * two concurrent calls with the same key cannot both commit: the insert that loses is a
 * no-op and the caller gets the winner's receipt.
 */

export class KeyReuseError extends Error {
  override name = "KeyReuseError";
  readonly detail: KeyMismatch;

  constructor(detail: KeyMismatch) {
    super(`key ${detail.key} was charged ${detail.charged}, not ${detail.requested}`);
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

type AttemptRow = { key: string; outcome: string; at: string };

const COLUMNS = `key, receipt_id, job_id, step, invoice_id, vendor, amount_cents, created_at`;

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

/** Deterministic, so the same key always names the same receipt. */
function receiptIdFor(key: string): string {
  return `rcpt_${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

export function recordAttempt(
  db: BankDb,
  key: string,
  outcome: AttemptOutcome,
  at: string = new Date().toISOString(),
): void {
  db.prepare("INSERT INTO attempts (key, outcome, at) VALUES (?, ?, ?)").run(key, outcome, at);
}

/**
 * Charges, or returns the receipt the key already earned. The transaction commits the
 * attempt row before a mismatch is raised, so refusals are visible in the ledger too.
 */
export function charge(
  db: BankDb,
  request: ChargeRequest,
  clock: () => string = () => new Date().toISOString(),
): Receipt {
  const outcome = db.transaction(() => {
    const at = clock();
    const inserted = db
      .prepare(
        `INSERT INTO charges (${COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO NOTHING`,
      )
      .run(
        request.key,
        receiptIdFor(request.key),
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
    if (replayed && row.amount_cents !== request.amountCents) {
      recordAttempt(db, request.key, "mismatch", at);
      return { kind: "mismatch" as const, row };
    }

    recordAttempt(db, request.key, replayed ? "replayed" : "charged", at);
    return { kind: replayed ? ("replayed" as const) : ("charged" as const), row };
  })();

  if (outcome.kind === "mismatch") {
    throw new KeyReuseError({
      key: request.key,
      charged: outcome.row.amount_cents,
      requested: request.amountCents,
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

export function attemptsFor(db: BankDb, key: string): Attempt[] {
  const rows = db
    .prepare("SELECT key, outcome, at FROM attempts WHERE key = ? ORDER BY id")
    .all(key) as AttemptRow[];
  return rows.map((row) => ({ key: row.key, outcome: row.outcome as AttemptOutcome, at: row.at }));
}
