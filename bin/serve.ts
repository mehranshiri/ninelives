import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { openDb } from "../src/runtime/db";
import { ConflictError, Journal } from "../src/runtime/journal";
import { applySignal, type Decision } from "../src/runtime/signals";

/**
 * The signal endpoint. It is a separate process from any worker, so a webhook has somewhere
 * to land while the run is suspended and nothing is executing. It never claims a job: it
 * only journals the decision and hands the job back to the pool.
 */

const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const journal = new Journal(db);
const port = Number(process.env.NINELIVES_PORT ?? 3000);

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

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
): Promise<void> {
  let body: { decision?: unknown; note?: unknown };
  try {
    body = (await readBody(request)) as { decision?: unknown; note?: unknown };
  } catch {
    send(response, 400, { error: "body is not valid JSON" });
    return;
  }

  const decision = body.decision;
  if (decision !== "approve" && decision !== "deny") {
    send(response, 400, { error: "decision must be approve or deny" });
    return;
  }

  try {
    const outcome = applySignal(
      journal,
      token,
      decision satisfies Decision,
      typeof body.note === "string" ? body.note : null,
    );

    if (outcome.kind === "unknown_token") {
      send(response, 404, { error: "unknown token" });
      return;
    }
    if (outcome.kind === "duplicate") {
      send(response, 200, { applied: false, jobId: outcome.jobId });
      return;
    }
    send(response, 200, { applied: true, jobId: outcome.jobId, status: outcome.status });
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;

    // Two deliveries raced. If the other one spent the token, this is the ordinary
    // duplicate case, not an error; anything else is a real conflict and stays loud.
    const gate = journal.gateFor(token);
    if (gate && journal.isSpent(gate.jobId, token)) {
      send(response, 200, { applied: false, jobId: gate.jobId });
      return;
    }
    send(response, 409, { error: error.message });
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const token = /^\/signals\/([^/]+)$/.exec(url.pathname)?.[1];

  if (request.method !== "POST" || token === undefined) {
    send(response, 404, { error: "not found" });
    return;
  }

  void handle(request, response, token).catch(() => {
    if (!response.headersSent) send(response, 500, { error: "internal error" });
  });
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actual = typeof address === "object" && address !== null ? address.port : port;
  console.log(`listening http://127.0.0.1:${actual}`);
});
