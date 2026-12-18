import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The bank's own database. It is opened by the bank process and by nothing else: the
 * runtime never reads this file, so killing an agent cannot roll back a committed charge.
 */
export type BankDb = InstanceType<typeof Database>;

const SCHEMA = `
-- The ledger. One row per idempotency key is the whole guarantee: a second charge with
-- the same key cannot land, so the row count for a key is the number of charges.
CREATE TABLE IF NOT EXISTS charges (
  key          TEXT PRIMARY KEY,
  receipt_id   TEXT NOT NULL,
  job_id       TEXT NOT NULL,
  step         TEXT NOT NULL,
  invoice_id   TEXT NOT NULL,
  vendor       TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  created_at   TEXT NOT NULL
);

-- Append-only. One Bank attempt per call that reached the bank, including the ones that
-- committed nothing, so a replay is visible as evidence rather than inferred from a counter.
CREATE TABLE IF NOT EXISTS bank_attempts (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  key     TEXT NOT NULL,
  outcome TEXT NOT NULL,
  at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS charges_by_job ON charges (job_id);
CREATE INDEX IF NOT EXISTS bank_attempts_by_key ON bank_attempts (key, id);
`;

export function openBankDb(path: string): BankDb {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);
  return db;
}
