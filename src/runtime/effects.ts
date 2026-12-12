import { chargesForJob } from "../bank/client";
import type { Event } from "./events";
import type { Journal } from "./journal";

/**
 * The proof line. `expected` is what the journal says happened; `bank` is what the witness
 * actually holds. They are computed from two different databases on purpose: if they agree,
 * the effect happened once, and the agreement is not something the runtime asserted about itself.
 */

export type Effect = { stepIndex: number; receiptId: string; key: string | null };

/** Succeeded steps that carry a receipt, each paired with the key its attempt was issued under. */
export function effectsOf(events: Event[]): Effect[] {
  const keys = new Map<number, string>();
  const effects: Effect[] = [];

  for (const event of events) {
    if (event.type === "step_started") keys.set(event.stepIndex, event.key);
    if (event.type === "step_succeeded" && event.receiptId !== null) {
      effects.push({
        stepIndex: event.stepIndex,
        receiptId: event.receiptId,
        key: keys.get(event.stepIndex) ?? null,
      });
    }
  }

  return effects;
}

/**
 * `EFFECTS bank=1 expected=1`, or `bank=unavailable` when the bank cannot be asked. A bank
 * that is down is not a failed job, so callers must not treat that case as an error.
 */
export async function effectsLine(journal: Journal, jobId: string, bankUrl: string): Promise<string> {
  const effects = effectsOf(journal.read(jobId));
  const expected = effects.length;

  try {
    const ledger = await chargesForJob(bankUrl, jobId);
    const keys = new Set(effects.map((effect) => effect.key).filter((key) => key !== null));
    const bank = ledger.charges.filter((charge) => keys.has(charge.key)).length;
    return `EFFECTS bank=${bank} expected=${expected}`;
  } catch {
    return `EFFECTS bank=unavailable expected=${expected}`;
  }
}
