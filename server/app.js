import crypto from "node:crypto";
import { db, ready } from "./db.js";
import { emailConfigured, sendOtpEmail } from "./email.js";

// ---------- constants ----------
const START_BALANCE = 100_000;        // $1,000.00 in cents
const MAX_TOPUP = 1_000_000;          // $10,000.00
const MAX_TRANSFER = 1_000_000;        // $10,000.00
const OTP_TTL = 5 * 60_000, OTP_RESEND = 30_000, OTP_TRIES = 3;
const SIGNUP_TTL = 15 * 60_000;
const SESSION_TTL = 30 * 24 * 3600_000;
const PIN_TRIES = 3, PIN_LOCK = 15 * 60_000;
const COOKIE = "ap_session";
const isProd = () => process.env.NODE_ENV === "production";

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const pepper = () => process.env.APP_SECRET || "alicia-dev-secret";
const otpHash = (email, code) => sha(`${pepper()}|${email}|${code}`);
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const pinHash = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString("hex");
const randInt = (n) => crypto.randomInt(0, n);
const newRef = () => "SIM" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase();
const validEmail = (v) => typeof v === "string" && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) return typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body;
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 20_000) throw new HttpError(413, "Request too large."); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}
const parseCookies = (h = "") => Object.fromEntries(h.split(";").map((p) => p.trim().split("=")).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join("="))]));
const cookieHeader = (value, maxAge) =>
  `${COOKIE}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${isProd() ? "; Secure" : ""}`;

const txOut = (r) => ({ id: r.id, type: r.type, fromAcct: r.from_acct, fromName: r.from_name, toAcct: r.to_acct, toName: r.to_name, amount: Number(r.amount), note: r.note, ts: Number(r.ts) });
const userOut = (r) => ({ name: r.name, email: r.email, acct: r.acct, balance: Number(r.balance), created: Number(r.created) });

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  await db().execute({ sql: "INSERT INTO sessions (token_hash, user_id, expires) VALUES (?,?,?)", args: [sha(token), userId, Date.now() + SESSION_TTL] });
  return cookieHeader(token, SESSION_TTL / 1000);
}
async function authUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) throw new HttpError(401, "Please sign in.");
  const r = await db().execute({
    sql: `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?`,
    args: [sha(token), Date.now()],
  });
  if (!r.rows[0]) throw new HttpError(401, "Session expired. Please sign in again.");
  return r.rows[0];
}
const cleanNote = (n) => (typeof n === "string" ? n.replace(/\s+/g, " ").trim().slice(0, 60) : "");
const cents = (v, min, max, label) => {
  if (!Number.isInteger(v) || v < min) throw new HttpError(400, `Enter an amount of at least $${(min / 100).toFixed(2)}.`);
  if (v > max) throw new HttpError(400, `${label} is $${(max / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}.`);
  return v;
};

// ---------- routes ----------
const routes = {
  // 1. request a sign-in code
  "POST /auth/request-code": async (req, res) => {
    const { email: raw } = await readBody(req);
    const email = String(raw || "").trim().toLowerCase();
    if (!validEmail(email)) throw new HttpError(400, "Enter a valid email, like name@example.com.");
    const configured = emailConfigured();
    const expose = !configured && (!isProd() || process.env.DEMO_OTP === "1");
    if (!configured && !expose) throw new HttpError(500, "Email delivery isn’t configured on the server.");

    const now = Date.now();
    const prev = (await db().execute({ sql: "SELECT last_sent FROM otps WHERE email = ?", args: [email] })).rows[0];
    if (prev && now - Number(prev.last_sent) < OTP_RESEND)
      throw new HttpError(429, "Please wait a few seconds before requesting another code.", { resendIn: Math.ceil((OTP_RESEND - (now - Number(prev.last_sent))) / 1000) });

    const code = String(randInt(1_000_000)).padStart(6, "0");
    await db().execute({
      sql: `INSERT INTO otps (email, code_hash, expires, attempts, last_sent, signup_hash, signup_expires) VALUES (?,?,?,0,?,NULL,NULL)
            ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, expires=excluded.expires, attempts=0, last_sent=excluded.last_sent, signup_hash=NULL, signup_expires=NULL`,
      args: [email, otpHash(email, code), now + OTP_TTL, now],
    });
    if (configured) {
      try { await sendOtpEmail(email, code); }
      catch (e) { console.error("[email]", e.message); throw new HttpError(502, "Couldn’t send the code. Try again shortly."); }
    } else console.log(`[dev] sign-in code for ${email}: ${code}`);
    send(res, 200, { ok: true, resendIn: OTP_RESEND / 1000, expiresIn: OTP_TTL / 1000, ...(expose ? { devCode: code } : {}) });
  },

  // 2. verify the code -> session (existing user) or signup token (new user)
  "POST /auth/verify": async (req, res) => {
    const b = await readBody(req);
    const email = String(b.email || "").trim().toLowerCase(), code = String(b.code || "");
    if (!validEmail(email) || !/^\d{6}$/.test(code)) throw new HttpError(400, "Enter the 6-digit code.");
    const row = (await db().execute({ sql: "SELECT * FROM otps WHERE email = ?", args: [email] })).rows[0];
    if (!row || !row.code_hash) throw new HttpError(400, "Request a new code.");
    if (Date.now() > Number(row.expires)) throw new HttpError(400, "This code has expired. Request a new one.");
    if (Number(row.attempts) >= OTP_TRIES) throw new HttpError(429, "Too many wrong tries. Request a new code.");
    if (!safeEq(otpHash(email, code), String(row.code_hash))) {
      const left = OTP_TRIES - (Number(row.attempts) + 1);
      await db().execute({ sql: "UPDATE otps SET attempts = attempts + 1 WHERE email = ?", args: [email] });
      throw new HttpError(400, left > 0 ? `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong tries. Request a new code.");
    }
    const user = (await db().execute({ sql: "SELECT * FROM users WHERE email = ?", args: [email] })).rows[0];
    if (user) {
      await db().execute({ sql: "DELETE FROM otps WHERE email = ?", args: [email] });
      return send(res, 200, { user: userOut(user) }, { "Set-Cookie": await createSession(user.id) });
    }
    const signupToken = crypto.randomBytes(24).toString("hex");
    await db().execute({ sql: "UPDATE otps SET code_hash = '', signup_hash = ?, signup_expires = ? WHERE email = ?", args: [sha(signupToken), Date.now() + SIGNUP_TTL, email] });
    send(res, 200, { needsProfile: true, signupToken });
  },

  // 3. new user: name + PIN -> account
  "POST /auth/register": async (req, res) => {
    const b = await readBody(req);
    const email = String(b.email || "").trim().toLowerCase();
    const name = String(b.name || "").replace(/\s+/g, " ").trim();
    const pin = String(b.pin || "");
    if (name.length < 2 || name.length > 40) throw new HttpError(400, "Enter your full name.");
    if (!/^\d{4}$/.test(pin)) throw new HttpError(400, "PIN must be exactly 4 digits.");
    const row = (await db().execute({ sql: "SELECT * FROM otps WHERE email = ?", args: [email] })).rows[0];
    if (!row || !row.signup_hash || Date.now() > Number(row.signup_expires) || !safeEq(sha(String(b.signupToken || "")), String(row.signup_hash)))
      throw new HttpError(401, "Verification expired. Please start again.");

    const salt = crypto.randomBytes(16).toString("hex"), hash = pinHash(pin, salt), now = Date.now();
    for (let attempt = 0; attempt < 6; attempt++) {
      const acct = String(randInt(10_000_000_000)).padStart(10, "0");
      const t = await db().transaction("write");
      try {
        const ins = await t.execute({
          sql: "INSERT INTO users (email, name, acct, pin_salt, pin_hash, balance, created) VALUES (?,?,?,?,?,?,?) RETURNING id",
          args: [email, name, acct, salt, hash, START_BALANCE, now],
        });
        await t.execute({
          sql: "INSERT INTO tx (id, type, from_acct, from_name, to_acct, to_name, amount, note, ts) VALUES (?,?,?,?,?,?,?,?,?)",
          args: [newRef(), "bonus", "SYSTEM", "Alicia Pay (simulated welcome bonus)", acct, name, START_BALANCE, "Welcome bonus", now],
        });
        await t.execute({ sql: "DELETE FROM otps WHERE email = ?", args: [email] });
        await t.commit();
        const userId = Number(ins.rows[0].id);
        return send(res, 200, { user: { name, email, acct, balance: START_BALANCE, created: now } }, { "Set-Cookie": await createSession(userId) });
      } catch (e) {
        await t.rollback().catch(() => {});
        if (e.constraint === "users_email_key") throw new HttpError(409, "An account with that email already exists. Sign in instead.");
        if (e.constraint !== "users_acct_key") throw e;          // acct collision -> retry with a new code
      } finally { t.close(); }
    }
    throw new HttpError(500, "Couldn’t create your account. Try again.");
  },

  "POST /auth/logout": async (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) await db().execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha(token)] });
    send(res, 200, { ok: true }, { "Set-Cookie": cookieHeader("", 0) });
  },

  "GET /me": async (req, res) => send(res, 200, { user: userOut(await authUser(req)) }),

  "GET /transactions": async (req, res) => {
    const u = await authUser(req);
    const r = await db().execute({ sql: "SELECT * FROM tx WHERE from_acct = ?1 OR to_acct = ?1 ORDER BY ts DESC LIMIT 200", args: [u.acct] });
    send(res, 200, { transactions: r.rows.map(txOut) });
  },

  "GET /accounts/:acct": async (req, res, params) => {
    await authUser(req);
    if (!/^\d{10}$/.test(params.acct)) throw new HttpError(400, "Account code must be 10 digits.");
    const r = (await db().execute({ sql: "SELECT name, acct FROM users WHERE acct = ?", args: [params.acct] })).rows[0];
    if (!r) throw new HttpError(404, "No Alicia Pay account with that code");
    send(res, 200, { name: r.name, acct: r.acct });
  },

  "POST /topup": async (req, res) => {
    const u = await authUser(req);
    const { amount } = await readBody(req);
    const amt = cents(amount, 100, MAX_TOPUP, "Maximum top-up");
    const t = await db().transaction("write"), tx = { id: newRef(), type: "topup", from_acct: "SYSTEM", from_name: "Simulated funding", to_acct: u.acct, to_name: u.name, amount: amt, note: "Top-up", ts: Date.now() };
    try {
      await t.execute({ sql: "UPDATE users SET balance = balance + ? WHERE id = ?", args: [amt, u.id] });
      await t.execute({ sql: "INSERT INTO tx (id,type,from_acct,from_name,to_acct,to_name,amount,note,ts) VALUES (?,?,?,?,?,?,?,?,?)", args: Object.values(tx) });
      await t.commit();
    } catch (e) { await t.rollback().catch(() => {}); throw e; } finally { t.close(); }
    send(res, 200, { tx: txOut(tx), balance: Number(u.balance) + amt });
  },

  "POST /transfer": async (req, res) => {
    const u = await authUser(req);
    const b = await readBody(req);
    const to = String(b.to || ""), note = cleanNote(b.note), pin = String(b.pin || "");
    if (!/^\d{10}$/.test(to)) throw new HttpError(400, "Account code must be 10 digits.");
    if (to === u.acct) throw new HttpError(400, "You can’t send money to yourself.");
    const amt = cents(b.amount, 100, MAX_TRANSFER, "Maximum transfer");
    if (!/^\d{4}$/.test(pin)) throw new HttpError(400, "Enter your 4-digit PIN.");

    // PIN check with lockout
    const now = Date.now();
    if (Number(u.pin_locked_until) > now)
      throw new HttpError(429, `PIN locked. Try again in ${Math.ceil((Number(u.pin_locked_until) - now) / 60000)} min.`, { locked: true });
    if (!safeEq(pinHash(pin, u.pin_salt), u.pin_hash)) {
      const fails = Number(u.pin_fails) + 1, lock = fails >= PIN_TRIES;
      await db().execute({ sql: "UPDATE users SET pin_fails = ?, pin_locked_until = ? WHERE id = ?", args: [lock ? 0 : fails, lock ? now + PIN_LOCK : 0, u.id] });
      if (lock) throw new HttpError(429, "Too many wrong PINs. Transfers are locked for 15 minutes.", { locked: true });
      const left = PIN_TRIES - fails;
      throw new HttpError(403, `Wrong PIN. ${left} ${left === 1 ? "try" : "tries"} left.`);
    }
    if (Number(u.pin_fails) > 0) await db().execute({ sql: "UPDATE users SET pin_fails = 0 WHERE id = ?", args: [u.id] });

    const rcv = (await db().execute({ sql: "SELECT id, name, acct FROM users WHERE acct = ?", args: [to] })).rows[0];
    if (!rcv) throw new HttpError(404, "That account code doesn’t exist.");

    const tx = { id: newRef(), type: "transfer", from_acct: u.acct, from_name: u.name, to_acct: rcv.acct, to_name: rcv.name, amount: amt, note, ts: Date.now() };
    const t = await db().transaction("write");
    let balance;
    try {
      const debit = await t.execute({ sql: "UPDATE users SET balance = balance - ?1 WHERE id = ?2 AND balance >= ?1", args: [amt, u.id] });
      if (debit.rowsAffected !== 1) throw new HttpError(400, "Insufficient balance.");
      await t.execute({ sql: "UPDATE users SET balance = balance + ? WHERE id = ?", args: [amt, rcv.id] });
      await t.execute({ sql: "INSERT INTO tx (id,type,from_acct,from_name,to_acct,to_name,amount,note,ts) VALUES (?,?,?,?,?,?,?,?,?)", args: Object.values(tx) });
      balance = Number((await t.execute({ sql: "SELECT balance FROM users WHERE id = ?", args: [u.id] })).rows[0].balance);
      await t.commit();
    } catch (e) { await t.rollback().catch(() => {}); throw e; } finally { t.close(); }
    send(res, 200, { tx: txOut(tx), balance });
  },
};

function match(method, path) {
  for (const [key, fn] of Object.entries(routes)) {
    const [m, pattern] = key.split(" ");
    if (m !== method) continue;
    const names = [];
    const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), "([^/]+)")) + "$");
    const hit = path.match(re);
    if (hit) return { fn, params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(hit[i + 1])])) };
  }
  return null;
}

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, "http://x");
    const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
    const found = match(req.method, path);
    if (!found) throw new HttpError(404, "Not found.");
    if (req.method === "POST" && !String(req.headers["content-type"] || "").includes("application/json"))
      throw new HttpError(415, "Content-Type must be application/json.");
    await ready();
    await found.fn(req, res, found.params);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...e.extra });
    if (e instanceof SyntaxError) return send(res, 400, { error: "Invalid JSON." });
    console.error(e);
    send(res, 500, { error: "Something went wrong on our side." });
  }
}
