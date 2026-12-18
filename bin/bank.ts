import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { openBankDb } from "../src/bank/db";
import {
  bankAttemptsFor,
  charge,
  chargesForJob,
  findCharge,
  KeyReuseError,
  recordBankAttempt,
} from "../src/bank/ledger";
import type { ChargeRequest } from "../src/bank/protocol";

/**
 * The mock bank. It is a process with its own database, so killing the agent cannot roll
 * back a committed charge: the only way to remove a charge is to delete the bank's file.
 *
 * Env:
 *   NINELIVES_BANK_DB      ledger file          (default .data/bank.db)
 *   NINELIVES_BANK_PORT    listen port, 0 = any (default 4310)
 *   MOCK_BANK_LATENCY_MS   wait after the charge commits, before replying (default 0)
 *   MOCK_BANK_FAIL_ONCE    "1" fails the first call for each key with a 503 and commits nothing
 */

const db = openBankDb(process.env.NINELIVES_BANK_DB ?? ".data/bank.db");
const port = Number(process.env.NINELIVES_BANK_PORT ?? 4310);
const latencyMs = Number(process.env.MOCK_BANK_LATENCY_MS ?? 0);
const failOnce = process.env.MOCK_BANK_FAIL_ONCE === "1";

/** Keys that have already spent their one forced failure. In memory: the bank's ledger is the durable part. */
const failedOnce = new Set<string>();

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function parseCharge(body: unknown): ChargeRequest | null {
  const value = body as Partial<ChargeRequest> | null;
  if (!value) return null;
  const { key, jobId, step, invoiceId, vendor, amountCents } = value;
  if (typeof key !== "string" || key.length === 0) return null;
  if (typeof jobId !== "string" || jobId.length === 0) return null;
  if (typeof step !== "string" || step.length === 0) return null;
  if (typeof invoiceId !== "string" || typeof vendor !== "string") return null;
  if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents <= 0) {
    return null;
  }
  return { key, jobId, step, invoiceId, vendor, amountCents };
}

async function handleCharge(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    send(response, 400, { error: "body is not valid JSON" });
    return;
  }

  const chargeRequest = parseCharge(body);
  if (!chargeRequest) {
    send(response, 400, { error: "expected { key, jobId, step, invoiceId, vendor, amountCents }" });
    return;
  }

  if (failOnce && !failedOnce.has(chargeRequest.key)) {
    failedOnce.add(chargeRequest.key);
    recordBankAttempt(db, chargeRequest.key, "failed");
    send(response, 503, { error: "forced first failure", retryable: true });
    return;
  }

  let receipt;
  try {
    receipt = charge(db, chargeRequest);
  } catch (error) {
    if (error instanceof KeyReuseError) {
      send(response, 409, { error: error.message, ...error.detail });
      return;
    }
    throw error;
  }

  // The charge is committed before this wait, which is exactly what makes it a crash window
  // rather than a rollback: a slow API, not a fault injected into the runtime.
  if (latencyMs > 0) await sleep(latencyMs);

  send(response, receipt.replayed ? 200 : 201, receipt);
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const key = /^\/ledger\/([^/]+)$/.exec(url.pathname)?.[1];

  const fail = (error: unknown): void => {
    if (!response.headersSent) send(response, 500, { error: (error as Error).message });
  };

  if (request.method === "POST" && url.pathname === "/charges") {
    void handleCharge(request, response).catch(fail);
    return;
  }

  if (request.method === "GET" && url.pathname === "/health") {
    send(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && url.pathname === "/ledger") {
    const job = url.searchParams.get("job");
    if (!job) {
      send(response, 400, { error: "job query parameter is required" });
      return;
    }
    send(response, 200, { job, charges: chargesForJob(db, job) });
    return;
  }

  if (request.method === "GET" && key !== undefined) {
    const found = findCharge(db, key);
    if (!found) {
      send(response, 404, { error: "unknown key" });
      return;
    }
    send(response, 200, { charge: found, bankAttempts: bankAttemptsFor(db, key) });
    return;
  }

  send(response, 404, { error: "not found" });
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actual = typeof address === "object" && address !== null ? address.port : port;
  console.log(`listening http://127.0.0.1:${actual}`);
});
