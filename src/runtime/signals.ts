import type { Status } from "./events";
import type { Journal } from "./journal";

export type Decision = "approve" | "deny";

/**
 * What happened when a signal was delivered. "applied" and "duplicate" are both successes:
 * a webhook sender is entitled to retry, so a second delivery is normal, not an error.
 */
export type SignalOutcome =
  | { kind: "unknown_token" }
  | { kind: "applied"; jobId: string; status: Status }
  | { kind: "duplicate"; jobId: string };

/**
 * Applies one decision to the gate that owns the token. The token is single use: the
 * `signalled` event that spends it is the only thing standing between a retried webhook
 * and a second transition. A gate that is no longer suspended rejects the append with a
 * ConflictError rather than being quietly ignored.
 */
export function applySignal(
  journal: Journal,
  token: string,
  decision: Decision,
  note: string | null,
): SignalOutcome {
  const gate = journal.gateFor(token);
  if (!gate) return { kind: "unknown_token" };
  if (journal.isSpent(gate.jobId, token)) return { kind: "duplicate", jobId: gate.jobId };

  journal.append(gate.jobId, {
    type: "signalled",
    stepIndex: gate.stepIndex,
    step: gate.step,
    token,
    decision,
    note,
  });

  return { kind: "applied", jobId: gate.jobId, status: journal.fold(gate.jobId).status };
}
