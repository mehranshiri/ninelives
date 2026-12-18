import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { join } from "node:path";

/**
 * Shared plumbing for tests that live at the process seam. Nothing here reaches into src;
 * the CLI, the HTTP endpoint, and the timeline output are the only surfaces used.
 */

const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");

/**
 * The bank a test started, if any. A CLI run reaches the payout step through HTTP, so a test
 * that expects a job to finish must start one first. Until then the URL points at a closed
 * port, which fails fast instead of hanging.
 */
let bankUrl: string | null = null;

function baseEnv(dir: string): NodeJS.ProcessEnv {
  const inherited = { ...process.env };

  // These two knobs belong to the mock bank and are set per test. Inheriting them from a
  // developer's shell would let a stray export change what a test proves, so they are dropped.
  delete inherited.MOCK_BANK_FAIL_ONCE;
  delete inherited.MOCK_BANK_LATENCY_MS;

  return {
    ...inherited,
    NINELIVES_DB: join(dir, "ninelives.db"),
    NINELIVES_EFFECTS: join(dir, "effects.log"),
    NINELIVES_BANK_URL: bankUrl ?? "http://127.0.0.1:1",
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
 * Spawn a process that reports the URL it bound on stdout, and hand back that URL.
 * Port 0 lets the OS pick, so tests never collide with a stray server.
 */
function spawnListening(script: string, env: NodeJS.ProcessEnv): Promise<ServerHandle> {
  const child = spawn(tsx, [join("bin", script)], {
    cwd: process.cwd(),
    env,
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
    child.once("exit", (code) => reject(new Error(`${script} exited ${code}: ${output}`)));
  });
}

/**
 * The signal endpoint is its own process, so a test drives it over real HTTP and kills it
 * afterwards.
 */
export function startServer(dir: string): Promise<ServerHandle> {
  return spawnListening("serve.ts", { ...baseEnv(dir), NINELIVES_PORT: "0" });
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

/**
 * The mock bank is a process with its own database, so a test that wants a finished job has
 * to run one, and the CLI finds it through `NINELIVES_BANK_URL`.
 */
export async function startBank(
  dir: string,
  env: Record<string, string> = {},
): Promise<ServerHandle> {
  const bank = await spawnListening("bank.ts", {
    ...baseEnv(dir),
    NINELIVES_BANK_DB: join(dir, "bank.db"),
    NINELIVES_BANK_PORT: "0",
    ...env,
  });

  bankUrl = bank.url;
  return {
    url: bank.url,
    stop: async () => {
      bankUrl = null;
      await bank.stop();
    },
  };
}

export type BankResponse = { status: number; body: Record<string, unknown> };

/** POST /charges, the way the runtime calls it. */
export async function bankCharge(url: string, request: unknown): Promise<BankResponse> {
  const response = await fetch(`${url}/charges`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** GET /ledger?job=, the witness view a reviewer would ask for. */
export async function bankLedger(
  url: string,
  jobId: string,
): Promise<{ status: number; charges: Array<Record<string, unknown>> }> {
  const response = await fetch(`${url}/ledger?job=${encodeURIComponent(jobId)}`);
  const body = (await response.json()) as { charges?: Array<Record<string, unknown>> };
  return { status: response.status, charges: body.charges ?? [] };
}

/** GET /ledger/:key, charge plus every Bank attempt the bank recorded for that key. */
export async function bankKey(
  url: string,
  key: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${url}/ledger/${encodeURIComponent(key)}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
