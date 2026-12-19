import type { Journal } from "./journal";

/**
 * The cache is a projection of the journal, never its authority. `verifyJob` refolds the
 * journal, compares status, cursor, and reason with the cache, and checks that no step
 * ever used more than one idempotency key. An empty result means the two agree.
 */
export function verifyJob(journal: Journal, jobId: string): string[] {
  const events = journal.read(jobId);
  const state = journal.fold(jobId);
  const cached = journal.cachedState(jobId);
  const problems: string[] = [];

  if (!cached) {
    problems.push(`job ${jobId} has no cached row`);
  } else {
    if (cached.status !== state.status) {
      problems.push(`job ${jobId} cache status is ${cached.status}, journal folds to ${state.status}`);
    }
    if (cached.cursor !== state.cursor) {
      problems.push(`job ${jobId} cache cursor is ${cached.cursor}, journal folds to ${state.cursor}`);
    }
    if (cached.reason !== state.reason) {
      problems.push(`job ${jobId} cache reason is ${cached.reason}, journal folds to ${state.reason}`);
    }
  }

  const keysByStep = new Map<number, Set<string>>();
  for (const event of events) {
    if (event.type !== "step_started") continue;
    const keys = keysByStep.get(event.stepIndex) ?? new Set<string>();
    keys.add(event.key);
    keysByStep.set(event.stepIndex, keys);
  }
  for (const [stepIndex, keys] of keysByStep) {
    if (keys.size > 1) {
      problems.push(`step ${stepIndex} used ${keys.size} idempotency keys: ${[...keys].join(", ")}`);
    }
  }

  return problems;
}
