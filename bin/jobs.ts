import { openDb } from "../src/runtime/db";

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

if (rows.length === 0) {
  console.log("no jobs");
  process.exit(0);
}

for (const row of rows) {
  const reason = row.reason ? ` reason=${row.reason}` : "";
  console.log(
    `${row.status.padEnd(9)} ${row.id}  cursor=${row.cursor}${reason} lease=${row.lease_owner ?? "-"}`,
  );
}
