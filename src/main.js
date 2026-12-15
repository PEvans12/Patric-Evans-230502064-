import "./style.css";
import { icon, hydrate } from "./icons.js";
hydrate();

// =====================================================================
//  Alicia Pay – a fully SIMULATED fintech. No real money moves.
//  The browser talks to the /api backend (see /server).
// =====================================================================

const $ = (id) => document.getElementById(id);

// ---------------- api ----------------
async function api(path, { method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch("/api" + path, {
      method, credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { const e = new Error("Can’t reach the server. Check your connection."); e.status = 0; throw e; }
  let data = {}; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(data.error || "Something went wrong."); e.status = r.status; e.data = data; throw e; }
  return data;
}

// ---------------- helpers ----------------
const naira = (kobo) => "₦" + (kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const fmtDate = (ts) => new Date(ts).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtShort = (ts) => new Date(ts).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "A";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function notify(title, msg, ms = 3500) {
  $("toastTitle").textContent = title; $("toastMsg").textContent = msg;
  $("toast").classList.add("show");
  clearTimeout(notify.t); notify.t = setTimeout(() => $("toast").classList.remove("show"), ms);
}
const parseAmount = (v) => { const n = Number(String(v).replace(/,/g, "").trim()); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = on ? label.busy : label.idle; };

// =====================================================================
//  AUTH
// =====================================================================
const steps = ["emailStep", "otpStep", "profileStep"].map($);
const showStep = (el) => { steps.forEach((s) => s.classList.remove("active")); el.classList.add("active"); };
const boxes = [...document.querySelectorAll("#otpBoxes input")];
let timerId = null, userEmail = "", signupToken = "";

function startTimer(seconds) {
  clearInterval(timerId); $("resendBtn").disabled = true;
  const until = Date.now() + seconds * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    $("timer").textContent = left ? `Resend in ${left}s` : "";
    if (!left) { clearInterval(timerId); $("resendBtn").disabled = false; }
  };
  tick(); timerId = setInterval(tick, 500);
}
async function sendCode() {
  const d = await api("/auth/request-code", { method: "POST", body: { email: userEmail } });
  if (d.devCode) notify("Demo inbox", "Your Alicia Pay code is " + d.devCode, 15000);   // only when the server has no email configured
  boxes.forEach((b) => (b.value = "")); $("otpError").textContent = "";
  startTimer(d.resendIn || 30); boxes[0].focus();
}

$("emailStep").addEventListener("submit", async (e) => {
  e.preventDefault();
  const v = $("email").value.trim().toLowerCase();
  if (!validEmail(v)) { $("emailError").textContent = "Enter a valid email, like name@example.com."; return; }
  $("emailError").textContent = ""; userEmail = v;
  const btn = $("sendBtn"); busy(btn, true, { busy: "Sending…", idle: "Send code" });
  try { await sendCode(); $("sentTo").textContent = userEmail; showStep($("otpStep")); boxes[0].focus(); }
  catch (err) { $("emailError").textContent = err.message; }
  busy(btn, false, { busy: "Sending…", idle: "Send code" });
});

boxes.forEach((box, i) => {
  box.addEventListener("input", () => { box.value = box.value.replace(/\D/g, ""); if (box.value && boxes[i + 1]) boxes[i + 1].focus(); });
  box.addEventListener("keydown", (e) => { if (e.key === "Backspace" && !box.value && boxes[i - 1]) boxes[i - 1].focus(); });
  box.addEventListener("paste", (e) => {
    e.preventDefault();
    const d = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, 6);
    d.split("").forEach((c, k) => (boxes[k].value = c));
    boxes[Math.min(d.length, 5)].focus();
  });
});

$("otpStep").addEventListener("submit", async (e) => {
  e.preventDefault();
  const entered = boxes.map((b) => b.value).join(""), err = $("otpError");
  if (entered.length < 6) { err.textContent = "Enter all 6 digits."; return; }
  const btn = e.submitter || otpStep.querySelector("button[type=submit]"); btn.disabled = true;
  try {
    const d = await api("/auth/verify", { method: "POST", body: { email: userEmail, code: entered } });
    clearInterval(timerId); $("toast").classList.remove("show"); err.textContent = "";
    if (d.needsProfile) { signupToken = d.signupToken; showStep($("profileStep")); $("fullName").focus(); }
    else { me = d.user; await enterApp(); }
  } catch (ex) {
    err.textContent = ex.message;
    const b = $("otpBoxes"); b.classList.remove("shake"); void b.offsetWidth; b.classList.add("shake");
  }
  btn.disabled = false;
});
const otpStep = $("otpStep");
$("resendBtn").addEventListener("click", async () => { try { await sendCode(); } catch (ex) { $("otpError").textContent = ex.message; } });
$("backBtn").addEventListener("click", () => { clearInterval(timerId); $("toast").classList.remove("show"); showStep($("emailStep")); });
["pin1", "pin2"].forEach((id) => $(id).addEventListener("input", (e) => (e.target.value = e.target.value.replace(/\D/g, ""))));

$("profileStep").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("fullName").value.trim().replace(/\s+/g, " "), p1 = $("pin1").value, p2 = $("pin2").value, err = $("profileError");
  if (name.length < 2) { err.textContent = "Enter your full name."; return; }
  if (!/^\d{4}$/.test(p1)) { err.textContent = "PIN must be exactly 4 digits."; return; }
  if (p1 !== p2) { err.textContent = "PINs don’t match."; return; }
  err.textContent = "";
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const d = await api("/auth/register", { method: "POST", body: { email: userEmail, signupToken, name, pin: p1 } });
    $("fullName").value = $("pin1").value = $("pin2").value = ""; signupToken = "";
    me = d.user; await enterApp();
  } catch (ex) { err.textContent = ex.message; }
  if (btn) btn.disabled = false;
});

// =====================================================================
//  APP
// =====================================================================
let me = null, txs = [], hideBal = false;

async function refresh() {
  const [m, t] = await Promise.all([api("/me"), api("/transactions")]);
  me = m.user; txs = t.transactions; render();
}
async function enterApp() {
  $("landing").classList.add("hidden"); $("auth").classList.add("hidden"); $("app").classList.remove("hidden");
  txs = []; render(); go("home");
  try { await refresh(); } catch (ex) { if (ex.status === 401) return logout(true); notify("Offline", ex.message); }
}
async function logout(expired) {
  try { if (!expired) await api("/auth/logout", { method: "POST", body: {} }); } catch {}
  me = null; txs = [];
  $("app").classList.add("hidden"); $("email").value = ""; showStep($("emailStep"));
  showLanding();
  if (expired) notify("Signed out", "Your session expired. Please sign in again.");
}
function showLanding() {
  $("auth").classList.add("hidden"); $("landing").classList.remove("hidden"); window.scrollTo(0, 0);
}
function showAuth(mode) {
  $("landing").classList.add("hidden"); $("auth").classList.remove("hidden"); window.scrollTo(0, 0);
  $("email").focus();
  document.querySelector("#emailStep h2").textContent = mode === "signup" ? "Create your account" : "Sign in";
}
document.addEventListener("click", (e) => { const b = e.target.closest("[data-auth]"); if (b) showAuth(b.dataset.auth); });
$("toLanding").addEventListener("click", showLanding);

function go(view) {
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "v-" + view));
  document.querySelectorAll(".nav button").forEach((b) => b.classList.toggle("on", b.dataset.go === view));
  window.scrollTo(0, 0);
  if (view === "send") { $("toAcct").focus({ preventScroll: true }); }
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-go]"); if (!t) return;
  go(t.dataset.go); if (me) refresh().catch(() => {});
});

function txView(t) {
  const incoming = t.toAcct === me.acct;
  const other = incoming ? t.fromName : t.toName;
  let title;
  if (t.type === "bonus") title = "Welcome bonus";
  else if (t.type === "topup") title = "Simulated top-up";
  else title = incoming ? "From " + other : "To " + other;
  return { incoming, title };
}
function txRow(t) {
  const { incoming, title } = txView(t);
  return `<button class="tx" data-id="${esc(t.id)}"><span class="ico ${incoming ? "in" : "out"}">${icon(incoming ? "arrow-down-left" : "arrow-up-right")}</span>
    <span class="mid"><b>${esc(title)}</b><small>${fmtShort(t.ts)}</small></span>
    <span class="amt ${incoming ? "in" : ""}">${incoming ? "+" : "−"}${naira(t.amount)}</span></button>`;
}
function render() {
  if (!me) return;
  $("hiName").textContent = me.name; $("avatar").textContent = initials(me.name);
  $("balAmt").textContent = hideBal ? "₦ ••••••" : naira(me.balance);
  $("acctShow").textContent = me.acct;
  $("meName").textContent = me.name; $("meEmail").textContent = me.email; $("meAcct").textContent = me.acct;
  $("meSince").textContent = new Date(me.created).toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
  $("recentList").innerHTML = txs.length ? txs.slice(0, 5).map(txRow).join("") : '<div class="empty">No transactions yet.</div>';
  $("histList").innerHTML = txs.length ? txs.map(txRow).join("") : '<div class="empty">No transactions yet.</div>';
}
$("eyeBtn").addEventListener("click", () => { hideBal = !hideBal; $("eyeBtn").innerHTML = icon(hideBal ? "eye-off" : "eye"); render(); });
const copyText = async (txt, msg) => { try { await navigator.clipboard.writeText(txt); notify("Copied", msg); } catch { notify("Copy failed", "Select and copy the code manually."); } };
$("copyAcct").addEventListener("click", () => copyText(me.acct, "Account code copied."));
$("meCopy").addEventListener("click", () => copyText(me.acct, "Account code copied."));
$("logoutBtn").addEventListener("click", () => logout());

// ---------------- sheets ----------------
const open = (id) => $(id).classList.add("open"), close = (id) => $(id).classList.remove("open");
document.querySelectorAll(".scrim").forEach((s) => s.addEventListener("click", (e) => { if (e.target === s && s.id !== "rcptScrim") s.classList.remove("open"); }));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll(".scrim.open").forEach((s) => s.id !== "rcptScrim" && s.classList.remove("open")); });

// receive
$("recvBtn").addEventListener("click", () => { $("recvAcct").textContent = me.acct; $("recvName").textContent = me.name; open("recvScrim"); });
$("recvClose").addEventListener("click", () => close("recvScrim"));
$("recvCopy").addEventListener("click", () => copyText(me.acct, "Account code copied."));

// add money
$("addBtn").addEventListener("click", () => { $("addAmt").value = ""; $("addError").textContent = ""; open("addScrim"); $("addAmt").focus(); });
$("addCancel").addEventListener("click", () => close("addScrim"));
$("addChips").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) $("addAmt").value = v; });
$("addGo").addEventListener("click", async () => {
  const amt = parseAmount($("addAmt").value), err = $("addError");
  if (!(amt >= 100)) { err.textContent = "Enter at least ₦1.00."; return; }
  if (amt > 100000000) { err.textContent = "Maximum top-up is ₦1,000,000.00."; return; }
  const btn = $("addGo"); btn.disabled = true;
  try {
    const d = await api("/topup", { method: "POST", body: { amount: amt } });
    close("addScrim"); await refresh().catch(() => {}); showReceipt(d.tx, false);
  } catch (ex) { err.textContent = ex.message; if (ex.status === 401) logout(true); }
  btn.disabled = false;
});

// ---------------- transfer ----------------
let pending = null, found = null;      // found = { acct, name } for the code currently typed
const lookup = $("lookup");
function setLookup(cls, txt, ic) { lookup.className = "lookup " + cls; lookup.innerHTML = (ic ? icon(ic) : "") + "<span>" + esc(txt) + "</span>"; }
async function lookupAcct(acct) {
  if (acct === me.acct) throw new Error("You can’t send to yourself");
  if (found && found.acct === acct) return found;
  return (found = await api("/accounts/" + acct));
}
$("toAcct").addEventListener("input", async () => {
  const el = $("toAcct"); el.value = el.value.replace(/\D/g, "").slice(0, 10);
  const acct = el.value; found = null;
  if (acct.length < 10) return setLookup("idle", "Enter a 10-digit account code");
  setLookup("idle", "Looking up…");
  try { const u = await lookupAcct(acct); if (el.value === acct) setLookup("ok", u.name.toUpperCase(), "check"); }
  catch (ex) { if (el.value === acct) { found = null; setLookup("bad", ex.message, "x"); if (ex.status === 401) logout(true); } }
});
$("amount").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/[^\d.,]/g, ""); });
$("chips").addEventListener("click", (e) => { const v = Number(e.target.dataset.v); if (v) { const cur = parseAmount($("amount").value) || 0; $("amount").value = (cur / 100 + v).toFixed(2).replace(/\.00$/, ""); } });

$("sendForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("sendError"), acct = $("toAcct").value, amt = parseAmount($("amount").value);
  if (!/^\d{10}$/.test(acct)) { err.textContent = "Account code must be 10 digits."; return; }
  if (!(amt >= 100)) { err.textContent = "Enter an amount of at least ₦1.00."; return; }
  if (amt > me.balance) { err.textContent = "Insufficient balance. Available: " + naira(me.balance); return; }
  let to; try { to = await lookupAcct(acct); } catch (ex) { err.textContent = ex.message; return; }
  err.textContent = "";
  pending = { acct, amt, note: $("note").value.trim() };
  $("confirmSum").innerHTML = [["Amount", naira(amt)], ["To", to.name], ["Account code", to.acct], ["Note", pending.note || "—"], ["Fee", "₦0.00"]]
    .map(([k, v]) => `<div class="me-row"><span>${k}</span><b>${esc(v)}</b></div>`).join("");
  pinBoxes.forEach((b) => (b.value = "")); $("pinError").textContent = "";
  open("confirmScrim"); pinBoxes[0].focus();
});

const pinBoxes = [...document.querySelectorAll("#pinBoxes input")];
pinBoxes.forEach((box, i) => {
  box.addEventListener("input", () => { box.value = box.value.replace(/\D/g, ""); if (box.value && pinBoxes[i + 1]) pinBoxes[i + 1].focus(); else if (box.value && i === 3) $("confirmGo").focus(); });
  box.addEventListener("keydown", (e) => { if (e.key === "Backspace" && !box.value && pinBoxes[i - 1]) pinBoxes[i - 1].focus(); if (e.key === "Enter") $("confirmGo").click(); });
});
$("confirmCancel").addEventListener("click", () => close("confirmScrim"));

$("confirmGo").addEventListener("click", async () => {
  const pin = pinBoxes.map((b) => b.value).join(""), err = $("pinError");
  if (pin.length < 4) { err.textContent = "Enter your 4-digit PIN."; return; }
  const btn = $("confirmGo"); btn.disabled = true;
  try {
    const d = await api("/transfer", { method: "POST", body: { to: pending.acct, amount: pending.amt, note: pending.note, pin } });
    close("confirmScrim");
    $("sendForm").reset(); found = null; setLookup("idle", "Enter a 10-digit account code");
    me.balance = d.balance; go("home"); render(); refresh().catch(() => {}); showReceipt(d.tx, true);
  } catch (ex) {
    err.textContent = ex.message;
    pinBoxes.forEach((b) => (b.value = "")); pinBoxes[0].focus();
    if (ex.status === 401) { close("confirmScrim"); logout(true); }
    else if (ex.data && ex.data.locked || ex.status === 400 || ex.status === 404) setTimeout(() => close("confirmScrim"), 1800);
  }
  btn.disabled = false;
});

// =====================================================================
//  RECEIPT  (canvas, always watermarked SIMULATED)
// =====================================================================
const BLUE = "#1f4fff", INK = "#0b1650";
function drawReceipt(t) {
  const W = 760, M = 48;
  const typeLabel = { transfer: "Transfer", topup: "Simulated top-up", bonus: "Welcome bonus" }[t.type];
  const rows = [
    ["Transaction type", typeLabel],
    ["Sender", t.fromName + (t.fromAcct !== "SYSTEM" ? "  ·  " + t.fromAcct : "")],
    ["Recipient", t.toName + "  ·  " + t.toAcct],
    ["Note", t.note || "—"],
    ["Date & time", fmtDate(t.ts)],
    ["Reference", t.id],
    ["Status", "Successful (simulated)"],
  ];
  const H = 330 + rows.length * 78 + 190;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const g = c.getContext("2d");
  const SANS = "Manrope, 'Segoe UI', Arial, sans-serif", HEAD = "Sora, Manrope, Arial, sans-serif";

  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  // header
  const grad = g.createLinearGradient(0, 0, W, 240); grad.addColorStop(0, "#2f63ff"); grad.addColorStop(1, "#0b1650");
  g.fillStyle = grad; g.fillRect(0, 0, W, 170);
  g.fillStyle = "#fff"; g.beginPath(); g.roundRect(M, 48, 56, 56, 16); g.fill();
  g.fillStyle = BLUE; g.font = `700 32px ${HEAD}`; g.textAlign = "center"; g.fillText("A", M + 28, 87);
  g.textAlign = "left"; g.fillStyle = "#fff"; g.font = `700 34px ${HEAD}`; g.fillText("Alicia Pay", M + 74, 88);
  g.font = `700 20px ${SANS}`; g.textAlign = "right"; g.fillText("TRANSACTION RECEIPT", W - M, 82);
  g.textAlign = "left";
  // sim banner
  g.fillStyle = "#fff3cd"; g.fillRect(0, 170, W, 54);
  g.fillStyle = "#7a5b00"; g.font = `800 19px ${SANS}`; g.textAlign = "center";
  g.fillText("SIMULATED · NOT REAL MONEY · NOT PROOF OF PAYMENT", W / 2, 204); g.textAlign = "left";
  // amount
  g.fillStyle = INK; g.textAlign = "center"; g.font = `700 54px ${HEAD}`; g.fillText(naira(t.amount), W / 2, 305);
  g.fillStyle = "#12a150"; g.font = `800 20px ${SANS}`;
  const sTxt = "SUCCESSFUL (SIMULATED)", sW = g.measureText(sTxt).width, sX = W / 2 + 14;
  g.fillText(sTxt, sX, 345);
  g.strokeStyle = "#12a150"; g.lineWidth = 4; g.lineCap = "round"; g.lineJoin = "round";
  const cx = sX - sW / 2 - 18; g.beginPath(); g.moveTo(cx - 8, 338); g.lineTo(cx - 2, 345); g.lineTo(cx + 9, 330); g.stroke();
  g.textAlign = "left";
  // rows
  let y = 400;
  g.strokeStyle = "#e1e5f2"; g.lineWidth = 2; g.beginPath(); g.moveTo(M, y - 30); g.lineTo(W - M, y - 30); g.stroke();
  rows.forEach(([k, v]) => {
    g.fillStyle = "#6a6f8c"; g.font = `500 21px ${SANS}`; g.textAlign = "left"; g.fillText(k, M, y);
    g.fillStyle = INK; g.font = `700 21px ${SANS}`; g.textAlign = "right";
    let s = String(v); while (g.measureText(s).width > W - 2 * M - 190 && s.length > 4) s = s.slice(0, -2);
    if (s !== String(v)) s = s.trimEnd() + "…";
    g.fillText(s, W - M, y);
    g.strokeStyle = "#eef0f8"; g.beginPath(); g.moveTo(M, y + 26); g.lineTo(W - M, y + 26); g.stroke();
    y += 78;
  });
  g.textAlign = "left";
  // footer
  y += 6;
  g.fillStyle = "#f3f5fb"; g.fillRect(0, y, W, H - y);
  g.fillStyle = "#6a6f8c"; g.font = `500 17px ${SANS}`; g.textAlign = "center";
  g.fillText("This receipt was generated by Alicia Pay, a school-project simulation.", W / 2, y + 52);
  g.fillText("No real funds were moved. It must never be presented as genuine proof of payment.", W / 2, y + 80);
  g.fillStyle = "#d3304f"; g.font = `800 18px ${SANS}`; g.fillText("SIMULATED DOCUMENT", W / 2, y + 122);
  g.textAlign = "left";

  // diagonal watermark tiles over everything
  g.save();
  g.globalAlpha = 0.16; g.fillStyle = "#d3304f"; g.font = `800 78px ${HEAD}`; g.textAlign = "center";
  g.translate(W / 2, H / 2); g.rotate(-Math.PI / 6);
  const diag = Math.hypot(W, H);
  for (let yy = -diag / 2; yy < diag / 2; yy += 190) {
    for (let xx = -diag / 2, k = 0; xx < diag / 2; xx += 520, k++) g.fillText("SIMULATED", xx + ((yy / 190) % 2 ? 260 : 0), yy);
  }
  g.restore();
  return c;
}
let currentReceipt = null;
function showReceipt(t, success) {
  currentReceipt = t;
  const draw = () => { $("rcptImg").src = drawReceipt(t).toDataURL("image/png"); };
  draw();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);   // redraw once web fonts load
  $("rcptSuccess").classList.toggle("hidden", !success);
  open("rcptScrim");
}
$("rcptClose").addEventListener("click", () => close("rcptScrim"));
$("rcptDl").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = drawReceipt(currentReceipt).toDataURL("image/png");
  a.download = `alicia-pay-SIMULATED-receipt-${currentReceipt.id}.png`;
  a.click();
});
document.addEventListener("click", (e) => {
  const row = e.target.closest(".tx[data-id]"); if (!row) return;
  const t = txs.find((x) => x.id === row.dataset.id); if (t) showReceipt(t, false);
});

// ---------------- boot ----------------
(async () => {
  try { const d = await api("/me"); me = d.user; await enterApp(); }
  catch { showLanding(); }
})();
