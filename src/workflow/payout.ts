import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Plan } from "../runtime/events";
import { TerminalError, type StepFn, type Workflow } from "../runtime/runner";

export type Invoice = { invoiceId: string; vendor: string; amountCents: number };

export type PayoutPaths = { effects: string };

const PLAN: Plan = {
  name: "vendor-payout",
  steps: [
    { name: "validate_invoice", kind: "task" },
    { name: "human_approval", kind: "approval" },
    { name: "issue_payout", kind: "task" },
  ],
};

function appendEffect(path: string, record: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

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
 * The payout step writes a local file effect in this ticket. A bank process that owns
 * idempotency keys replaces it in ticket 03.
 */
export function payoutWorkflow(paths: PayoutPaths): Workflow {
  const validate: StepFn = async (ctx) => ({ output: asInvoice(ctx.input), receiptId: null });

  const payout: StepFn = async (ctx) => {
    const invoice = asInvoice(ctx.input);
    const receiptId = `rcpt_${ctx.key.slice(0, 12)}`;
    appendEffect(paths.effects, {
      key: ctx.key,
      receiptId,
      invoiceId: invoice.invoiceId,
      amountCents: invoice.amountCents,
    });
    return {
      output: { receiptId, invoiceId: invoice.invoiceId, amountCents: invoice.amountCents },
      receiptId,
    };
  };

  return { plan: PLAN, steps: { validate_invoice: validate, issue_payout: payout } };
}

export function defaultPaths(): PayoutPaths {
  return { effects: process.env.NINELIVES_EFFECTS ?? ".data/effects.log" };
}
