import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Seam: the process boundary. Everything below is observed the way a user observes it,
 * through exit codes and command output. Nothing is imported from src.
 */

const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");

let dir: string;

function cli(script: string, args: string[]): SpawnSyncReturns<string> {
  return spawnSync(tsx, [join("bin", script), ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      NINELIVES_DB: join(dir, "ninelives.db"),
      NINELIVES_EFFECTS: join(dir, "effects.log"),
      NINELIVES_OUTBOX: join(dir, "outbox.log"),
    },
  });
}

function eventTypes(jobId: string): string[] {
  const timeline = cli("timeline.ts", [jobId]);
  expect(timeline.status).toBe(0);
  return timeline.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(/\s+/)[2] ?? "");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ninelives-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a fresh run", () => {
  it("finishes and journals both steps in order", () => {
    const run = cli("run.ts", ["job-1"]);

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("done");

    expect(eventTypes("job-1")).toEqual([
      "job_created",
      "job_claimed",
      "step_started",
      "step_succeeded",
      "step_started",
      "step_succeeded",
      "job_finished",
    ]);
  });
});

describe("listing jobs", () => {
  it("shows a finished job with its status", () => {
    expect(cli("run.ts", ["job-2"]).status).toBe(0);

    const jobs = cli("jobs.ts", []);

    expect(jobs.status).toBe(0);
    expect(jobs.stdout).toMatch(/done\s+job-2/);
  });
});
