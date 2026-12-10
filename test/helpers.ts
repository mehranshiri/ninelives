import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { join } from "node:path";

/**
 * Shared plumbing for tests that live at the process seam. Nothing here reaches into src;
 * the CLI, the HTTP endpoint, and the timeline output are the only surfaces used.
 */

const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");

function baseEnv(dir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NINELIVES_DB: join(dir, "ninelives.db"),
    NINELIVES_EFFECTS: join(dir, "effects.log"),
    NINELIVES_OUTBOX: join(dir, "outbox.log"),
  };
}

export function cli(
  dir: string,
  script: string,
  args: string[],
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  return spawnSync(tsx, [join("bin", script), ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...baseEnv(dir), ...env },
  });
}

/** The journal, as an operator reads it. Event type is the third column of each line. */
export function eventTypes(dir: string, jobId: string): string[] {
  const timeline = cli(dir, "timeline.ts", [jobId]);
  if (timeline.status !== 0) throw new Error(`timeline failed: ${timeline.stderr}`);
  return timeline.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(/\s+/)[2] ?? "");
}

/** Pull one `key    value` line out of a command's stdout. */
export function field(stdout: string, key: string): string | null {
  const match = new RegExp(`^${key}\\s+(.+)$`, "m").exec(stdout);
  return match?.[1]?.trim() ?? null;
}

export type ServerHandle = { url: string; stop: () => Promise<void> };

/**
 * The signal endpoint is its own process, so a test drives it over real HTTP and kills it
 * afterwards. Port 0 lets the OS pick, and the child reports the URL it got.
 */
export function startServer(dir: string): Promise<ServerHandle> {
  const child = spawn(tsx, [join("bin", "serve.ts")], {
    cwd: process.cwd(),
    env: { ...baseEnv(dir), NINELIVES_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new Promise((resolve, reject) => {
    let output = "";
    const stop = (): Promise<void> =>
      new Promise((done) => {
        child.once("exit", () => done());
        child.kill();
      });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      const match = /listening (http:\/\/\S+)/.exec(output);
      if (match?.[1]) resolve({ url: match[1], stop });
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("exit", (code) => reject(new Error(`signal server exited ${code}: ${output}`)));
  });
}

export type SignalResponse = { status: number; body: Record<string, unknown> };

export async function postSignal(
  server: ServerHandle,
  token: string,
  payload: unknown,
): Promise<SignalResponse> {
  const response = await fetch(`${server.url}/signals/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
