// Creates the tables (safe to re-run). Usage: npm run db:setup
import { ready, db } from "../server/db.js";
await ready();
const r = await db().execute("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('users','sessions','otps','tx') ORDER BY 1");
console.log("Tables ready:", r.rows.map((x) => x.table_name).join(", "));
process.exit(0);
