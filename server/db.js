import pg from "pg";

// Postgres (Supabase). BIGINT columns come back as numbers (all values fit safely in a JS number).
pg.types.setTypeParser(20, (v) => Number(v));

let pool = null;
let initPromise = null;

function getPool() {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set.");
    pool = new pg.Pool({
      connectionString: url,
      max: 3,                                   // serverless: keep connections few
      idleTimeoutMillis: 10_000,
      ssl: { rejectUnauthorized: false },       // Supabase pooler requires TLS
    });
  }
  return pool;
}

// "?" / "?1" placeholders -> "$1"
function toPg(sql) {
  let n = 0;
  return sql.replace(/\?(\d+)?/g, (_, d) => "$" + (d || ++n));
}
const shape = (r) => ({ rows: r.rows, rowsAffected: r.rowCount });

// Small adapter so server code can call db().execute({ sql, args }) and db().transaction()
export function db() {
  const run = (q, a) => (typeof q === "string" ? [q, a] : [q.sql, q.args]);
  return {
    async execute(q, a) { const [sql, args] = run(q, a); return shape(await getPool().query(toPg(sql), args || [])); },
    async transaction() {
      const c = await getPool().connect();
      await c.query("BEGIN");
      return {
        async execute(q, a) { const [sql, args] = run(q, a); return shape(await c.query(toPg(sql), args || [])); },
        commit: () => c.query("COMMIT"),
        rollback: () => c.query("ROLLBACK"),
        close: () => c.release(),
      };
    },
  };
}

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id BIGSERIAL PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    acct TEXT NOT NULL UNIQUE,
    pin_salt TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    balance BIGINT NOT NULL CHECK (balance >= 0),
    created BIGINT NOT NULL,
    pin_fails INTEGER NOT NULL DEFAULT 0,
    pin_locked_until BIGINT NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS otps (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires BIGINT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_sent BIGINT NOT NULL,
    signup_hash TEXT,
    signup_expires BIGINT
  )`,
  `CREATE TABLE IF NOT EXISTS tx (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    from_acct TEXT NOT NULL,
    from_name TEXT NOT NULL,
    to_acct TEXT NOT NULL,
    to_name TEXT NOT NULL,
    amount BIGINT NOT NULL CHECK (amount > 0),
    note TEXT NOT NULL DEFAULT '',
    ts BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS tx_from ON tx (from_acct, ts)`,
  `CREATE INDEX IF NOT EXISTS tx_to ON tx (to_acct, ts)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  // The app talks to Postgres directly, so lock the tables away from Supabase's public Data API
  `ALTER TABLE users ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE sessions ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE otps ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE tx ENABLE ROW LEVEL SECURITY`,
];

// Create tables on first use (cheap no-ops afterwards).
export function ready() {
  initPromise ??= (async () => {
    const t = await db().transaction();
    try { for (const s of SCHEMA) await t.execute(s); await t.commit(); }
    catch (e) { await t.rollback().catch(() => {}); throw e; }
    finally { t.close(); }
  })().catch((e) => { initPromise = null; throw e; });
  return initPromise;
}
