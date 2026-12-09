import { createHash } from "node:crypto";

/**
 * Derived from position in the work, never from an attempt number or a random value.
 * The same step in the same job always produces the same key, so a retry after a crash
 * is absorbed by an idempotent receiver instead of charging twice.
 */
export function idempotencyKey(jobId: string, stepIndex: number, step: string): string {
  return createHash("sha256")
    .update(`${jobId}:${stepIndex}:${step}`)
    .digest("hex")
    .slice(0, 32);
}
