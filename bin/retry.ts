import { openDb } from "../src/runtime/db";
import { Journal } from "../src/runtime/journal";

const jobId = process.argv[2];
if (!jobId) {
  console.error("usage: pnpm retry <jobId>");
  process.exit(1);
}

const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const journal = new Journal(db);
const state = journal.fold(jobId);

if (state.status !== "failed") {
  console.error(`job ${jobId} is ${state.status}, not failed`);
  process.exit(1);
}

const failure = journal
  .read(jobId)
  .filter((event) => event.type === "job_failed")
  .at(-1);

if (!failure || failure.type !== "job_failed") {
  console.error(`job ${jobId} has no failed step to reopen`);
  process.exit(1);
}

journal.append(jobId, {
  type: "job_retried",
  stepIndex: failure.stepIndex,
  step: failure.step,
});

console.log(`reopened  ${jobId}`);
