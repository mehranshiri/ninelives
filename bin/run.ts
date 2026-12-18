import type { Invoice } from "../src/bank/protocol";
import { openDb } from "../src/runtime/db";
import { effectsLine } from "../src/runtime/effects";
import { Journal } from "../src/runtime/journal";
import { runJob } from "../src/runtime/runner";
import { defaultBankUrl, payoutWorkflow } from "../src/workflow/payout";

const jobId = process.argv[2] ?? `job_${Date.now().toString(36)}`;
const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const journal = new Journal(db);
const bankUrl = defaultBankUrl();
const workflow = payoutWorkflow(bankUrl);

const input: Invoice = {
  invoiceId: process.env.NINELIVES_INVOICE ?? "INV-1042",
  vendor: process.env.NINELIVES_VENDOR ?? "Acme Widgets",
  amountCents: Number(process.env.NINELIVES_AMOUNT ?? 125000),
};

if (journal.exists(jobId)) {
  console.log(`resuming  ${jobId}`);
} else {
  journal.append(jobId, { type: "job_created", plan: workflow.plan, input });
  console.log(`created   ${jobId}`);
}

const state = await runJob({ journal, workflow, worker: `w_${process.pid}` }, jobId);
const total = state.plan?.steps.length ?? 0;

console.log("");
console.log(`job       ${jobId}`);
console.log(`status    ${state.status}`);
console.log(`cursor    ${state.cursor}/${total}`);

if (state.status === "suspended") {
  // Both were minted at suspension time and live in the journal, never re-derived here.
  const gate = journal
    .read(jobId)
    .filter((event) => event.type === "suspended")
    .at(-1);
  if (gate?.type === "suspended") {
    console.log(`token     ${gate.token}`);
    console.log(`proposal  ${JSON.stringify(gate.proposal)}`);
  }
}

if (state.status === "done") {
  // The journal's count of effects beside the count the bank actually holds. A bank that is
  // down is not a failed job, so this line degrades to bank=unavailable and the run still exits 0.
  console.log("");
  console.log(await effectsLine(journal, jobId, bankUrl));
}
