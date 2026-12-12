/**
 * The wire vocabulary between the runtime and the mock bank, in one place because both
 * sides must agree on it and neither should have to import the other's internals.
 */

export type ChargeRequest = {
  /** Derived from position in the work by the runtime, never generated here. */
  key: string;
  jobId: string;
  step: string;
  invoiceId: string;
  vendor: string;
  amountCents: number;
};

export type Receipt = {
  receiptId: string;
  key: string;
  jobId: string;
  step: string;
  invoiceId: string;
  vendor: string;
  amountCents: number;
  chargedAt: string;
  /** True when this call was absorbed by an earlier charge with the same key. */
  replayed: boolean;
};

export type LedgerEntry = Omit<Receipt, "replayed">;

/** How a call ended. `failed` and `mismatch` commit no charge. */
export type AttemptOutcome = "charged" | "replayed" | "failed" | "mismatch";

export type Attempt = { key: string; outcome: AttemptOutcome; at: string };

export type LedgerResponse = { job: string; charges: LedgerEntry[] };

/** A key reused for a different charge. Refusing is the only honest answer. */
export type KeyMismatch = { key: string; charged: number; requested: number };
