/**
 * The wire vocabulary between the runtime and the mock bank, in one place because both
 * sides must agree on it and neither should have to import the other's internals.
 */

/** The invoice shape both the workflow input and a charge request carry. */
export type Invoice = {
  invoiceId: string;
  vendor: string;
  amountCents: number;
};

export type ChargeRequest = {
  /** Derived from position in the work by the runtime, never generated here. */
  key: string;
  jobId: string;
  step: string;
} & Invoice;

export type Receipt = {
  receiptId: string;
  key: string;
  jobId: string;
  step: string;
  chargedAt: string;
  /** True when this call was absorbed by an earlier charge with the same key. */
  replayed: boolean;
} & Invoice;

export type LedgerEntry = Omit<Receipt, "replayed">;

/** How a bank call ended. `failed` and `mismatch` commit no charge. */
export type BankAttemptOutcome = "charged" | "replayed" | "failed" | "mismatch";

export type BankAttempt = { key: string; outcome: BankAttemptOutcome; at: string };

export type LedgerResponse = { job: string; charges: LedgerEntry[] };

/** The charge fields a key is bound to. A replay must present all of them unchanged. */
export type ChargeIdentity = {
  jobId: string;
  step: string;
  invoiceId: string;
  vendor: string;
  amountCents: number;
};

/** A key reused for a different charge. Refusing is the only honest answer. */
export type KeyMismatch = {
  key: string;
  fields: Array<keyof ChargeIdentity>;
  charged: ChargeIdentity;
  requested: ChargeIdentity;
};
