import { openDb } from "../src/runtime/db";
import { Journal } from "../src/runtime/journal";
import { verifyJob } from "../src/runtime/verify";

const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const journal = new Journal(db);
const jobArg = process.argv[2];

let jobIds: string[];
if (jobArg) {
  jobIds = [jobArg];
} else {
  const rows = db.prepare("SELECT id FROM jobs ORDER BY created_at, id").all() as Array<{
    id: string;
  }>;
  jobIds = rows.map((row) => row.id);
}

if (jobIds.length === 0) {
  console.log("no jobs");
  process.exit(0);
}

let diverged = false;
for (const jobId of jobIds) {
  const problems = verifyJob(journal, jobId);
  if (problems.length === 0) {
    console.log(`ok        ${jobId}`);
    continue;
  }
  diverged = true;
  for (const problem of problems) console.log(`diverged  ${jobId}  ${problem}`);
}

if (diverged) process.exit(1);
