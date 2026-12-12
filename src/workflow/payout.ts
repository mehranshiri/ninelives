import { BankError, httpBank } from "../bank/client";
import type { Receipt } from "../bank/protocol";
import type { Plan } from "../runtime/events";
import { TerminalError, type StepFn, type Workflow } from "../runtime/runner";

export type Invoice = { invoiceId: string; vendor: string; amountCents: number };

const PLAN: Plan = {
  name: "vendor-payout",
  steps: [
    { name: "validate_invoice", kind: "task" },
    { name: "human_approval", kind: "approval" },
    { name: "issue_payout", kind: "task" },
  ],
};

function asInvoice(input: unknown): Invoice {
  const value = input as Partial<Invoice> | null;
  if (
    !value ||
    typeof value.invoiceId !== "string" ||
    typeof value.vendor !== "string" ||
    typeof value.amountCents !== "number"
  ) {
    throw new TerminalError("input is not a valid invoice");
  }
  if (!Number.isInteger(value.amountCents) || value.amountCents <= 0) {
    throw new TerminalError("amountCents must be a positive integer");
  }
  return {
    invoiceId: value.invoiceId,
    vendor: value.vendor,
    amountCents: value.amountCents,
  };
}

/**
 * The payout step charges the bank and journals the receipt the bank returned. The key is
 * the context's key, derived from the job and the step's position, so a retry after a
 * failure or a crash presents the same key and is absorbed instead of charging twice.
 */
export function payoutWorkflow(bankUrl: string): Workflow {
  const bank = httpBank(bankUrl);

  const validate: StepFn = async (ctx) => ({ output: asInvoice(ctx.input), receiptId: null });

  const payout: StepFn = async (ctx) => {
    const invoice = asInvoice(ctx.input);

    let receipt: Receipt;
    try {
      receipt = await bank.charge({
        key: ctx.key,
        jobId: ctx.jobId,
        step: ctx.step,
        invoiceId: invoice.invoiceId,
        vendor: invoice.vendor,
        amountCents: invoice.amountCents,
      });
    } catch (error) {
      // A 4xx means the request is wrong, so retrying it is waste. Anything else is the bank
      // being briefly unavailable, and the runner retries it with the same key.
      if (error instanceof BankError && !error.retryable) throw new TerminalError(error.message);
      throw error;
    }

    return { output: receipt, receiptId: receipt.receiptId };
  };

  return { plan: PLAN, steps: { validate_invoice: validate, issue_payout: payout } };
}

export function defaultBankUrl(): string {
  return process.env.NINELIVES_BANK_URL ?? "http://127.0.0.1:4310";
}
