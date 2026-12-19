import { openDb } from "../src/runtime/db";

const args = process.argv.slice(2);
const statusFlag = args.indexOf("--status");
let statusFilter: string | null = null;
if (statusFlag !== -1) {
  statusFilter = args[statusFlag + 1] ?? null;
  if (statusFilter === null) {
    console.error("usage: pnpm jobs [--status <status>]");
    process.exit(1);
  }
}

const db = openDb(process.env.NINELIVES_DB ?? ".data/ninelives.db");
const rows = db
  .prepare("SELECT id, status, cursor, reason, lease_owner FROM jobs ORDER BY created_at, id")
  .all() as Array<{
  id: string;
  status: string;
  cursor: number;
  reason: string | null;
  lease_owner: string | null;
}>;

const shown = statusFilter === null ? rows : rows.filter((row) => row.status === statusFilter);

if (shown.length === 0) {
  console.log("no jobs");
  process.exit(0);
}

for (const row of shown) {
  const reason = row.reason ? ` reason=${row.reason}` : "";
  console.log(
    `${row.status.padEnd(9)} ${row.id}  cursor=${row.cursor}${reason} lease=${row.lease_owner ?? "-"}`,
  );
}
