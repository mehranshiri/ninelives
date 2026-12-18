import { configDefaults, defineConfig } from "vitest/config";

/**
 * Ticket worktrees live under `.tmp/`, inside the repository but outside the tree under test.
 * Their test files spawn `node_modules/.bin/tsx` with the current working directory, so
 * collecting them from the repo root runs a worktree's tests against the root's `bin/` and
 * doubles the reported count. Only `test/` at the root is real.
 */
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, ".tmp/**"],
    /**
     * Every test here spawns real processes: the CLI, the signal endpoint, the bank. A run
     * that finishes a job starts five of them, so the 5s default measures the machine, not
     * the code. This is a ceiling, not an expectation.
     */
    testTimeout: 30_000,
  },
});
