import { openDb } from "../src/runtime/db";
import type { Event } from "../src/runtime/events";
import { Journal } from "../src/runtime/journal";

function describe(event: Event): string {
  switch (event.type) {
    case "job_created":
      return `${event.plan.name}, ${event.plan.steps.length} steps`;
    case "job_claimed":
      return `worker=${event.worker} lease=${event.leaseUntil}`;
    case "step_started":
      return `[${event.stepIndex}] ${event.step} attempt=${event.attempt} key=${event.key.slice(0, 8)}`;
    case "step_succeeded":
      return `[${event.stepIndex}] receipt=${event.receiptId ?? "-"}`;
    case "step_failed":
      return `[${event.stepIndex}] ${event.step} attempt=${event.attempt} ${event.retryable ? "retryable" : "terminal"} error=${event.error}`;
    case "suspended":
      return `[${event.stepIndex}] ${event.step} token=${event.token} proposal=${JSON.stringify(event.proposal)}`;
    case "signalled":
      return `[${event.stepIndex}] ${event.step} decision=${event.decision}${event.note ? ` note=${event.note}` : ""}`;
    case "job_failed":
      return `[${event.stepIndex}] ${event.step} reason=${event.reason} error=${event.error}`;
    case "job_retried":
      return `[${event.stepIndex}] ${event.step}`;
    case "job_finished":
      return "ok";
    default: {
      const exhaustive: never = event;
      return String(exhaustive);
    }
  }
}

const jobId = process.argv[2];
if (!jobId) {
  console.error("usage: pnpm timeline <jobId>");
  process.exit(1);
}

const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const events = new Journal(db).read(jobId);

if (events.length === 0) {
  console.error(`no events for ${jobId}`);
  process.exit(1);
}

for (const event of events) {
  console.log(
    `${String(event.seq).padStart(3)}  ${event.at}  ${event.type.padEnd(14)} ${describe(event)}`,
  );
}
