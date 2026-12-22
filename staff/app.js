/* Shop Sales phone app.
 * Shares the same online records as the Windows app: settings, staff, products and sales.
 * Works offline: sales wait in an outbox on the phone and are sent when there is internet.
 * Security: each phone has its own secret device key (from a one-time join code the owner makes, or swapped
 * once for the old shared sync code). The owner's PIN is checked on the server, which gives a 12-hour owner
 * session. Staff PINs are checked on the server too when there is internet, which gives a staff session.
 * Without a session the server only accepts new sales and debt payments from this phone; website-order,
 * booking and chat changes wait on the phone until someone signs in with internet on. */
"use strict";

const ONLINE_URL = "https://dkcbbdrlytsevnvlabdp.supabase.co";
const ONLINE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";
const CURRENCY = "GHS";
const PAYMENTS = ["Cash", "MoMo", "Card"];
const STORE_KEY = "shopsales.v1";
const SYNC_EVERY_MS = 60000;
const KEEP_SALES_DAYS = 35;
// Staff phones and PCs open the shop website too; this keeps them out of the website visit counts.
try { localStorage.setItem("shopweb.noTrack", "1"); } catch {}

/* ------------------------------------------------------------ storage */
let S = load();
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.device) return s;
  } catch (e) { /* start fresh */ }
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, "0")).join("");
  return { device: hex, key: "", code: "", cursor: 0, records: {}, outbox: [], lastSync: "" };
}
function save() { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }

/* ------------------------------------------------------------ money (whole pesewas, no float errors) */
function toCents(text) {
  const m = String(text).trim().replace(/,/g, "").match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (m[1] === "" && !m[2])) return null;
  const frac = (m[2] || "").padEnd(3, "0");
  let cents = BigInt(m[1] || "0") * 100n + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) cents += 1n; // round half up, like the PC app
  return cents;
}
const fixed = c => { const neg = c < 0n; if (neg) c = -c; return (neg ? "-" : "") + (c / 100n) + "." + String(c % 100n).padStart(2, "0"); };
function moneyNice(c) {
  const [w, f] = fixed(c).split(".");
  return `${CURRENCY} ${w.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
}
function taxCents(subtotal, rateText) {
  // tax = subtotal * rate / 100, rounded half up to the pesewa
  const [w, f = ""] = String(rateText).split(".");
  const scale = 10n ** BigInt(f.length);
  const rate = BigInt(w || "0") * scale + BigInt(f || "0");
  const num = subtotal * rate, den = 100n * scale;
  return (num * 2n + den) / (2n * den);
}

/* ------------------------------------------------------------ records */
const nowUtc = () => { // same shape the PC app writes: 2026-12-06T20:00:00.123000+00:00
  const d = new Date().toISOString();
  return d.slice(0, 23) + "000+00:00";
};
const localStamp = (d = new Date()) => {
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const todayStr = () => localStamp().slice(0, 10);
const newer = (a, b) => !b || a.updated_at > b.updated_at || (a.updated_at === b.updated_at && a.device > b.device);
function mergeAll(list) {
  let n = 0;
  for (const r of list) {
    const k = r.kind + ":" + r.uid, cur = S.records[k];
    if (newer(r, cur)) { S.records[k] = { kind: r.kind, uid: r.uid, updated_at: r.updated_at, device: r.device, data: r.data }; n++; }
  }
  return n;
}
const all = kind => Object.values(S.records).filter(r => r.kind === kind);
const setting = (key, dflt) => (S.records["setting:" + key] || { data: { value: dflt } }).data.value;
const staffList = () => all("staff").filter(r => r.data.active && (r.data.pin_hash || r.data.role === "owner")).sort((a, b) => a.data.name.localeCompare(b.data.name));
const products = () => all("product").filter(r => !r.data.hidden)
  .sort((a, b) => (a.data.category || "").localeCompare(b.data.category || "") || a.data.name.localeCompare(b.data.name));
const sales = () => all("sale").sort((a, b) => b.data.created_at.localeCompare(a.data.created_at));
const webOrders = () => all("web_order").sort((a, b) => b.data.created_at.localeCompare(a.data.created_at));
const openOrders = () => webOrders().filter(o => o.data.status === "new");
// Decor and picnic bookings ("booking" records): from the website, this app or the shop PC.
const bookings = () => all("booking").sort((a, b) => `${a.data.date} ${a.data.time}`.localeCompare(`${b.data.date} ${b.data.time}`));
const newBookings = () => bookings().filter(b => b.data.status === "new");
const toDo = () => openOrders().length + newBookings().length;
// Live chats from the website assistant: a "chat" record per conversation and a "chat_msg" record per message.
const chatList = () => all("chat").sort((a, b) => String(b.data.last_at || b.updated_at).localeCompare(String(a.data.last_at || a.updated_at)));
const chatMsgs = id => all("chat_msg").filter(m => m.data.chat === id).sort((a, b) => String(a.data.at || a.updated_at).localeCompare(String(b.data.at || b.updated_at)));
const chatWaiting = c => c.data.status !== "closed" && ((chatMsgs(c.uid).slice(-1)[0] || {}).data || {}).from === "customer";
const chatsWaiting = () => chatList().filter(chatWaiting);

/* ------------------------------------------------------------ online sync */
async function rpc(name, body) {
  let res;
  try {
    res = await fetch(`${ONLINE_URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) { throw new Error("No internet. Sales are kept on this phone and sent later."); }
  const text = await res.text();
  if (!res.ok) {
    let msg = "";
    try { msg = JSON.parse(text).message || ""; } catch (e) { /* not JSON */ }
    if (msg.includes("removed from the shop")) forgetShop(msg, true);
    else if (msg.includes("Unknown device")) forgetShop(msg, false);
    if (text.includes("Wrong sync code")) throw new Error("Wrong sync code. Use the same code as on the shop PC.");
    if (text.includes("at least 8")) throw new Error("The sync code must be at least 8 characters.");
    if (msg && !/[{}]|violates|syntax|function/i.test(msg)) throw new Error(msg);
    throw new Error(`Sync failed (${res.status}). Try again later.`);
  }
  return text ? JSON.parse(text) : null;
}
const phoneName = () => S.name || `Phone ${S.device.slice(0, 4)}`;
const ownerToken = () => (S.session && S.session.expires_at > new Date().toISOString() ? S.session.token : null);
// A staff member's server sign-in (not the owner's): lets this phone send website-order, booking and chat changes.
const staffToken = () => (S.staffSession && S.staffSession.expires_at > new Date().toISOString() ? S.staffSession.token : null);
const syncToken = () => ownerToken() || staffToken();
// This phone was removed by the owner (or the shop doesn't know it): forget the shop. A removed phone also
// forgets its copy of the shop's records.
function forgetShop(msg, wipe) {
  S.key = ""; S.code = ""; S.session = null; S.staffSession = null; S.cursor = 0; S.joinError = msg;
  if (wipe) { S.records = {}; S.outbox = []; }
  save();
  user = null;
}
// Phones from before device keys still have the shared sync code: swap it for this phone's own key, once.
async function ensureKey() {
  if (S.key || !S.code) return;
  try {
    S.key = await rpc("device_register_with_code", { p_code: S.code, p_name: phoneName(), p_kind: "phone" });
  } catch (e) {
    if (/switched off|Wrong sync code/.test(e.message)) { S.code = ""; S.joinError = e.message; save(); }
    throw e;
  }
  S.code = ""; S.cursor = 0; save();
}
// The shop-auth function: sign-in, the WhatsApp code step and (owner only) the shop WhatsApp number.
async function authCall(path, body, offlineMsg = "No internet. Connect and try again.", timeoutMs = 30000) {
  let res;
  try {
    res = await fetch(`${ONLINE_URL}/functions/v1/shop-auth/${path}`, {
      method: "POST",
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ device_key: S.key, ...body }),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (e) { const err = new Error(offlineMsg); err.offline = true; throw err; }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (/removed from the shop/.test(out.error || "")) forgetShop(out.error, true);
    const err = new Error(out.error || `Sign-in failed (${res.status}). Try again.`);
    err.status = res.status;
    throw err;
  }
  return out;
}
// Step two of sign-in. Returns a session ({token, ...}) or, while WhatsApp codes are on, {need_code, challenge,
// sent_to}: the server checked the PIN and sent a code to the shop WhatsApp number.
const serverSignIn = (staffUid, pin, offlineMsg = "The owner's sign-in needs internet. Connect and try again.") =>
  authCall("signin", { staff_uid: staffUid, pin, wa_code: true }, offlineMsg);
// Whether the owner turned on WhatsApp sign-in codes. Kept on the phone so a staff sign-in with no internet
// knows it can't skip the code.
async function refreshWaStatus(timeoutMs = 8000) {
  if (!S.key) return;
  try {
    const out = await authCall("status", {}, "offline", timeoutMs);
    if (!!out.wa_code_on !== !!S.waOn) { S.waOn = !!out.wa_code_on; save(); }
  } catch (e) { /* keep what we knew */ }
}

// A phone with no internet locks someone out by itself after 5 wrong PINs. It tells the owner (WhatsApp, through
// shop-auth) the next time it is online. Reports older than a day are dropped.
async function sendLockReports() {
  if (!S.key || !(S.lockReports || []).length) return;
  S.lockReports = S.lockReports.filter(r => r.at > new Date(Date.now() - 24 * 3600000).toISOString());
  for (const r of S.lockReports.slice()) {
    try { await authCall("lock-report", { staff_uid: r.uid, at: r.at }, "offline", 15000); }
    catch (e) { if (e.offline || e.status >= 500 || e.status === 429) break; } // try again at the next sync
    S.lockReports = S.lockReports.filter(x => !(x.uid === r.uid && x.at === r.at));
  }
  save();
}

let syncing = null;
function syncNow() {
  if (!S.key && !S.code) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      await ensureKey();
      let after = Math.max(0, S.cursor - 100), cursor = S.cursor, got = 0;
      for (;;) {
        const rows = await rpc("sync_pull", { p_key: S.key, p_after: after, p_limit: 500 }) || [];
        if (!rows.length) break;
        got += mergeAll(rows);
        after = Math.max(...rows.map(r => r.seq));
        cursor = Math.max(cursor, after);
        if (rows.length < 500) break;
      }
      S.cursor = cursor;
      await refreshWaStatus();
      await sendLockReports();
      const sending = S.outbox.slice(), held = new Set();
      const keyOf = r => r.kind + ":" + r.uid + ":" + r.updated_at;
      for (let i = 0; i < sending.length; i += 200) {
        const out = await rpc("sync_push", { p_key: S.key, p_session: syncToken(), p_records: sending.slice(i, i + 200) }) || {};
        for (const h of out.held || []) held.add(keyOf(h)); // these wait for a sign-in with internet on (owner changes: the owner's)
      }
      const sent = new Set(sending.map(keyOf));
      S.outbox = S.outbox.filter(r => !sent.has(keyOf(r)) || held.has(keyOf(r)));
      S.held = held.size;
      prune();
      S.lastSync = `Synced at ${localStamp().slice(11, 16)}`;
      S.syncError = "";
      save();
      return got;
    } catch (e) {
      S.syncError = e.message;
      save();
      throw e;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}
function prune() { // phones only keep recent sales; the PC and the online database keep everything
  const cutoff = localStamp(new Date(Date.now() - KEEP_SALES_DAYS * 864e5));
  const waiting = new Set(S.outbox.map(r => r.uid));
  for (const [k, r] of Object.entries(S.records)) {
    if (r.kind === "sale" && r.data.created_at < cutoff && !waiting.has(r.uid)) delete S.records[k];
  }
}
function backgroundSync() {
  const done = () => {
    // don't redraw under someone's fingers: typing, or a payment or receipt open
    const busy = document.activeElement && document.activeElement.tagName === "INPUT" || document.querySelector(".sheet-bg");
    if (busy) renderSyncLine(); else render();
  };
  syncNow().then(done, done);
}

/* ------------------------------------------------------------ PIN check (same as the PC app) */
async function pinMatches(pin, salt, hash) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bytes = new Uint8Array(salt.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes, iterations: 120000 }, key, 256);
  const hex = Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
  return hex === hash;
}

/* ------------------------------------------------------------ ui helpers */
const app = document.getElementById("app");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600);
}
const LOGO = `<img class="logo" src="img/lamat-mark.webp" alt="" width="48" height="48">`;
const ICONS = {
  box: `<path d="M8 20l24-12 24 12-24 12z"/><path d="M8 20v24l24 12V32"/><path d="M56 20v24L32 56"/><path d="M20 14l24 12v8"/>`,
  bag: `<path d="M14 22h36l-3 34H17z"/><path d="M24 26v-6a8 8 0 0 1 16 0v6"/><path d="M14 22l4-6h28l4 6"/>`,
  cup: `<path d="M18 22h28l-4 34H22z"/><path d="M15 22h34v-5H15z"/><path d="M22 17l2-6h16l2 6"/><path d="M20 34h24"/>`,
  food: `<path d="M8 30h48l-5 20H13z"/><path d="M8 30l6-10h36l6 10"/><path d="M20 40h24"/>`,
  pizza: `<path d="M6 32l26-12 26 12-26 12z"/><path d="M6 32v6l26 12 26-12v-6"/><path d="M26 32a6 3 0 1 0 12 0a6 3 0 1 0-12 0"/>`,
  gift: `<path d="M12 28h40v26H12z"/><path d="M9 20h46v8H9z"/><path d="M32 20v34"/><path d="M32 20c-4-10-16-9-12-2 2 3 8 2 12 2zm0 0c4-10 16-9 12-2-2 3-8 2-12 2z"/>`,
  tape: `<circle cx="28" cy="32" r="18"/><circle cx="28" cy="32" r="7"/><path d="M46 32h12v8H40"/>`,
  tag: `<path d="M10 14h22l22 22-18 18-26-26z"/><circle cx="21" cy="25" r="4"/>`,
  wrap: `<path d="M10 16h36v32H10z"/><path d="M46 16a6 6 0 0 1 0 12"/><path d="M46 28v20"/><path d="M18 26l8 8M28 26l8 8M18 36l8 8"/>`,
};
function iconFor(name, category) {
  const t = `${name} ${category || ""}`.toLowerCase();
  const pick = [["pizza", /pizza/], ["cup", /cup|lid|straw|bottle/], ["food", /food|takeaway|take-away|container|bowl|plate|clamshell|\bpacks?\b/],
    ["gift", /gift|cake|ribbon/], ["tape", /tape/], ["tag", /label|sticker|tag/], ["wrap", /wrap|roll|foil|film|paper sheet|tissue/],
    ["bag", /bag|sack|pouch/], ["box", /box|carton|case/]].find(([, re]) => re.test(t));
  return `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[pick ? pick[0] : "box"]}</svg>`;
}
const initial = n => esc(String(n || "?").trim().charAt(0).toUpperCase() || "?");
const icon = (d, w = 1.8) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const IC_BACK = icon("M15 5l-7 7 7 7", 2), IC_GO = icon("M9 6l6 6-6 6");
const IC_HIDE = icon("M4 4l16 16M9.5 5.8A10 10 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.7A16 16 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.5 9.5 0 0 0 4-.9M10 10.2a2.7 2.7 0 0 0 3.8 3.8");
const IC_SHOW = icon("M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.3a2.7 2.7 0 1 0 .01 0");
const TICK = `<svg class="tick" viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="28"/><path d="M17.5 29l7.5 7.5L39 21.5"/></svg>`;
// "GHS 1,845.00" with the currency and pesewas set smaller, for the main figure on a screen.
function bigMoney(text) {
  const m = String(text).match(/^(\S+) (.*?)(\.\d\d)?$/);
  return m ? `<span class="money"><small>${m[1]}</small>${m[2]}${m[3] ? `<small>${m[3]}</small>` : ""}</span>` : esc(text);
}
// The Hide button on Today covers the shop's figures, for when customers can see the screen. Kept on this phone.
const HIDE_KEY = "shopsales.hide.v1";
const amountsHidden = () => localStorage.getItem(HIDE_KEY) === "1";
const amt = c => amountsHidden() ? `${CURRENCY} •••` : moneyNice(c);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// A small product photo, with the drawn icon behind it for products that have none.
function thumb(uid, name, cls = "") {
  const p = S.records["product:" + uid], u = p ? photoUrl(p.data.image) : "";
  return `<span class="th ${cls}">${iconFor(p ? p.data.name : name || "", p ? p.data.category : "")}${u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</span>`;
}
const itemsLine = items => { const l = items || []; return l.length ? `${l[0].name} × ${l[0].quantity}${l.length > 1 ? ` and ${l.length - 1} more` : ""}` : ""; };
const ICON_PAY = {
  Cash: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`,
  MoMo: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 18h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  Card: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.5 9.5h19M6 15h4" stroke="currentColor" stroke-width="1.8"/></svg>`,
};


let view = { screen: null, tab: "sell", search: "", category: "", cartOpen: false, signName: "", pin: "" };
let user = null;          // signed-in staff record
let cart = [];            // [{uid, name, price (cents), qty}]; a sized product's name is "Product (Size)"
let ringing = null;       // the website order being rung up, if any

function signOut(note = "") {
  for (const tok of [ownerToken(), staffToken()]) if (tok) rpc("sign_out", { p_key: S.key, p_session: tok }).catch(() => {});
  S.session = null; S.staffSession = null; save();
  document.querySelectorAll(".sheet-bg").forEach(x => x.remove());
  user = null; cart = []; ringing = null; view.pin = ""; view.code = null;
  if (note) renderSignIn(note); else render();
}
// Signs the person out after 5 minutes without a tap, click or key press, so nobody can use someone else's
// sign-in on a phone or till left open. Also checked when the app comes back from the background.
const IDLE_MS = 5 * 60 * 1000;
let lastActive = Date.now();
["pointerdown", "keydown", "touchstart", "wheel"].forEach(ev => addEventListener(ev, () => { lastActive = Date.now(); }, { passive: true, capture: true }));
const idleCheck = () => { if (user && Date.now() - lastActive >= IDLE_MS) signOut("Signed out after 5 minutes without use. Sign in again to continue."); };
setInterval(idleCheck, 10000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) idleCheck(); });
addEventListener("pageshow", idleCheck);
function render() {
  if ((!S.key && !S.code) || !staffList().length) return renderJoin();
  if (!user) return view.code ? renderCode() : renderSignIn();
  return renderMain();
}

/* ------------------------------------------------------------ join */
function renderJoin(err = "") {
  err = err || S.joinError || "";
  const connected = (S.key || S.code) && !staffList().length;
  app.innerHTML = `<div class="card">${LOGO}<h1>Shop Sales</h1>
    <p class="muted">Connect this phone to your shop. The owner makes a join code on the shop PC (Settings, then Devices) or in this app (Today, then Devices). A code works once, for 30 minutes.</p>
    <label for="code">Join code</label><input id="code" autocomplete="off" autocapitalize="characters" placeholder="ABCDE-FGHJK">
    <label for="pname">Name for this phone</label><input id="pname" autocomplete="off" maxlength="40" value="${esc(S.name || "")}" placeholder="e.g. Ama's phone">
    <p class="error">${esc(err || (connected ? "Connected, but no shop was found yet. Make sure the PC has synced online." : ""))}</p>
    <button class="btn pink wide" id="join">Connect</button></div>`;
  const go = async () => {
    const raw = document.getElementById("code").value.trim();
    const compact = raw.replace(/[^A-Za-z0-9]/g, "");
    S.name = document.getElementById("pname").value.trim().slice(0, 40);
    S.joinError = "";
    if (compact.length < 8) return renderJoin("Type the join code from the owner, like ABCDE-FGHJK.");
    const b = document.getElementById("join"); b.disabled = true; b.textContent = "Connecting…";
    try {
      let joined = false, joinErr = "";
      if (compact.length === 10) {
        const out = await rpc("device_join", { p_join_code: raw, p_name: phoneName(), p_kind: "phone" });
        if (out && out.key) { S.key = out.key; joined = true; } else joinErr = (out && out.error) || "That code didn't work.";
      }
      if (!joined) { // the old shared sync code still works until the owner switches it off
        S.code = raw; save();
        try { await ensureKey(); } catch (e) { S.code = ""; save(); return renderJoin(joinErr || e.message); }
      }
      S.cursor = 0; save();
      await syncNow(); render();
    } catch (e) { renderJoin(e.message); }
  };
  document.getElementById("join").onclick = go;
  document.getElementById("code").onkeydown = e => { if (e.key === "Enter") go(); };
}

/* ------------------------------------------------------------ sign in */
function renderSignIn(err = "") {
  const people = staffList();
  if (!people.some(p => p.data.name === view.signName)) view.signName = people.length === 1 ? people[0].data.name : "";
  const cur = people.find(p => p.data.name === view.signName);
  const hasBio = !!(cur && S.bio && S.bio[cur.uid] && bioOK());
  app.innerHTML = `<div class="signin"><div class="brandband"><div class="logoband"><img src="img/lamat-logo.webp" alt="LAMAT Boxes and Decor" width="800" height="628"></div><h1>${esc(setting("shop_name", "My Shop"))}</h1><p>Staff sign in</p></div>
    <div class="card"><h2 class="who-q">Who's selling?</h2>
    <div class="names">${people.map(p => `<button data-n="${esc(p.data.name)}" class="${p.data.name === view.signName ? "on" : ""}"><i>${initial(p.data.name)}</i>${esc(p.data.name)}</button>`).join("")}</div>
    <div class="pin-dots" aria-label="PIN">${Array.from({ length: Math.max(4, view.pin.length) }, (_, i) => `<span class="${i < view.pin.length ? "on" : ""}"></span>`).join("")}</div><p class="error">${esc(err)}</p>
    <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-k="${n}">${n}</button>`).join("")}
      <button data-k="del">⌫</button><button data-k="0">0</button><button class="go" data-k="go">Sign in</button></div>
    ${hasBio ? `<button class="btn ghost wide bio-go" id="bio-go"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 11v4M8.5 8.6A4.5 4.5 0 0 1 16.5 11v2.5c0 2.3-.6 4.4-1.6 6.2M7.5 12.5v1a9 9 0 0 1-1.3 4.7M12 15c0 2.6-.6 4.6-1.6 6M5 9.5A7.5 7.5 0 0 1 19 8.6M3.5 6.6A10 10 0 0 1 20.6 5.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>Sign in with ${bioName()}</button>
      <button class="linkish" id="bio-off">Turn off ${bioName()} for ${esc(view.signName)} on this device</button>` : ""}
    <p class="muted" style="margin-top:16px">${esc(S.lastSync || "")}</p></div></div>`;
  app.querySelectorAll(".names button").forEach(b => (b.onclick = () => {
    view.signName = b.dataset.n; view.pin = ""; renderSignIn();
    const r = people.find(p => p.data.name === b.dataset.n); // tapping your name brings up the fingerprint / face check straight away
    if (r && S.bio && S.bio[r.uid] && bioOK()) bioSignIn(r);
  }));
  app.querySelectorAll(".keypad button").forEach(b => (b.onclick = async () => {
    const k = b.dataset.k;
    if (k === "del") view.pin = view.pin.slice(0, -1);
    else if (k !== "go") { if (view.pin.length < 8) view.pin += k; }
    else {
      if (!view.signName) return renderSignIn("Tap your name first.");
      const rec = people.find(p => p.data.name === view.signName);
      b.disabled = true;
      const pin = view.pin;
      view.pin = "";
      if (!rec || pin.length < 4) return renderSignIn("Name or PIN is wrong.");
      const err = await checkPin(rec, pin);
      if (err && err.need_code) return startCode(rec, pin, err, false);
      if (err !== null) return err === false ? render() : renderSignIn(err);
      return finishSignIn(rec, pin);
    }
    renderSignIn();
  }));
  const bioBtn = document.getElementById("bio-go");
  if (bioBtn) bioBtn.onclick = () => bioSignIn(people.find(p => p.data.name === view.signName));
  const bioOff = document.getElementById("bio-off");
  if (bioOff) bioOff.onclick = () => { const r = people.find(p => p.data.name === view.signName); bioForget(r.uid); renderSignIn(); toast("Fingerprint / face sign-in turned off for " + r.data.name + " on this device."); };
}
// Checks a PIN the same way for typed PINs and fingerprint / face sign-in. Returns null when it is right,
// an error message when it is wrong, false when the phone was removed from the shop, or {need_code, ...}
// when the PIN was right and a WhatsApp code was sent (see startCode).
async function checkPin(rec, pin) {
  if (rec.data.role !== "owner" && S.key) await refreshWaStatus(5000);
  if (rec.data.role === "owner" || (S.waOn && S.key)) { // checked on the server, which locks people out after wrong PINs
    try {
      const out = await serverSignIn(rec.uid, pin, rec.data.role === "owner" ? undefined : "Sign-in needs internet while WhatsApp sign-in codes are on. Connect and try again.");
      if (out.need_code) return out;
      keepSession(rec, out);
      return null;
    } catch (e) { return S.key ? e.message : false; }
  }
  // Staff, codes off: with internet the PIN is checked on the server too, so this phone gets a staff session and can
  // send website-order, booking and chat changes. With no internet (or a server problem) it is checked here instead.
  if (S.key && navigator.onLine) {
    try {
      const out = await serverSignIn(rec.uid, pin, "offline");
      if (out.need_code) return out;
      keepSession(rec, out);
      return null;
    } catch (e) {
      if (!S.key) return false;
      if (!(e.offline || e.status >= 500)) return e.message;
    }
  }
  const fails = (S.pinFails = S.pinFails || {})[rec.uid] = (S.pinFails[rec.uid] || []).filter(t => t > Date.now() - 15 * 60000);
  if (fails.length >= 5) { save(); return "Too many wrong PINs. Wait 15 minutes, then try again."; }
  if (!(await pinMatches(pin, rec.data.pin_salt, rec.data.pin_hash))) {
    fails.push(Date.now());
    if (fails.length === 5) { (S.lockReports = S.lockReports || []).push({ uid: rec.uid, at: new Date().toISOString() }); setTimeout(() => sendLockReports().catch(() => {}), 0); }
    save(); return "Name or PIN is wrong.";
  }
  delete S.pinFails[rec.uid]; save();
  return null;
}
function keepSession(rec, out) {
  if (S.pinFails && S.pinFails[rec.uid]) delete S.pinFails[rec.uid]; // the server said yes: this phone's own count starts again
  if (rec.data.role !== "owner") { S.staffSession = { token: out.token, expires_at: out.expires_at, uid: rec.uid }; save(); return; }
  ownerSession(rec, out);
}
function ownerSession(rec, out) {
  S.session = { token: out.token, expires_at: out.expires_at, uid: rec.uid }; save();
  if (out.short_pin) setTimeout(() => toast("Tip: change your PIN to 6 digits on the shop PC (Settings, Staff)."), 900);
}

/* ------------------------------------------------------------ WhatsApp sign-in code (step three)
   After the device key and PIN, the server sends a 6-digit code to the shop WhatsApp number. The PIN is kept in
   memory only while this screen is up, so "Send a new code" can ask again; it is never saved. */
function startCode(rec, pin, info, fromBio) {
  view.code = { rec, pin, info, fromBio, typed: "", err: "" };
  if (info.short_pin && rec.data.role === "owner") setTimeout(() => toast("Tip: change your PIN to 6 digits on the shop PC (Settings, Staff)."), 900);
  renderCode();
}
function renderCode() {
  const c = view.code;
  if (!c) return renderSignIn();
  app.innerHTML = `<div class="signin"><div class="brandband"><div class="logoband"><img src="img/lamat-logo.webp" alt="LAMAT Boxes and Decor" width="800" height="628"></div><h1>${esc(setting("shop_name", "My Shop"))}</h1><p>Staff sign in</p></div>
    <div class="card"><h2 class="who-q">WhatsApp code for ${esc(c.rec.data.name)}</h2>
    <p class="muted">We sent a 6-digit code to the shop WhatsApp number ending ${esc(String(c.info.sent_to || "").replace("…", ""))}. Type it here. It works for 5 minutes.</p>
    <div class="pin-dots code-dots" aria-label="Code">${Array.from({ length: 6 }, (_, i) => `<span class="${i < c.typed.length ? "on" : ""}"></span>`).join("")}</div><p class="error">${esc(c.err)}</p>
    <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-k="${n}">${n}</button>`).join("")}
      <button data-k="del">⌫</button><button data-k="0">0</button><button class="go" data-k="go">Check</button></div>
    <div class="row2" style="margin-top:14px"><button class="btn ghost" id="code-back">Back</button><button class="btn ghost" id="code-new">Send a new code</button></div></div></div>`;
  app.querySelectorAll(".keypad button").forEach(b => (b.onclick = async () => {
    const k = b.dataset.k;
    if (k === "del") c.typed = c.typed.slice(0, -1);
    else if (k !== "go") { if (c.typed.length < 6) c.typed += k; }
    if (k === "go" || (k !== "del" && c.typed.length === 6)) return checkCode();
    c.err = ""; renderCode();
  }));
  document.getElementById("code-back").onclick = () => { view.code = null; renderSignIn(); };
  document.getElementById("code-new").onclick = async e => {
    e.target.disabled = true; e.target.textContent = "Sending…";
    try {
      const out = await serverSignIn(c.rec.uid, c.pin, "No internet. Connect and try again.");
      if (!out.need_code) { // the owner turned codes off meanwhile
        view.code = null;
        keepSession(c.rec, out);
        return finishSignIn(c.rec, c.fromBio ? "" : c.pin);
      }
      c.info = out; c.typed = ""; c.err = ""; toast("New code sent. Use the newest one.");
    } catch (err) {
      if (/PIN is wrong|removed from the shop|Unknown device/.test(err.message)) { view.code = null; return S.key ? renderSignIn(err.message) : render(); }
      c.err = err.message;
    }
    renderCode();
  };
}
async function checkCode() {
  const c = view.code;
  if (!c) return;
  if (c.typed.length !== 6) { c.err = "Type all 6 digits."; return renderCode(); }
  const code = c.typed;
  c.typed = ""; c.err = "Checking…"; renderCode();
  try {
    const out = await authCall("verify", { challenge: c.info.challenge, code });
    if (view.code !== c) return;
    view.code = null;
    keepSession(c.rec, out);
    finishSignIn(c.rec, c.fromBio ? "" : c.pin);
  } catch (e) {
    if (view.code !== c) return;
    if (!S.key) { view.code = null; return render(); }
    c.err = e.message; renderCode();
  }
}
function finishSignIn(rec, pin) {
  user = rec; cart = []; Object.assign(view, { tab: "sell", order: "", booking: "", chat: "", day: "", cartOpen: false });
  if (S.outbox.length) backgroundSync(); // send changes that were waiting for a sign-in
  render();
  if (pin) bioOffer(rec, pin);
  if (rec.data.role === "owner") setTimeout(tidyPhotos, 4000);
}

/* ------------------------------------------------------------ fingerprint / Face ID sign-in
   Uses the phone's or laptop's own screen lock (fingerprint, face, Windows Hello) through a passkey made for
   this device only. The person's PIN is kept on this device, encrypted with a key that only unlocks after the
   fingerprint or face check, and is then checked exactly like a typed PIN (the owner's still on the server). So a
   PIN change on the PC, the 5-minute sign-out and the server lock-out all still apply, and nothing new is stored
   online. Where the device supports the passkey "PRF" feature the key comes from the passkey itself; otherwise it
   is a key the browser keeps and will not export. */
const bioOK = () => !!(window.PublicKeyCredential && crypto.subtle && isSecureContext);
let bioAvail = null;
async function bioAvailable() {
  if (bioAvail !== null) return bioAvail;
  try { bioAvail = bioOK() && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { bioAvail = false; }
  return bioAvail;
}
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const bioName = () => /iPhone|iPad|Mac/.test(navigator.userAgent) ? "Face ID / Touch ID" : /Windows/.test(navigator.userAgent) ? "Windows Hello" : "fingerprint";
function idb(mode, fn) {
  return new Promise((ok, no) => {
    const r = indexedDB.open("shopsales-bio", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("keys");
    r.onerror = () => no(r.error);
    r.onsuccess = () => { const tx = r.result.transaction("keys", mode), q = fn(tx.objectStore("keys")); tx.oncomplete = () => ok(q && q.result); tx.onerror = () => no(tx.error); };
  });
}
async function prfKey(bytes) {
  const base = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode("shopsales pin") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function bioAssert(cid, salt) {
  const cred = await navigator.credentials.get({ publicKey: {
    challenge: rnd(32), userVerification: "required", timeout: 60000,
    allowCredentials: [{ type: "public-key", id: unb64(cid) }],
    extensions: salt ? { prf: { eval: { first: unb64(salt) } } } : {},
  } });
  const prf = cred.getClientExtensionResults().prf;
  return prf && prf.results && prf.results.first;
}
async function bioEnrol(rec, pin) {
  const salt = rnd(32);
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { name: setting("shop_name", "Shop Sales") },
    user: { id: rnd(16), name: rec.data.name + " · " + setting("shop_name", "Shop Sales"), displayName: rec.data.name },
    challenge: rnd(32), timeout: 60000,
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
    extensions: { prf: { eval: { first: salt } } },
  } });
  const cid = b64(cred.rawId), ext = cred.getClientExtensionResults().prf || {};
  let key, mode = "prf";
  let out = ext.results && ext.results.first;
  if (!out && ext.enabled !== false) { try { out = await bioAssert(cid, b64(salt)); } catch { out = null; } }
  if (out) key = await prfKey(out);
  else {
    mode = "local";
    key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await idb("readwrite", st => st.put(key, rec.uid));
  }
  const iv = rnd(12), ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(pin));
  (S.bio = S.bio || {})[rec.uid] = { cid, salt: mode === "prf" ? b64(salt) : "", iv: b64(iv), ct: b64(ct), mode, hash: rec.data.pin_hash || "" };
  save();
}
function bioForget(uid) {
  if (S.bio && S.bio[uid]) { delete S.bio[uid]; save(); }
  idb("readwrite", st => st.delete(uid)).catch(() => {});
}
async function bioSignIn(rec) {
  if (!rec || !S.bio || !S.bio[rec.uid]) return;
  const b = S.bio[rec.uid];
  let pin;
  try {
    const out = await bioAssert(b.cid, b.mode === "prf" ? b.salt : "");
    const key = b.mode === "prf" ? (out ? await prfKey(out) : null) : await idb("readonly", st => st.get(rec.uid));
    if (!key) throw new Error("nokey");
    pin = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(b.iv) }, key, unb64(b.ct)));
  } catch (e) {
    if (e && (e.name === "NotAllowedError" || e.name === "AbortError")) return renderSignIn("Fingerprint / face check cancelled. Try again or type your PIN.");
    bioForget(rec.uid);
    return renderSignIn("Fingerprint / face sign-in needs setting up again. Type your PIN.");
  }
  const err = await checkPin(rec, pin);
  if (err === false) return render();
  if (err && err.need_code) return startCode(rec, pin, err, true);
  if (err !== null) {
    if (/wrong/i.test(err)) { bioForget(rec.uid); return renderSignIn("Your PIN was changed. Type the new PIN, then turn fingerprint / face sign-in on again."); }
    return renderSignIn(err);
  }
  finishSignIn(rec, "");
}
// After a typed PIN, offers to turn it on (once per person on this device, unless they say yes later).
async function bioOffer(rec, pin) {
  if (!(await bioAvailable())) return;
  const have = S.bio && S.bio[rec.uid];
  if (have && have.hash === (rec.data.pin_hash || "")) return;
  if (have) bioForget(rec.uid);
  if ((S.bioNo = S.bioNo || {})[rec.uid]) return;
  const bg = sheet(`<h2>Sign in faster next time?</h2>
    <p class="muted">Use ${bioName()} on this device instead of typing your PIN. Your PIN still works, and the app still signs you out after 5 minutes.</p>
    <div class="row2"><button class="btn ghost" id="bio-no">Not now</button><button class="btn pink" id="bio-yes">Turn on</button></div>`);
  bg.querySelector("#bio-no").onclick = () => { S.bioNo[rec.uid] = 1; save(); bg.remove(); };
  bg.querySelector("#bio-yes").onclick = async () => {
    try { await bioEnrol(rec, pin); bg.remove(); toast(`Done. Next time tap your name and use ${bioName()}.`); }
    catch (e) { bg.remove(); toast(e && e.name === "NotAllowedError" ? "Not turned on. You can turn it on after your next sign-in." : "This device couldn't set it up. Keep using your PIN."); }
  };
}

/* ------------------------------------------------------------ main */
const IC_OUT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const NAV_IC = {
  plus: icon("M12 5v14M5 12h14", 2.2),
  sell: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2.2l2.3 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9.5" cy="20" r="1.4" fill="currentColor"/><circle cx="17" cy="20" r="1.4" fill="currentColor"/></svg>`,
  orders: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  today: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M21 20H3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  decor: icon("M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM4 10.5h16M8 3.5V8M16 3.5V8"),
  chats: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
};
const WIDE = () => matchMedia("(min-width: 960px)").matches;
matchMedia("(min-width: 960px)").addEventListener("change", () => { if (document.querySelector(".cartbar")) renderCart(); });
function renderMain() {
  // a PIN change or removal on the PC signs this person out
  const fresh = S.records["staff:" + user.uid];
  if (!fresh || !fresh.data.active || fresh.data.pin_hash !== user.data.pin_hash) { user = null; return render(); }
  user = fresh;
  const owner = user.data.role === "owner";
  if (owner && !ownerToken()) { user = null; return renderSignIn("Your owner sign-in ran out after 12 hours. Please sign in again."); }
  const tab = (t, ic, label, n) => `<button data-t="${t}" class="${view.tab === t ? "on" : ""}"${view.tab === t ? ` aria-current="page"` : ""}><span class="ni">${NAV_IC[ic]}${n ? `<b class="count">${n}</b>` : ""}</span><span>${label}</span></button>`;
  const h = pageHead(owner);
  app.innerHTML = `<header class="top"><span class="mark">${LOGO}</span><div class="shop">${esc(setting("shop_name", "My Shop"))}</div>
      <div class="who"><i>${initial(user.data.name)}</i>${esc(user.data.name)}</div><button id="out" aria-label="Sign out">${IC_OUT}</button>
    <nav class="tabs" aria-label="Main">${tab("today", "today", owner ? "Today" : "My sales")}${tab("orders", "orders", "Orders", openOrders().length)}${tab("sell", "plus", "Sell")}${tab("decor", "decor", "Bookings", newBookings().length)}${tab("chats", "chats", "Chats", chatsWaiting().length)}</nav></header>
    <div class="phead${h.back ? " sub" : ""}"${view.tab === "chats" && S.records["chat:" + view.chat] ? " hidden" : ""}>${h.back ? `<button class="iconb" id="hback" aria-label="Back">${IC_BACK}</button>` : ""}<div class="ttl"><h1>${esc(h.title)}</h1>${h.sub ? `<small>${esc(h.sub)}</small>` : ""}</div>
      ${h.side ? `<span class="hside">${esc(h.side)}</span>` : ""}
      ${view.tab === "today" ? `<button class="pillb" id="hide" aria-pressed="${amountsHidden()}">${amountsHidden() ? `${IC_SHOW}Show` : `${IC_HIDE}Hide`}</button>` : ""}
      ${h.back ? "" : `<button class="pillb outb" id="out2" aria-label="Sign out ${esc(user.data.name)}"><i>${initial(user.data.name)}</i>${IC_OUT}</button>`}</div>
    <div class="sync" id="syncline"></div><main id="main"${view.anim && !calm() ? ` class="enter"` : ""}></main>`;
  document.getElementById("out2")?.addEventListener("click", () => signOut());
  document.getElementById("hide")?.addEventListener("click", () => { localStorage.setItem(HIDE_KEY, amountsHidden() ? "0" : "1"); renderMain(); });
  document.getElementById("hback")?.addEventListener("click", () => closeItem());
  document.getElementById("out").onclick = () => signOut();
  app.querySelectorAll("nav.tabs button").forEach(b => (b.onclick = () => {
    Object.assign(view, { tab: b.dataset.t, order: "", booking: "", chat: "", day: "", allSales: false, cartOpen: false, anim: true });
    renderMain(); scrollTo(0, 0);
  }));
  app.dataset.tab = view.tab;
  renderSyncLine();
  if (view.tab === "sell") renderSell(); else if (view.tab === "orders") renderOrders(); else if (view.tab === "decor") renderBookings(); else if (view.tab === "chats") renderChats(); else renderToday();
  view.anim = false;
}
const FULL_DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FULL_MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function fullDate(ymd, year) { const [y, m, d] = String(ymd).slice(0, 10).split("-").map(Number); return y ? `${year ? "" : FULL_DAY[new Date(y, m - 1, d).getDay()] + " "}${d} ${FULL_MON[m - 1]}${year ? " " + y : ""}` : String(ymd); }
// The title at the top of each screen. An open order or booking has a back arrow and its reference instead.
function pageHead(owner) {
  const o = view.tab === "orders" && openRecord("order", "web_order"), b = view.tab === "decor" && openRecord("booking", "booking");
  if (o) return { title: "Website order", back: true, side: o.data.reference };
  if (b) return { title: "Booking", back: true, side: b.data.reference };
  const n = openOrders().length, k = bookings().filter(x => ["new", "confirmed"].includes(x.data.status)).length, c = chatsWaiting().length;
  return { today: { title: owner ? "Today" : "My sales", sub: fullDate(todayStr()) }, sell: { title: "New sale" },
    orders: { title: "Orders", sub: n ? `${n} to hand over` : "Nothing to hand over" }, decor: { title: "Decor and picnics", sub: k ? `${k} coming up` : "Nothing booked yet" },
    chats: { title: "Chats", sub: c ? `${c} waiting for a reply` : "Everyone has been answered" } }[view.tab];
}
const openRecord = (key, kind) => (view[key] && S.records[`${kind}:${view[key]}`]) || null;
// Orders and bookings open on their own page; going back returns to the same place in the list.
function openItem(key, uid) { view.listY = scrollY; view[key] = uid; view.anim = true; renderMain(); scrollTo(0, 0); }
function closeItem() { view.order = view.booking = ""; renderMain(); scrollTo(0, view.listY || 0); }
function renderSyncLine() {
  if (user) chatAlert();
  const el = document.getElementById("syncline");
  if (!el) return;
  const waiting = S.outbox.length ? ` · ${S.outbox.length} change${S.outbox.length > 1 ? "s" : ""} waiting to send${S.held ? " (some wait for a sign-in with internet on)" : ""}` : "";
  el.textContent = (S.syncError ? "Not synced: " + S.syncError : (S.lastSync || "Not synced yet")) + waiting;
  el.className = "sync" + (S.syncError ? " bad" : S.outbox.length ? " wait" : "");
}

// Photos the app uploaded, or ones kept with the website under /img/products/.
const photoUrl = u => typeof u === "string" && (u.startsWith(`${ONLINE_URL}/storage/v1/object/public/product-images/`) || /^https:\/\/lamatboxesanddecor\.com\/img\/products\/[\w-]+\.(jpg|webp)$/.test(u)) ? u : "";

/* ------------------------------------------------------------ sell */
function renderSell() {
  const main = document.getElementById("main");
  const cats = [...new Set(products().map(p => p.data.category).filter(Boolean))].sort();
  const list = products().filter(p => (!view.category || p.data.category === view.category) &&
    p.data.name.toLowerCase().includes(view.search.toLowerCase()));
  const inCart = {};
  for (const l of cart) inCart[l.uid] = (inCart[l.uid] || 0) + l.qty;
  main.innerHTML = `<div class="filters"><input id="search" type="search" placeholder="Search products" value="${esc(view.search)}"><button class="btn ghost delfee" id="delfee" title="Add a delivery fee to this sale">+ Delivery</button></div>
    ${cats.length ? `<div class="chips"><button data-c="" class="${!view.category ? "on" : ""}">All</button>${cats.map(c => `<button data-c="${esc(c)}" class="${view.category === c ? "on" : ""}">${esc(c)}</button>`).join("")}</div>` : ""}
    ${list.length ? `<div class="grid">${list.map(p => `<button class="prod${photoUrl(p.data.image) ? " has-photo" : ""}" data-u="${p.uid}">${photoUrl(p.data.image) ? `<img src="${esc(photoUrl(p.data.image))}" alt="" loading="lazy" onerror="this.parentNode.classList.remove('has-photo');this.remove()">` : `<span class="ic">${iconFor(p.data.name, p.data.category)}</span>`}<span class="pn">${esc(p.data.name)}</span><small>${sizesOf(p).length ? "from " : ""}${moneyNice(toCents(p.data.price))}</small>${inCart[p.uid] ? `<span class="badge">${inCart[p.uid]}</span>` : ""}</button>`).join("")}</div>`
      : `<div class="empty">${products().length ? "No products match." : "No products yet. Add them on the shop PC in Products."}</div>`}`;
  document.getElementById("delfee").onclick = deliveryFeeSheet;
  const s = document.getElementById("search");
  s.oninput = () => { view.search = s.value; const pos = s.selectionStart; renderSell(); const n = document.getElementById("search"); n.focus(); n.setSelectionRange(pos, pos); };
  main.querySelectorAll(".chips button").forEach(b => (b.onclick = () => { view.category = b.dataset.c; renderSell(); }));
  main.querySelectorAll(".prod").forEach(b => (b.onclick = () => {
    const p = S.records["product:" + b.dataset.u];
    const sizes = sizesOf(p);
    if (sizes.length) return sizeSheet(p, sizes);
    addToCart(p.uid, p.data.name, toCents(p.data.price));
  }));
  renderCart();
}
function totals() {
  const sub = cart.reduce((a, l) => a + l.price * BigInt(l.qty), 0n);
  const rate = setting("tax_rate", "10");
  // a website order's delivery fee line is not taxed, same as on the website
  const tax = taxCents(cart.filter(l => l.uid !== "delivery" && l.uid !== "booking").reduce((a, l) => a + l.price * BigInt(l.qty), 0n), rate);
  return { sub, tax, total: sub + tax, rate };
}
function renderCart() {
  let bar = document.querySelector(".cartbar");
  if (!bar) { bar = document.createElement("div"); bar.className = "cartbar"; app.appendChild(bar); }
  const wide = WIDE();
  if (!cart.length) view.cartOpen = false;
  bar.className = "cartbar" + (wide ? "" : !cart.length ? " none" : view.cartOpen ? " open" : " pill");
  if (!cart.length) { bar.innerHTML = `<h3 class="cart-h">Current sale</h3><div class="cart-empty">${NAV_IC.sell}<b>No items yet</b><span class="muted">Tap a product to start a sale</span></div><div class="topay"><small>To pay</small>${bigMoney(moneyNice(0n))}</div>`; return; }
  const t = totals(), items = cart.reduce((a, l) => a + l.qty, 0), count = `${items} item${items > 1 ? "s" : ""}`;
  // Phones show a black bar with the total; tapping it opens the payment page. Wide screens always show the sale on the right.
  if (!wide && !view.cartOpen) {
    bar.innerHTML = `<button id="tog"><span><b>${moneyNice(t.total)}</b><small>${count}</small></span><span>Take payment</span></button>`;
    document.getElementById("tog").onclick = () => { view.cartOpen = true; renderCart(); if (!calm()) bar.classList.add("rise"); };
    return;
  }
  bar.innerHTML = `${wide ? `<h3 class="cart-h">Current sale</h3>` : `<div class="phead sub"><button class="iconb" id="tog" aria-label="Back to products">${IC_BACK}</button><div class="ttl"><h1>Take payment</h1></div></div>`}
    <div class="topay"><small>To pay</small>${bigMoney(moneyNice(t.total))}<small>${count}${t.tax > 0n ? `. Subtotal ${moneyNice(t.sub)}, tax (${esc(t.rate)}%) ${moneyNice(t.tax)}` : ""}</small></div>
    <div class="lines"><div class="cardlist">${cart.map((l, i) => `<div class="line">${thumb(l.uid, l.name)}<div class="nm">${esc(l.name)}<small>${moneyNice(l.price * BigInt(l.qty))}${l.qty > 1 ? ` (${fixed(l.price)} each)` : ""}</small></div>
        <button data-m="${i}" aria-label="One less">−</button><input inputmode="numeric" data-q="${i}" value="${l.qty}" aria-label="How many"><button data-p="${i}" aria-label="One more">+</button></div>`).join("")}</div>
      <div class="lineacts"><button class="linkish" id="cartfee">Add delivery fee</button><button class="linkish" id="clear">Clear the sale</button></div></div>
    <h3 class="paying">How are they paying?</h3>
    <div class="pay">${PAYMENTS.map(m => `<button data-pay="${m}" class="pm-${m.toLowerCase()}${ringing && ringing.data.pay_method === m ? " chosen" : ""}">${ICON_PAY[m] || ""}${m}</button>`).join("")}</div>`;
  const lines = bar.querySelector(".lines");
  lines.scrollTop = view.cartY || 0;
  lines.onscroll = () => { view.cartY = lines.scrollTop; };
  const tog = document.getElementById("tog");
  if (tog) tog.onclick = () => { view.cartOpen = false; renderCart(); };
  document.getElementById("cartfee").onclick = deliveryFeeSheet;
  bar.querySelectorAll("[data-m]").forEach(b => (b.onclick = () => { const l = cart[b.dataset.m]; l.qty--; if (l.qty <= 0) cart.splice(b.dataset.m, 1); renderSell(); }));
  bar.querySelectorAll("[data-p]").forEach(b => (b.onclick = () => { cart[b.dataset.p].qty++; renderSell(); }));
  bar.querySelectorAll("[data-q]").forEach(inp => (inp.onchange = () => {
    const v = inp.value.trim();
    if (!/^\d+$/.test(v)) { toast("Quantity must be a whole number. Use 0 to remove."); return renderCart(); }
    if (+v === 0) cart.splice(inp.dataset.q, 1); else cart[inp.dataset.q].qty = +v;
    renderSell();
  }));
  const clr = document.getElementById("clear");
  if (clr) clr.onclick = () => { if (confirm("Remove everything from this sale?")) { cart = []; ringing = null; renderSell(); } };
  bar.querySelectorAll("[data-pay]").forEach(b => (b.onclick = () => paySheet(b.dataset.pay)));
}

// Sizes from the shop PC: [{name, price}], or [] when the product has one price.
const sizesOf = p => (Array.isArray(p.data.sizes) ? p.data.sizes : []).filter(s => s && s.name && toCents(s.price) !== null);
function addToCart(uid, name, price) {
  const line = cart.find(l => l.uid === uid && l.name === name);
  if (line) line.qty++; else cart.push({ uid, name, price, qty: 1 });
  renderSell();
}
// Delivery fees vary, so staff add the agreed fee to the sale as a "Delivery" line (not taxed).
function deliveryFeeSheet() {
  const dl = ringing && ringing.data.delivery;
  const bg = sheet(`<h2>Delivery fee</h2>${dl ? `<p class="muted" style="margin:0 0 8px">${esc(dl.area ? dl.area + ": " : "")}${esc(dl.address)}</p>` : ""}
    <label>Fee agreed with the customer (${CURRENCY})</label><input id="fee" inputmode="decimal" placeholder="e.g. 25">
    <p class="error" id="ferr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Add to sale</button></div>`);
  const inp = bg.querySelector("#fee"); inp.focus();
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = () => {
    const c = toCents(inp.value);
    if (c === null || c <= 0n) return (bg.querySelector("#ferr").textContent = "Type the fee as a number, like 25.");
    bg.remove();
    const name = dl && dl.area ? `Delivery (${dl.area})` : "Delivery";
    cart = cart.filter(l => l.uid !== "delivery");
    cart.push({ uid: "delivery", name, price: c, qty: 1 });
    view.cartOpen = true;
    renderSell();
  };
}
function sizeSheet(p, sizes) {
  const bg = sheet(`<h2>${esc(p.data.name)}</h2><p class="muted" style="margin:0 0 10px">${/hamper|package/i.test(`${p.data.name} ${p.data.category || ""}`) ? "Tap one" : "Tap a size"}</p>
    <div class="sizes">${sizes.map((s, i) => `<button data-i="${i}"><b>${esc(s.name)}</b><span>${moneyNice(toCents(s.price))}</span></button>`).join("")}</div>
    <button class="btn ghost wide" id="cancel" style="margin-top:12px">Cancel</button>`);
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelectorAll(".sizes button").forEach(b => (b.onclick = () => {
    const s = sizes[+b.dataset.i];
    bg.remove();
    addToCart(p.uid, `${p.data.name} (${s.name})`, toCents(s.price));
  }));
}
// A customer's screenshot of their MoMo payment, kept privately online: the server gives a link that works for 10 minutes.
async function showShot(reference, btn) {
  if (!navigator.onLine) return toast("Connect to the internet to see the screenshot.");
  const was = btn.textContent; btn.disabled = true; btn.textContent = "Opening…";
  let out = {};
  try {
    const res = await fetch(`${ONLINE_URL}/functions/v1/shop-orders/proof`, {
      method: "POST", headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reference, device_key: S.key, session: syncToken() }),
    });
    out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Could not open it (${res.status}).`);
  } catch (e) { btn.disabled = false; btn.textContent = was; return toast(e.message === "Failed to fetch" ? "No internet. Try again." : e.message); }
  btn.disabled = false; btn.textContent = was;
  const bg = sheet(`<h2>Payment screenshot</h2><p class="muted">Order ${esc(reference)}. Check the amount and transaction ID match a payment on the shop's MoMo.</p>
    <img src="${esc(out.url)}" alt="Customer's MoMo payment screenshot" style="width:100%;border-radius:12px;border:1px solid #eee;margin:8px 0">
    <button class="btn pink wide" id="shotok">Close</button>`);
  bg.querySelector("#shotok").onclick = () => bg.remove();
}
function sheet(html) {
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet">${html}</div>`;
  document.body.appendChild(bg);
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
  return bg;
}
function paySheet(method) {
  const t = totals();
  const quick = method === "Cash" ? [...new Set([t.total, ...[1000n, 2000n, 5000n, 10000n, 20000n].filter(c => c > t.total)].map(String))]
    .slice(0, 5).map(BigInt) : [];
  const bg = sheet(`<h2>Paid by ${method}</h2><div class="big">${bigMoney(moneyNice(t.total))}</div>
    ${method === "Cash" ? `<label>Cash given (${CURRENCY})</label><input id="given" inputmode="decimal" placeholder="Leave empty if exact">
      <div class="quick">${quick.map(c => `<button data-c="${c}">${c === t.total ? "Exact" : moneyNice(c)}</button>`).join("")}</div>
      <div class="change" id="chg"></div>`
      : `<label>${method} reference (optional)</label><input id="ref" autocomplete="off">`}
    <p class="error" id="perr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">${method} received</button></div>`);
  const given = bg.querySelector("#given");
  if (ringing && ringing.data.momo && method === "MoMo") bg.querySelector("#ref").value = ringing.data.momo.txid || (ringing.data.momo.proof ? "MoMo screenshot checked" : ringing.data.reference || "");
  const showChange = () => {
    const c = given.value.trim() ? toCents(given.value) : t.total;
    bg.querySelector("#chg").textContent = c === null ? "" : c >= t.total ? "Change: " + moneyNice(c - t.total) : "Not enough cash";
  };
  if (given) {
    given.oninput = showChange; showChange();
    bg.querySelectorAll(".quick button").forEach(b => (b.onclick = () => { given.value = fixed(BigInt(b.dataset.c)); showChange(); }));
  }
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = () => {
    let cashGiven = null, change = null, reference = "";
    if (method === "Cash") {
      const c = given.value.trim() ? toCents(given.value) : t.total;
      if (c === null) return (bg.querySelector("#perr").textContent = "Cash given must be a number, like 50.");
      if (c < t.total) return (bg.querySelector("#perr").textContent = "Cash given is less than the total.");
      cashGiven = c; change = c - t.total;
    } else reference = bg.querySelector("#ref").value.trim();
    if (ringing) {
      const dl = ringing.data.delivery;
      reference = [`Web order ${ringing.data.reference}`, dl ? `${ringing.data.momo ? "Deliver to" : "Delivered to"} ${dl.area ? dl.area + ": " : ""}${dl.address}` : "", reference].filter(Boolean).join(" · ").slice(0, 400);
    }
    const rec = recordSale(method, t, cashGiven, change, reference);
    if (ringing && ringing.data.momo && method === "MoMo") { momoConfirmed(ringing, rec.uid); ringing = null; }
    else if (ringing) { finishOrder(ringing, "collected", rec.uid); ringing = null; }
    bg.remove();
    cart = []; view.cartOpen = false; view.cartY = 0;
    renderMain();
    receiptSheet(rec);
    backgroundSync();
  };
}
function recordSale(method, t, cashGiven, change, reference) {
  const uid = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") :
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const rec = {
    kind: "sale", uid, updated_at: nowUtc(), device: S.device,
    data: {
      created_at: localStamp(), staff_uid: user.uid, staff_name: user.data.name,
      subtotal: fixed(t.sub), tax_rate: String(t.rate), tax: fixed(t.tax), total: fixed(t.total),
      payment: method, cash_given: cashGiven === null ? null : fixed(cashGiven),
      change_given: change === null ? null : fixed(change), reference, voided: 0, void_reason: "",
      items: cart.map(l => ({ product_uid: l.uid, name: l.name, price: fixed(l.price), quantity: l.qty, line_total: fixed(l.price * BigInt(l.qty)) })),
    },
  };
  S.records["sale:" + uid] = rec;
  S.outbox.push(rec);
  save();
  return rec;
}
function receiptText(rec) {
  const d = rec.data, L = [setting("shop_name", "My Shop"), d.created_at.replace("T", " "), `Served by ${d.staff_name}`, "-".repeat(32)];
  for (const i of d.items) { L.push(`${i.quantity} x ${i.name}`); L.push(`   ${moneyNice(toCents(i.price))} each`.padEnd(18) + moneyNice(toCents(i.line_total)).padStart(14)); }
  L.push("-".repeat(32));
  L.push("Subtotal".padEnd(16) + moneyNice(toCents(d.subtotal)).padStart(16));
  L.push(`Tax ${d.tax_rate}%`.padEnd(16) + moneyNice(toCents(d.tax)).padStart(16));
  L.push("TOTAL".padEnd(16) + moneyNice(toCents(d.total)).padStart(16));
  L.push(`Paid by ${d.payment}`);
  if (d.cash_given) { L.push("Cash given".padEnd(16) + moneyNice(toCents(d.cash_given)).padStart(16)); L.push("Change".padEnd(16) + moneyNice(toCents(d.change_given)).padStart(16)); }
  if (d.reference) L.push(`Reference: ${d.reference}`);
  if (d.voided) L.push(`UNDONE: ${d.void_reason}`);
  return L.join("\n");
}
// The receipt on screen, shaped like a till ticket. "sub" is the line under the title.
const ticketRow = (k, v) => `<div class="sale"><span>${k}</span><b>${v}</b></div>`;
const ticket = (head, left, total, note, rows) => `<div class="ticket">${head}
    <div class="tk-top"><span><small>${left[0]}</small><b>${esc(left[1])}</b></span><span><small>Total</small><b class="tk-total">${total}</b></span></div>
    <div class="tk-note"><b>${esc(note[0])}</b><span>${esc(note[1])}</span></div>${rows}</div>`;
function saleTicket(rec, title, sub) {
  const d = rec.data, m = c => moneyNice(toCents(c));
  const head = d.voided ? `<h2>Sale undone</h2><p class="muted">${esc(d.void_reason || "This sale does not count.")}</p>` : `${TICK}<h2>${title}</h2><p class="muted">${sub}</p>`;
  return ticket(head, ["Date", `${fullDate(d.created_at, true)}, ${d.created_at.slice(11, 16)}`], m(d.total), [d.payment, `Sold by ${d.staff_name}`],
    d.items.map(i => ticketRow(`${i.quantity} × ${esc(i.name)}`, m(i.line_total))).join("") +
    (toCents(d.tax) > 0n ? ticketRow("Subtotal", m(d.subtotal)) + ticketRow(`Tax ${esc(d.tax_rate)}%`, m(d.tax)) : "") +
    (d.cash_given ? ticketRow("Cash given", m(d.cash_given)) + ticketRow("Change", m(d.change_given)) : "") +
    (d.reference ? `<p class="tk-ref">${esc(d.reference)}</p>` : ""));
}
function ticketSheet(html, buttons) {
  const bg = sheet(`${html}<div class="tk-acts">${buttons}</div>`);
  bg.classList.add("tk");
  document.getElementById("toast").hidden = true;
  return bg;
}
function receiptSheet(rec, past) {
  const d = rec.data, change = d.change_given && toCents(d.change_given) > 0n;
  const bg = ticketSheet(`${change && !past ? `<div class="change">Give change<b>${moneyNice(toCents(d.change_given))}</b></div>` : ""}${saleTicket(rec, "Payment received", past ? "Saved sale" : "The sale is saved")}`,
    `<button class="btn pink wide" id="next">${past ? "Close" : "Next customer"}</button>${navigator.share ? `<button class="btn plain wide" id="share">Share receipt</button>` : ""}`);
  bg.querySelector("#next").onclick = () => bg.remove();
  const sh = bg.querySelector("#share");
  if (sh) sh.onclick = () => navigator.share({ text: receiptText(rec) }).catch(() => {});
}
// Shown when an order that was already paid is handed to the customer: the sale itself was recorded earlier.
function handedSheet(o) {
  const d = o.data, name = (d.customer || {}).name || "The customer";
  const bg = ticketSheet(ticket(`${TICK}<h2>${d.delivery ? "Order delivered" : "Order handed over"}</h2><p class="muted">${esc(name)}'s order is finished</p>`,
    ["Order", d.reference], moneyNice(toCents(d.total)), ["Already paid", d.momo ? "MoMo" : d.payment || "Online"],
    (d.items || []).map(i => ticketRow(`${i.quantity} × ${esc(i.name)}`, moneyNice(toCents(i.line_total)))).join("")), `<button class="btn pink wide" id="next">Back to orders</button>`);
  bg.querySelector("#next").onclick = () => bg.remove();
}

/* ------------------------------------------------------------ today */
/* ------------------------------------------------------------ website orders */
// A website MoMo transfer was checked and has arrived: the sale is recorded now, and the order stays
// open as paid so staff tap "Handed over" or "Delivered" later.
function momoConfirmed(o, saleUid) {
  const rec = {
    kind: "web_order", uid: o.uid, updated_at: nowUtc(), device: S.device,
    data: { ...o.data, paid: true, payment: "MoMo", sale_uid: saleUid, confirmed_by: user.data.name, confirmed_at: localStamp() },
  };
  S.records["web_order:" + o.uid] = rec;
  S.outbox.push(rec);
  save();
}
function finishOrder(o, status, saleUid = "") {
  const rec = {
    kind: "web_order", uid: o.uid, updated_at: nowUtc(), device: S.device,
    data: { ...o.data, status, handled_by: user.data.name, handled_at: localStamp(), sale_uid: saleUid },
  };
  S.records["web_order:" + o.uid] = rec;
  S.outbox.push(rec);
  save();
}
/* WhatsApp updates to the customer. The shop's alert bot can only message people who signed up to it, so
   staff send these from their own WhatsApp: one tap opens a chat with the customer and the message filled in.
   Each update sent is remembered on the order (data.updates: [{what, by, at}]) so nobody sends it twice. */
const SITE_URL = "https://lamatboxesanddecor.com";
const intlPhone = n => { const d = String(n || "").replace(/\D/g, ""); return d.startsWith("0") ? "233" + d.slice(1) : d; };
function updateChoices(d) {
  if (d.status === "cancelled") return [];
  if (d.status === "collected") return [["thanks", "Thank you"]];
  return [["confirmed", "Order confirmed"], d.delivery ? ["out", "Out for delivery"] : ["ready", "Ready for pickup"]];
}
function updateText(d, what) {
  const c = d.customer || {}, first = String(c.name || "").trim().split(/\s+/)[0] || "there";
  const shop = setting("shop_name", "Lamat Boxes and Decor"), total = `GHS ${d.total}`, owe = !d.paid;
  const hi = `Hello ${first}, this is ${shop}.`;
  return {
    confirmed: `${hi} Your order ${d.reference} is confirmed and we're preparing it now.${owe ? ` Total: ${total}${d.delivery && d.delivery.mode === "rider" ? " plus delivery" : ""}.` : " Payment received, thank you."} We'll message you again when it's ${d.delivery ? "on its way" : "ready"}.`,
    ready: `${hi} Good news: your order ${d.reference} is ready for pickup.${owe ? ` Amount to pay: ${total} (cash, MoMo or card).` : ""} Please show your order number when you come. See you soon!`,
    out: `${hi} Your order ${d.reference} is on its way to you. Our rider will call you when they're close.${owe ? ` Please have ${total}${d.delivery && d.delivery.mode === "rider" ? " plus the delivery fee" : ""} ready (cash, MoMo or card).` : ""}`,
    thanks: `${hi} Thank you for your order ${d.reference}! We hope you love it. You can rate your items on our website under "My orders": ${SITE_URL}`,
  }[what];
}
function markUpdate(o, what) {
  const rec = { kind: "web_order", uid: o.uid, updated_at: nowUtc(), device: S.device,
    data: { ...o.data, updates: [...(o.data.updates || []), { what, by: user.data.name, at: localStamp() }] } };
  S.records["web_order:" + o.uid] = rec;
  S.outbox.push(rec);
  save();
}
function updatesHtml(o) {
  const d = o.data, sent = d.updates || [], ch = updateChoices(d);
  if (!ch.length || !(d.customer || {}).phone) return "";
  const done = w => sent.find(u => u.what === w);
  return `<div class="owa"><span class="owa-t">WhatsApp the customer</span><div class="owa-b">${ch.map(([w, t]) => { const u = done(w);
    return `<button class="btn ${u ? "ghost" : "wa"} sm" data-wa="${o.uid}" data-what="${w}">${u ? "✓ " : ""}${t}</button>`; }).join("")}</div>
    ${sent.length ? `<small class="muted">${sent.map(u => `${esc(({ confirmed: "Confirmed", ready: "Ready", out: "Out for delivery", thanks: "Thank you" })[u.what] || u.what)} sent by ${esc(u.by)} ${esc(String(u.at).slice(11, 16))}`).join(" · ")}</small>` : ""}</div>`;
}

// How an order stands, in a few words with a coloured dot.
function orderChip(d) {
  const [tone, text] = d.status === "cancelled" ? ["gone", "Cancelled"] : d.status !== "new" ? ["gone", d.delivery ? "Delivered" : "Collected"]
    : d.paid ? ["paid", d.momo ? "MoMo received" : "Paid online" + (d.payment ? `, ${d.payment}` : "")]
    : d.momo ? ["momo", "MoMo sent: check it"] : ["due", (d.delivery ? "Pay on delivery" : "Pay at the shop") + (PAYMENTS.includes(d.pay_method) ? `, ${d.pay_method}` : "")];
  return `<span class="chip ${tone}">${esc(text)}</span>`;
}
// A large photo at the top of an order: its first product that has one.
function heroPhoto(items) {
  const u = (items || []).map(i => S.records["product:" + i.product_uid]).map(p => p && photoUrl(p.data.image)).find(Boolean);
  return u ? `<img class="hero-img" src="${esc(u)}" alt="" onerror="this.remove()">` : "";
}
function renderOrders() {
  document.querySelector(".cartbar")?.remove();
  const open = openOrders();
  const done = webOrders().filter(o => o.data.status !== "new").slice(0, 15);
  const card = o => {
    const d = o.data, c = d.customer || {};
    return `${heroPhoto(d.items)}<div class="panel order"><div class="muted">For ${esc(c.name)}</div><div class="obig">${bigMoney(moneyNice(toCents(d.total)))}</div>
      <div class="muted">Ordered ${esc(String(d.created_at).slice(0, 10) === todayStr() ? "Today " + String(d.created_at).slice(11, 16) : String(d.created_at).replace("T", " ").slice(0, 16))} · <a href="tel:${esc(c.phone)}">${esc(c.phone)}</a></div>
      ${d.delivery ? `<div class="odel"><span class="chip del">Delivery${d.delivery.area ? " · " + esc(d.delivery.area) : ""}</span><div>${addrHtml(d.delivery.address)}</div>${d.delivery.mode === "rider" ? `<small class="muted">Delivery fee not included. Agree it by phone, then tap Add delivery fee when taking payment.</small>` : ""}</div>` : ""}
      ${c.note ? `<div class="onote">“${esc(c.note)}”</div>` : ""}
      ${(d.items || []).map(i => `<div class="sale"><span>${i.quantity} × ${esc(i.name)}</span><span>${moneyNice(toCents(i.line_total))}</span></div>`).join("")}
      <div class="sale ototal"><span>Payment</span>${orderChip(d)}</div>
      ${d.momo ? `<div class="omomo">${d.momo.txid ? `MoMo transaction ID <b>${esc(d.momo.txid)}</b>` : "MoMo sent"}${d.momo.sender ? ` · from ${esc(d.momo.sender)}` : ""}${d.momo.to ? ` · to ${esc(d.momo.to)}` : ""}
        ${d.momo.proof ? `<button class="btn ghost wide" data-shot="${esc(d.reference)}" style="margin:8px 0 4px">See payment screenshot</button>` : ""}
        ${d.paid ? "" : `<small class="muted">Check the shop's MoMo for this payment of ${moneyNice(toCents(d.total))} before confirming.</small>`}</div>` : ""}
      ${d.status === "new" ? (d.paid ? `<button class="btn pink wide" data-handed="${o.uid}" style="margin-top:10px">${d.delivery ? "Delivered to customer" : "Handed over to customer"}</button>`
        : `<div class="row2"><button class="btn ghost" data-cancel="${o.uid}">Cancel order</button><button class="btn pink" data-ring="${o.uid}">${d.momo ? "MoMo received: confirm" : d.delivery ? "Delivered: take payment" : "Collected: take payment"}</button></div>`)
        : `<div class="muted">${d.status === "collected" ? (d.delivery ? "Delivered" : "Collected") : "Cancelled"} by ${esc(d.handled_by || "")} · ${esc(String(d.handled_at || "").replace("T", " ").slice(0, 16))}</div>`}${updatesHtml(o)}</div>`;
  };
  const row = o => { const d = o.data, c = d.customer || {}, first = (d.items || [])[0] || {};
    return `<button class="orow" data-open="${o.uid}">${thumb(first.product_uid, first.name, "lg")}<span class="or-main"><span class="or-top"><b>${esc(c.name)}</b><b>${moneyNice(toCents(d.total))}</b></span>
      <span class="or-sub">${esc(itemsLine(d.items))}</span>${orderChip(d)}</span></button>`; };
  const one = openRecord("order", "web_order");
  document.getElementById("main").innerHTML = one ? card(one)
    : `${open.length ? open.map(row).join("") : `<div class="empty">No new website orders. New orders show here within a minute.</div>`}
    ${done.length ? `<h2 class="sec">Earlier orders</h2>${done.map(row).join("")}` : ""}
    <button class="btn ghost wide" id="syncbtn" style="margin-top:10px">Check for new orders</button>`;
  document.querySelectorAll("[data-open]").forEach(b => (b.onclick = () => openItem("order", b.dataset.open)));
  const find = uid => S.records["web_order:" + uid];
  document.querySelectorAll("[data-ring]").forEach(b => (b.onclick = () => {
    const o = find(b.dataset.ring);
    cart = (o.data.items || []).map(i => ({ uid: i.product_uid, name: i.name, price: toCents(i.price), qty: i.quantity }));
    ringing = o; view.order = ""; view.tab = "sell"; view.cartOpen = true;
    renderMain();
    // The customer said on the website how they'd pay, so open that straight away.
    // Staff can tap Cancel and pick another method if they paid differently.
    const said = PAYMENTS.includes(o.data.pay_method) ? o.data.pay_method : "";
    const who = o.data.customer?.name || "The customer";
    if (o.data.momo) { paySheet("MoMo"); toast("Confirm once the money shows on the shop's MoMo."); }
    else if (said && o.data.delivery && o.data.delivery.mode === "rider") toast(`${who} chose ${said}. Tap Add delivery fee, then ${said}.`);
    else if (said) { paySheet(said); toast(`${who} chose ${said}. Cancel to pick another way.`); }
    else toast(`Order for ${who} is in the cart. Tap how they paid.`);
  }));
  document.querySelectorAll("[data-shot]").forEach(b => (b.onclick = () => showShot(b.dataset.shot, b)));
  document.querySelectorAll("[data-wa]").forEach(b => (b.onclick = () => {
    const o = find(b.dataset.wa), what = b.dataset.what;
    if ((o.data.updates || []).some(u => u.what === what) && !confirm("This update was already sent. Send it again?")) return;
    window.open(`https://wa.me/${intlPhone(o.data.customer.phone)}?text=${encodeURIComponent(updateText(o.data, what))}`, "_blank", "noopener");
    markUpdate(o, what); renderMain(); backgroundSync();
  }));
  document.querySelectorAll("[data-handed]").forEach(b => (b.onclick = () => {
    const o = find(b.dataset.handed);
    finishOrder(o, "collected", o.data.sale_uid || "");
    view.order = ""; renderMain(); scrollTo(0, 0);
    handedSheet(o); backgroundSync();
  }));
  document.querySelectorAll("[data-cancel]").forEach(b => (b.onclick = () => {
    const co = find(b.dataset.cancel);
    if (!confirm(co && co.data.momo ? "Cancel this website order? Only do this if their MoMo payment never arrived, or after you've sent it back." : "Cancel this website order? The customer has not paid yet.")) return;
    finishOrder(find(b.dataset.cancel), "cancelled"); view.order = "";
    renderMain(); backgroundSync();
  }));
  if (!one) document.getElementById("syncbtn").onclick = checkNow;
}
async function checkNow() {
  try { await syncNow(); toast("Up to date"); } catch (e) { toast(e.message); }
  renderMain();
}

/* ------------------------------------------------------------ customer reviews
   Customers answer 5 quick questions about an order on the website once it is collected or delivered. A review
   waits here until the owner approves it; only approved reviews show on the website. The owner can also reply
   (shown under the review) or hide a review later. */
const reviewList = () => all("review").sort((a, b) => String(b.data.created_at).localeCompare(String(a.data.created_at)));
const pendingReviews = () => reviewList().filter(r => r.data.status === "pending");
function reviewsSummary() {
  const ok = reviewList().filter(r => r.data.status === "approved");
  if (!reviewList().length) return "No reviews yet. After an order is collected or delivered, the website asks the customer 5 quick questions.";
  const avg = ok.length ? (ok.reduce((a, r) => a + Number(r.data.rating || 0), 0) / ok.length).toFixed(1) : "";
  return `${ok.length} on the website${avg ? `, average ${avg} stars` : ""}. ${pendingReviews().length} waiting for you.`;
}
function saveReview(r, changes) {
  const rec = { kind: "review", uid: r.uid, updated_at: nowUtc(), device: S.device, data: { ...r.data, ...changes, handled_by: user.data.name, handled_at: nowUtc() } };
  S.records["review:" + r.uid] = rec; S.outbox.push(rec); save();
}
const stars = n => "★".repeat(Number(n) || 0) + "☆".repeat(5 - (Number(n) || 0));
// The 5 questions customers answer on the website (a review of a whole order). Older reviews have stars only.
const REVIEW_QS = [["quality", "Quality"], ["packaging", "Packaging and presentation"], ["on_time", "Ready or delivered on time"],
  ["value", "Value for money"], ["recommend", "Would recommend us"]];
const reviewAnswers = d => d.answers && typeof d.answers === "object"
  ? `<div class="rev-qs">${REVIEW_QS.filter(([k]) => d.answers[k]).map(([k, l]) => `<div><span>${esc(l)}</span><b>${stars(d.answers[k])}</b></div>`).join("")}</div>` : "";
function reviewsSheet() {
  const list = reviewList();
  const bg = sheet(`<h2>Customer reviews</h2>
    <p class="muted">Approve a review to show it on the website. Customers answer 5 quick questions; the big stars are the average. Only the stars, the comment and your reply show on the website. Hidden reviews stay here but customers don't see them.</p>
    <div class="revs">${list.length ? list.map(r => { const d = r.data; return `<div class="rev ${esc(d.status)}">
      <div class="rev-top"><b class="rev-st">${stars(d.rating)}</b><span class="chip ${d.status === "approved" ? "paid" : d.status === "pending" ? "due" : ""}">${d.status === "approved" ? "On the website" : d.status === "pending" ? "New" : "Hidden"}</span></div>
      <div class="rev-p">${esc(d.product_name || "")} · ${esc(d.name || "Customer")} · ${esc(String(d.created_at || "").slice(0, 10))}${d.order_ref ? ` · ${esc(d.order_ref)}` : ""}</div>
      ${reviewAnswers(d)}
      ${d.text ? `<p class="rev-t">${esc(d.text)}</p>` : `<p class="muted">No comment${d.answers ? "" : ", stars only"}.</p>`}
      ${d.reply ? `<p class="rev-reply"><b>Your reply:</b> ${esc(d.reply)}</p>` : ""}
      <div class="rev-acts">${d.status !== "approved" ? `<button class="btn pink" data-ok="${esc(r.uid)}">Approve</button>` : ""}
        ${d.status !== "hidden" ? `<button class="btn ghost" data-hide="${esc(r.uid)}">Hide</button>` : ""}
        <button class="btn ghost" data-reply="${esc(r.uid)}">${d.reply ? "Edit reply" : "Reply"}</button></div></div>`; }).join("")
      : `<p class="muted">No reviews yet.</p>`}</div>
    <div class="row2"><span></span><button class="btn pink" id="close">Close</button></div>`);
  const find = uid => S.records["review:" + uid];
  const done = msg => { backgroundSync(); bg.remove(); reviewsSheet(); toast(msg); if (view.tab === "today") renderMain(); };
  bg.querySelector("#close").onclick = () => bg.remove();
  bg.querySelectorAll("[data-ok]").forEach(b => (b.onclick = () => { saveReview(find(b.dataset.ok), { status: "approved" }); done("Approved. It shows on the website within a few minutes."); }));
  bg.querySelectorAll("[data-hide]").forEach(b => (b.onclick = () => { saveReview(find(b.dataset.hide), { status: "hidden" }); done("Hidden from the website."); }));
  bg.querySelectorAll("[data-reply]").forEach(b => (b.onclick = () => {
    const r = find(b.dataset.reply), box = b.closest(".rev");
    box.insertAdjacentHTML("beforeend", `<div class="rev-form"><textarea rows="2" maxlength="300" placeholder="Thank you for your order!">${esc(r.data.reply || "")}</textarea>
      <div class="row2"><button class="btn ghost" data-x>Cancel</button><button class="btn pink" data-save>Save reply</button></div></div>`);
    b.disabled = true;
    box.querySelector("[data-x]").onclick = () => { box.querySelector(".rev-form").remove(); b.disabled = false; };
    box.querySelector("[data-save]").onclick = () => { saveReview(r, { reply: box.querySelector("textarea").value.trim().slice(0, 300) }); done("Reply saved."); };
  }));
}

/* ------------------------------------------------------------ live chats with website customers */
function chatWhen(c) {
  const t = String(c || ""); if (!t) return "";
  const d = new Date(t); if (isNaN(d)) return t.slice(11, 16);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toTimeString().slice(0, 5) : `${d.getDate()} ${MON[d.getMonth()]} ${d.toTimeString().slice(0, 5)}`;
}
function renderChats() {
  const main = document.getElementById("main");
  const open = view.chat && S.records["chat:" + view.chat];
  if (open) return renderChatThread(open);
  const list = chatList();
  main.innerHTML = `<p class="muted" style="margin:0 4px 12px">When the website assistant can't help, customers chat with you here. Reply quickly: they're waiting on the site.</p>
    ${list.length ? list.map(c => { const last = (chatMsgs(c.uid).slice(-1)[0] || {}).data || {}; const wait = chatWaiting(c); return `<button class="panel chatrow${wait ? " wait" : ""}" data-chat="${esc(c.uid)}">
        <span class="av">${initial(c.data.name)}</span><span class="cr-main"><b>${esc(c.data.name)}${c.data.status === "closed" ? ` <span class="chip gone">Closed</span>` : wait ? ` <span class="chip due">Waiting for you</span>` : ""}</b>
        <small>${last.from === "staff" ? `${esc(last.staff_name || "You")}: ` : ""}${esc(String(last.text || "").slice(0, 90))}</small></span><span class="cr-time">${esc(chatWhen(last.at || c.data.last_at))}</span></button>`; }).join("")
      : `<div class="empty">No chats yet. When a customer asks to talk to a person on the website, the chat shows up here.</div>`}`;
  main.querySelectorAll("[data-chat]").forEach(b => (b.onclick = () => { view.chat = b.dataset.chat; renderMain(); scrollTo(0, 0); }));
}
function chatBubbles(c) {
  return chatMsgs(c.uid).map(m => `<div class="cb ${m.data.from === "staff" ? "me" : ""}">${m.data.from === "staff" ? `<small>${esc(m.data.staff_name || "Staff")}</small>` : ""}${esc(m.data.text)}<i>${esc(chatWhen(m.data.at || m.updated_at))}</i></div>`).join("");
}
function renderChatThread(c) {
  const main = document.getElementById("main");
  const tr = Array.isArray(c.data.transcript) ? c.data.transcript : [];
  main.innerHTML = `<div class="chat-top"><button class="iconb" id="cback" aria-label="Back to chats">${IC_BACK}</button>
      <div class="ct-who"><b>${esc(c.data.name)}</b><span><a href="tel:${esc(c.data.phone)}">${esc(c.data.phone)}</a> · <a href="${esc(waTo(c.data.phone))}" target="_blank" rel="noopener">WhatsApp</a></span></div>
      <button class="btn ${c.data.status === "closed" ? "" : "ghost"}" id="cstat">${c.data.status === "closed" ? "Reopen" : "Close chat"}</button></div>
    ${tr.length ? `<details class="panel ctr"><summary>What they asked the assistant first</summary>${tr.map(m => `<p><b>${m.from === "customer" ? "Customer" : "Assistant"}:</b> ${esc(m.text)}</p>`).join("")}</details>` : ""}
    <div class="cthread" id="cthread">${chatBubbles(c)}</div>
    <form class="creply" id="creply"><textarea id="ctext" rows="1" maxlength="600" placeholder="Type your reply…"></textarea><button class="btn pink" aria-label="Send">Send</button></form>
    <div class="quick cquick">${["Hello! How can I help you?", "Let me check that for you.", "Please send your order number.", "Thank you! Anything else?"].map(q => `<button type="button">${esc(q)}</button>`).join("")}</div>`;
  const th = document.getElementById("cthread"); th.scrollTop = th.scrollHeight;
  document.getElementById("cback").onclick = () => { view.chat = ""; renderMain(); };
  document.getElementById("cstat").onclick = () => { saveChat(c, c.data.status === "closed" ? { status: "open", reopened_at: nowUtc(), closed_by: "" } : { status: "closed", closed_at: nowUtc(), closed_by: "staff" }); renderMain(); backgroundSync(); };
  const ta = document.getElementById("ctext");
  ta.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); document.getElementById("creply").requestSubmit(); } };
  main.querySelectorAll(".cquick button").forEach(b => (b.onclick = () => { ta.value = b.textContent; ta.focus(); }));
  document.getElementById("creply").onsubmit = e => {
    e.preventDefault();
    const text = ta.value.trim(); if (!text) return;
    const at = nowUtc(), uid = "cm" + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
    const rec = { kind: "chat_msg", uid, updated_at: at, device: S.device, data: { chat: c.uid, from: "staff", staff_name: user.data.name, text: text.slice(0, 600), at } };
    S.records["chat_msg:" + uid] = rec; S.outbox.push(rec);
    if (!c.data.handled_by || c.data.status === "closed") saveChat(c, { handled_by: c.data.handled_by || user.data.name, status: "open", closed_by: "" }); else save();
    renderMain(); const t2 = document.getElementById("ctext"); if (t2) t2.focus();
    syncNow().then(refreshThread, refreshThread);
  };
}
function refreshThread() {
  const th = document.getElementById("cthread"), c = view.chat && S.records["chat:" + view.chat];
  if (!th || !c) return;
  const atEnd = th.scrollHeight - th.scrollTop - th.clientHeight < 60;
  th.innerHTML = chatBubbles(c);
  if (atEnd) th.scrollTop = th.scrollHeight;
}
function saveChat(c, changes) {
  const rec = { kind: "chat", uid: c.uid, updated_at: nowUtc(), device: S.device, data: { ...c.data, ...changes } };
  S.records["chat:" + c.uid] = rec; S.outbox.push(rec); save();
  return rec;
}
// A website chat closes by itself after 5 minutes with no message from either side (the website does the same
// when the customer is still on the page). Staff can still reopen it and reply.
const CHAT_IDLE_MS = 5 * 60 * 1000;
const atMs = t => Date.parse(String(t || "").slice(0, 19) + "Z") || 0;
function chatLastAt(c) { const m = chatMsgs(c.uid).slice(-1)[0]; return Math.max(atMs(m && (m.data.at || m.updated_at)), atMs(c.data.reopened_at)); }
function autoCloseChats() {
  if (!user) return;
  let n = 0;
  for (const c of chatList()) {
    if (c.data.status === "closed") continue;
    const last = chatLastAt(c);
    if (last && Date.now() - last > CHAT_IDLE_MS) { saveChat(c, { status: "closed", closed_at: nowUtc(), closed_by: "timeout" }); n++; }
  }
  if (n) { backgroundSync(); if (view.tab === "chats" && !document.querySelector(".sheet-bg") && !(document.activeElement && document.activeElement.tagName === "TEXTAREA")) renderMain(); }
}
setInterval(autoCloseChats, 30000);
// While someone is on the Chats tab, check for new messages every few seconds.
let chatsSeen = -1;
setInterval(() => {
  if (!user || view.tab !== "chats" || !(S.key || S.code) || document.querySelector(".sheet-bg")) return;
  syncNow().then(() => {
    if (view.tab !== "chats") return;
    if (view.chat && document.getElementById("cthread")) { refreshThread(); renderSyncLine(); }
    else if (!(document.activeElement && document.activeElement.tagName === "INPUT")) renderMain();
  }, () => {});
}, 6000);
// A new customer message anywhere in the app: a short sound and a toast.
function chatAlert() {
  const n = all("chat_msg").filter(m => m.data.from === "customer").length;
  if (chatsSeen >= 0 && n > chatsSeen && chatsWaiting().length) {
    toast("New website chat message");
    try { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain(); o.frequency.value = 880; g.gain.value = .08; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + .18); } catch (e) {}
  }
  chatsSeen = n;
}

/* ------------------------------------------------------------ decor and picnic bookings */
// Record shape (shared with the shop PC): {reference, created_at, source, status new|confirmed|completed|cancelled,
// setup, group, price, from, deposit, date, time, location, landmark, map, guests, customer {name, phone, note},
// deposit_paid, deposit_method, deposit_sale_uid, balance_sale_uid, handled_by, handled_at}.
// Money taken for a booking is a normal sale with one line, product_uid "booking", so it shows in every report.
// Bookings have their own tab; website orders stay in Orders.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function bookDay(date) { const [y, m, d] = String(date).split("-").map(Number); if (!y) return date; const w = new Date(y, m - 1, d).getDay(); return `${WD[w]} ${d} ${MON[m - 1]}`; }
const waTo = phone => { const n = String(phone || "").replace(/\D/g, ""); return `https://wa.me/${n.startsWith("0") ? "233" + n.slice(1) : n}`; };
function saveBooking(o, changes) {
  const rec = { kind: "booking", uid: o.uid, updated_at: nowUtc(), device: S.device, data: { ...o.data, ...changes } };
  S.records["booking:" + o.uid] = rec;
  S.outbox.push(rec);
  save();
  return rec;
}
const BK_STATUS = { new: ["New: confirm it", "due"], confirmed: ["Confirmed", "momo"], completed: ["Completed", "paid"], cancelled: ["Cancelled", "gone"] };
function renderBookings() {
  const today = todayStr();
  const list = bookings();
  const open = list.filter(b => ["new", "confirmed"].includes(b.data.status));
  const done = list.filter(b => !["new", "confirmed"].includes(b.data.status)).reverse().slice(0, 15);
  const card = o => {
    const d = o.data, c = d.customer || {}, dep = toCents(d.deposit || ""), price = toCents(d.price || "") ?? 0n;
    const [label, tone] = BK_STATUS[d.status] || [d.status, "due"];
    const soon = d.date === today ? "Today" : "";
    return `<img class="hero-img" src="${esc(setupPhoto(d))}" alt="" onerror="this.remove()"><div class="panel order booking"><div class="muted">For ${esc(c.name)}</div>
      <div class="bkwhen"><b>${soon ? `<span class="chip due">Today</span> ` : ""}${esc(bookDay(d.date))} · ${esc(d.time)}</b><span class="chip ${tone}">${label}</span></div>
      <div class="bkset"><span>${esc(d.setup)}${d.group ? ` <small class="muted">· ${esc(d.group)}</small>` : ""}</span><b>${d.from ? "<small>from</small> " : ""}${moneyNice(price)}</b></div>
      <div class="odel"><span class="chip del">Location</span><div>${esc(d.location)}${d.landmark ? ` · near ${esc(d.landmark)}` : ""}</div>${d.map ? `<a class="maplink" href="${esc(d.map)}" target="_blank" rel="noopener">📍 Open in Maps</a>` : ""}</div>
      ${d.guests ? `<div class="muted">Guests: ${esc(d.guests)}</div>` : ""}
      ${c.note ? `<div class="onote">“${esc(c.note)}”</div>` : ""}
      <div class="bkcontact"><a href="tel:${esc(c.phone)}">Call ${esc(c.phone)}</a><a href="${esc(waTo(c.phone))}" target="_blank" rel="noopener">WhatsApp</a>${d.source && d.source !== "website" ? `<span class="muted">Booked on ${d.source === "pc" ? "the shop PC" : "a phone"}</span>` : ""}</div>
      ${dep ? `<div class="sale"><span>Deposit ${moneyNice(dep)}</span>${d.deposit_paid ? `<span class="chip paid">Paid${d.deposit_amount && toCents(d.deposit_amount) !== dep ? " " + moneyNice(toCents(d.deposit_amount)) : ""}${d.deposit_method ? " · " + esc(d.deposit_method) : ""}</span>` : `<span class="chip due">Not paid yet</span>`}</div>` : ""}
      ${d.status === "new" ? `<div class="row2"><button class="btn ghost" data-bcancel="${o.uid}">Cancel</button><button class="btn pink" data-bconfirm="${o.uid}">Confirm booking</button></div>`
        : d.status === "confirmed" ? `${dep && !d.deposit_paid ? `<button class="btn pink wide" data-bdep="${o.uid}" style="margin-top:10px">Take deposit (${moneyNice(dep)})</button>` : ""}
          <div class="row2"><button class="btn ghost" data-bcancel="${o.uid}">Cancel</button><button class="btn ${dep && !d.deposit_paid ? "ghost" : "pink"}" data-bdone="${o.uid}">Setup done: take balance</button></div>`
        : `<div class="muted">${esc(label)} by ${esc(d.handled_by || "")} · ${esc(String(d.handled_at || "").replace("T", " ").slice(0, 16))}</div>`}</div>`;
  };
  document.querySelector(".cartbar")?.remove();
  const owner = user.data.role === "owner";
  const one = openRecord("booking", "booking");
  const when = d => `${d.date === today ? "Today" : bookDay(d.date)}, ${d.time}`;
  const chip = d => `<span class="chip ${(BK_STATUS[d.status] || ["", "due"])[1]}">${esc((BK_STATUS[d.status] || [d.status])[0])}</span>`;
  const row = o => { const d = o.data; return `<button class="orow" data-open="${o.uid}"><span class="th lg"><img src="${esc(setupPhoto(d))}" alt="" loading="lazy" onerror="this.remove()"></span><span class="or-main"><span class="or-top"><b>${esc(d.setup)}</b></span>
      <span class="or-sub">${esc(when(d))}<br>${esc((d.customer || {}).name || "")}</span>${chip(d)}</span></button>`; };
  // the next booking gets a large card, the rest a row each
  const next = o => { const d = o.data; return `<button class="bignext" data-open="${o.uid}"><img src="${esc(setupPhoto(d))}" alt="" onerror="this.remove()"><span class="or-top"><b>${esc(d.setup)}</b>${chip(d)}</span>
      <span class="or-sub">${esc(when(d))}<br>${esc((d.customer || {}).name || "")}${d.guests ? `, for ${esc(d.guests)} people` : ""}</span></button>`; };
  document.getElementById("main").innerHTML = one ? card(one) : `<div class="acts"><button class="btn pink" id="bnew">New booking</button>
      ${owner ? `<button class="btn ghost" id="bsetups">Setups and prices</button>` : ""}</div>
    ${open.length ? next(open[0]) + (open.length > 1 ? `<h2 class="sec">After that</h2>${open.slice(1).map(row).join("")}` : "") : `<div class="empty">No upcoming bookings. Website bookings show here within a minute.</div>`}
    ${done.length ? `<h2 class="sec">Earlier bookings</h2>${done.map(row).join("")}` : ""}
    <button class="btn ghost wide" id="syncbtn" style="margin-top:10px">Check for new bookings</button>`;
  document.querySelectorAll("[data-open]").forEach(b => (b.onclick = () => openItem("booking", b.dataset.open)));
  const find = uid => S.records["booking:" + uid];
  const done_ = () => { renderMain(); backgroundSync(); };
  if (!one) document.getElementById("bnew").onclick = newBookingSheet;
  if (document.getElementById("bsetups")) document.getElementById("bsetups").onclick = bookingsSheet;
  document.querySelectorAll("[data-bconfirm]").forEach(b => (b.onclick = () => {
    saveBooking(find(b.dataset.bconfirm), { status: "confirmed", handled_by: user.data.name, handled_at: localStamp() });
    done_(); toast("Confirmed. Let the customer know on WhatsApp.");
  }));
  document.querySelectorAll("[data-bcancel]").forEach(b => (b.onclick = () => {
    const o = find(b.dataset.bcancel);
    if (!confirm(o.data.deposit_paid ? "Cancel this booking? A deposit was paid: agree a refund with the customer first." : "Cancel this booking?")) return;
    saveBooking(o, { status: "cancelled", handled_by: user.data.name, handled_at: localStamp() });
    done_();
  }));
  document.querySelectorAll("[data-bdep]").forEach(b => (b.onclick = () => bookingPaySheet(find(b.dataset.bdep), "deposit")));
  document.querySelectorAll("[data-bdone]").forEach(b => (b.onclick = () => bookingPaySheet(find(b.dataset.bdone), "balance")));
  if (!one) document.getElementById("syncbtn").onclick = checkNow;
}
// The photo the website shows for a booked setup.
function setupPhoto(d) {
  const t = bookingsSetting().types.find(x => x.name === d.setup) || { name: d.setup, group: d.group };
  return setupOwnPhoto(t.photo_url) || stockSetup(t);
}
// Take the deposit or the balance for a booking: records a normal sale (one "booking" line) and updates the booking.
function bookingPaySheet(o, part) {
  const d = o.data, dep = toCents(d.deposit || "") ?? 0n, price = toCents(d.price || "") ?? 0n;
  const paidBefore = d.deposit_paid ? (toCents(d.deposit_amount || "") ?? dep) : 0n;
  const suggest = part === "deposit" ? dep : (price > paidBefore ? price - paidBefore : 0n);
  let method = "Cash";
  const bg = sheet(`<h2>${part === "deposit" ? "Booking deposit" : "Balance for the setup"}</h2>
    <p class="muted" style="margin:0 0 8px">${esc(d.setup)} · ${esc(bookDay(d.date))} · ${esc(d.customer?.name || "")}</p>
    ${part === "balance" ? `<p class="muted" style="margin:0 0 8px">Price ${d.from ? "from " : ""}${moneyNice(price)}${paidBefore ? `, deposit paid ${moneyNice(paidBefore)}` : ""}. Change the amount if the final price was different.</p>` : ""}
    <label>Amount received (${CURRENCY})</label><input id="bamt" inputmode="decimal" value="${suggest > 0n ? fixed(suggest) : ""}">
    <label>Paid by</label><div class="pay bkpay">${PAYMENTS.map(m => `<button data-m="${m}" class="pm-${m.toLowerCase()}${m === method ? " chosen" : ""}">${ICON_PAY[m] || ""}${m}</button>`).join("")}</div>
    <label>Reference (optional)</label><input id="bref" autocomplete="off" placeholder="e.g. MoMo transaction ID">
    <p class="error" id="berr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div>
    ${part === "balance" ? `<button class="btn ghost wide" id="nobal" style="margin-top:8px">Nothing more to pay: just mark it done</button>` : ""}`);
  const $b = q => bg.querySelector(q);
  bg.querySelectorAll("[data-m]").forEach(b => (b.onclick = () => { method = b.dataset.m; bg.querySelectorAll("[data-m]").forEach(x => x.classList.toggle("chosen", x === b)); }));
  $b("#cancel").onclick = () => bg.remove();
  const finish = changes => { saveBooking(o, { ...changes, handled_by: user.data.name, handled_at: localStamp() }); bg.remove(); renderMain(); backgroundSync(); };
  if ($b("#nobal")) $b("#nobal").onclick = () => { finish({ status: "completed" }); toast("Booking marked as done."); };
  $b("#ok").onclick = () => {
    const amt = toCents($b("#bamt").value);
    if (amt === null || amt <= 0n) return ($b("#berr").textContent = "Type the amount received, like 300.");
    const line = `${part === "deposit" ? "Deposit" : "Balance"}: ${d.setup} (${bookDay(d.date)})`;
    const keep = cart; cart = [{ uid: "booking", name: line, price: amt, qty: 1 }];
    const rec = recordSale(method, { sub: amt, tax: 0n, total: amt, rate: "0" }, method === "Cash" ? amt : null, method === "Cash" ? 0n : null,
      [`Booking ${d.reference}`, $b("#bref").value.trim()].filter(Boolean).join(" · ").slice(0, 400));
    cart = keep;
    finish(part === "deposit" ? { deposit_paid: true, deposit_method: method, deposit_amount: fixed(amt), deposit_sale_uid: rec.uid }
      : { status: "completed", balance_amount: fixed(amt), balance_method: method, balance_sale_uid: rec.uid });
    receiptSheet(rec);
  };
}
// A booking taken by phone or in the shop.
function newBookingSheet() {
  const types = (bookingsSetting().types || []).filter(t => !t.hidden && t.name);
  if (!types.length) return toast(user.data.role === "owner" ? "Add your setups first: tap Setups and prices." : "No setups yet. Ask the owner to add them.");
  const tomorrow = localStamp(new Date(Date.now() + 864e5)).slice(0, 10);
  const bg = sheet(`<h2>New booking</h2>
    <label>Setup</label><select id="nt">${types.map((t, i) => `<option value="${i}">${esc(t.name)} · ${t.from ? "from " : ""}${moneyNice(toCents(t.price) ?? 0n)}</option>`).join("")}</select>
    <div class="row2 tight"><div><label>Date</label><input id="nd" type="date" min="${localStamp().slice(0, 10)}" value="${tomorrow}"></div><div><label>Time</label><input id="nti" type="time" step="900"></div></div>
    <label>Location</label><input id="nl" maxlength="160" placeholder="Area, street or venue">
    <label>Landmark</label><input id="nlm" maxlength="80" placeholder="e.g. Near the Total filling station">
    <label>Customer name</label><input id="nn" maxlength="80">
    <label>Customer phone</label><input id="np" type="tel" inputmode="tel" placeholder="024 000 0000">
    <label>Guests (optional)</label><input id="ng" inputmode="numeric">
    <label>Theme or notes (optional)</label><textarea id="nno" rows="2" maxlength="400"></textarea>
    <p class="error" id="nerr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save booking</button></div>`);
  const $b = q => bg.querySelector(q), v = q => $b(q).value.trim(), err = t => ($b("#nerr").textContent = t);
  $b("#cancel").onclick = () => bg.remove();
  $b("#ok").onclick = () => {
    const t = types[Number(v("#nt"))];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v("#nd"))) return err("Choose a date.");
    if (!/^\d{2}:\d{2}$/.test(v("#nti"))) return err("Choose a time.");
    if (v("#nl").length < 3) return err("Type where the setup will be.");
    if (!v("#nn")) return err("Type the customer's name.");
    if (v("#np").replace(/\D/g, "").length < 9) return err("Type the customer's phone number.");
    const ref = "BK" + (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Date.now().toString(16) + Math.random().toString(16).slice(2)).slice(0, 10).toUpperCase();
    const rec = { kind: "booking", uid: ref.toLowerCase(), updated_at: nowUtc(), device: S.device, data: {
      reference: ref, created_at: localStamp(), source: "phone", status: "confirmed",
      setup: t.name, group: t.group || "", price: t.price, from: !!t.from, deposit: t.deposit || "",
      date: v("#nd"), time: v("#nti"), location: v("#nl"), landmark: v("#nlm"), map: "", guests: Math.max(0, Math.floor(Number(v("#ng")) || 0)),
      customer: { name: v("#nn"), phone: v("#np").replace(/[^\d+]/g, ""), note: v("#nno") },
      deposit_paid: false, deposit_method: "", deposit_sale_uid: "", balance_sale_uid: "", handled_by: user.data.name, handled_at: localStamp(),
    } };
    S.records["booking:" + rec.uid] = rec; S.outbox.push(rec); save();
    bg.remove(); view.tab = "decor"; view.booking = ""; renderMain(); backgroundSync();
    toast("Booking saved.");
  };
}

const PERIODS = ["Today", "Yesterday", "This week", "This month"];
function periodRange(period, now = new Date()) { // first and last day, as YYYY-MM-DD; weeks start on Monday
  const day = d => localStamp(d).slice(0, 10);
  const at = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  if (period === "Yesterday") return [day(at(-1)), day(at(-1))];
  if (period === "This week") return [day(at(-((now.getDay() + 6) % 7))), day(now)];
  if (period === "This month") return [day(new Date(now.getFullYear(), now.getMonth(), 1)), day(now)];
  return [day(now), day(now)];
}
// The slim bars on the black card: hours for one day, days for a week or month.
function salesBars(live, period, from) {
  const bars = [], add = (key, label, says, more = {}) => bars.push({ key, label, says, cents: 0n, ...more });
  const byDay = period === "This week" || period === "This month", today = todayStr();
  if (byDay) {
    const [y, m, d] = from.split("-").map(Number), n = period === "This week" ? 7 : new Date(y, m, 0).getDate();
    for (let i = 0; i < n; i++) {
      const day = localStamp(new Date(y, m - 1, d + i)).slice(0, 10);
      add(day, n === 7 ? WD[(i + 1) % 7] : [0, 7, 14, 21, 28].includes(i) ? String(i + 1) : "", bookDay(day), { on: view.day ? day === view.day : day === today, late: day > today });
    }
  } else {
    const hours = live.map(s => Number(s.data.created_at.slice(11, 13)));
    for (let h = Math.min(9, ...hours); h <= Math.max(17, ...hours); h++) add(h, String(h % 12 || 12), `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`, { on: true });
  }
  for (const s of live) {
    const b = bars.find(x => x.key === (byDay ? s.data.created_at.slice(0, 10) : Number(s.data.created_at.slice(11, 13))));
    if (b) b.cents += toCents(s.data.total);
  }
  const top = bars.reduce((a, b) => (b.cents > a ? b.cents : a), 1n);
  return `<div class="bars${bars.length > 12 ? " many" : ""}">${bars.map(b => { const tag = byDay && !b.late ? "button" : "span";
    return `<${tag} class="${b.on ? "on" : ""}"${tag === "button" ? ` data-day="${b.key}" aria-pressed="${view.day === b.key}"` : ` role="img"`} aria-label="${b.says}: ${amt(b.cents)}"><i><i style="height:${b.cents > 0n ? Math.max(6, Number(b.cents * 100n / top)) : 0}%"></i></i><small>${b.label}</small></${tag}>`; }).join("")}</div>`;
}
// Small movements on the black card after a tap: the figure counts to its new value, the bars grow and the switch slides.
function moveHero(before, wasIndex) {
  const el = document.getElementById("kpi"), after = view.total;
  if (!el || calm()) return;
  document.querySelector(".bars").classList.add("grow");
  if (wasIndex !== undefined) document.querySelector("#periods > i").animate([{ transform: `translateX(${wasIndex * 100}%)` }, {}], { duration: 280, easing: "cubic-bezier(.22,1,.36,1)" });
  if (amountsHidden()) return;
  const t0 = performance.now(), a = Number(before), d = Number(after) - a;
  const step = now => {
    const k = Math.min(1, (now - t0) / 420);
    if (!el.isConnected) return;
    el.innerHTML = bigMoney(moneyNice(k < 1 ? BigInt(Math.round(a + d * (1 - (1 - k) ** 3))) : after));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function renderToday() {
  const owner = user.data.role === "owner";
  const period = PERIODS.includes(view.period) ? view.period : "Today";
  const [from, to] = periodRange(period);
  // On the week and month charts, tapping a day shows that day's figures underneath.
  if (view.day && (from === to || view.day < from || view.day > to)) view.day = "";
  const oneDay = from === to || !!view.day;
  const inPeriod = sales().filter(s => { const d = s.data.created_at.slice(0, 10); return d >= from && d <= to && (owner || s.data.staff_uid === user.uid); });
  const list = view.day ? inPeriod.filter(s => s.data.created_at.slice(0, 10) === view.day) : inPeriod;
  const live = list.filter(s => !s.data.voided);
  const by = Object.fromEntries(PAYMENTS.map(p => [p, 0n]));
  let total = 0n;
  const byStaff = {}, items = {};
  for (const s of live) {
    const c = toCents(s.data.total);
    total += c; by[s.data.payment] = (by[s.data.payment] || 0n) + c;
    byStaff[s.data.staff_name] = (byStaff[s.data.staff_name] || 0n) + c;
    for (const it of s.data.items || []) {
      if (it.product_uid === "delivery") continue;
      const e = items[it.name] || (items[it.name] = { qty: 0, cents: 0n, uid: it.product_uid });
      e.qty += Number(it.quantity) || 0; e.cents += toCents(it.line_total);
    }
  }
  const best = Object.entries(items).sort((a, b) => (b[1].cents > a[1].cents ? 1 : b[1].cents < a[1].cents ? -1 : a[0].localeCompare(b[0]))).slice(0, 5);
  const label = view.day ? "on " + bookDay(view.day) : period.toLowerCase();
  const when = s => { const c = s.data.created_at; return oneDay ? c.slice(11, 16) : `${Number(c.slice(8, 10))} ${MON[Number(c.slice(5, 7)) - 1]} ${c.slice(11, 16)}`; };
  const waiting = new Set(S.outbox.map(r => r.uid));
  const pct = c => total > 0n ? Number(c * 100n / total) : 0;
  const coming = bookings().filter(b => ["new", "confirmed"].includes(b.data.status)), nextUp = coming.find(b => b.data.date >= todayStr());
  const some = view.allSales ? list : list.slice(0, 6);
  const go = (id, title, sub, extra = "", subId = "") => `<button class="setrow" id="${id}"><span><b>${title}${extra}</b><small${subId ? ` id="${subId}"` : ""}>${esc(sub)}</small></span>${IC_GO}</button>`;
  document.getElementById("main").innerHTML = `
    <section><div class="hero"><div class="hero-l">${owner ? "Shop sales" : "Your sales"} ${esc(label)}</div>
      <div class="kpi" id="kpi">${bigMoney(amt(total))}</div><div class="hero-l">${live.length} sale${live.length === 1 ? "" : "s"}${view.day ? `<button id="daybk">Show the whole ${period === "This week" ? "week" : "month"}</button>` : ""}</div>
      ${salesBars(inPeriod.filter(s => !s.data.voided), period, from)}
      <div class="seg" id="periods" style="--i:${PERIODS.indexOf(period)}"><i></i>${PERIODS.map(p => `<button data-p="${p}" class="${p === period ? "on" : ""}" aria-pressed="${p === period}">${p.replace("This w", "W").replace("This m", "M")}</button>`).join("")}</div></div>
      <div class="two"><button class="mini" data-go="orders"><span>${NAV_IC.orders}Orders</span><b>${openOrders().length}</b><small>to hand over</small></button>
        <button class="mini" data-go="decor"><span>${NAV_IC.decor}Bookings</span><b>${coming.length}</b><small>${nextUp ? `next ${nextUp.data.date === todayStr() ? "is today" : "on " + esc(bookDay(nextUp.data.date))}` : "none coming up"}</small></button></div></section>
    <section><h2 class="sec">${period === "Today" ? "Latest sales" : "Sales"}</h2><div class="cardlist">${list.length ? some.map(s => { const f = (s.data.items || [])[0] || {}; return `<button class="trow${s.data.voided ? " undone" : ""}" data-u="${s.uid}">${thumb(f.product_uid, f.name)}<span class="tr-m"><b>${esc(itemsLine(s.data.items))}</b><small>${when(s)}, ${esc(s.data.payment)}${owner ? ", " + esc(s.data.staff_name) : ""}</small>${waiting.has(s.uid) ? `<small class="pending">Waiting to send</small>` : ""}${s.data.voided ? `<small class="pending">Undone</small>` : ""}</span><b class="tr-v">${amt(toCents(s.data.total))}</b></button>`; }).join("")
      : `<div class="none">No sales ${period === "Today" ? "yet today" : esc(label)}.</div>`}${list.length > some.length ? `<button class="more" id="allsales">Show all ${list.length} sales</button>` : ""}</div></section>
    ${best.length ? `<section><h2 class="sec">${owner ? "Best sellers" : "What you sold most"}</h2><div class="cardlist">${best.map(([n, e]) => `<div class="trow">${thumb(e.uid, n)}<span class="tr-m"><b>${esc(n)}</b><small>${e.qty} sold</small></span><b class="tr-v">${amt(e.cents)}</b></div>`).join("")}</div></section>` : ""}
    ${total > 0n ? `<section><h2 class="sec">How people paid</h2><div class="cardlist">${Object.keys(by).map(p => `<div class="brow"><span>${esc(p)}</span><b>${amt(by[p])}</b><i><i style="width:${pct(by[p])}%"></i></i></div>`).join("")}</div></section>` : ""}
    ${owner && Object.keys(byStaff).length ? `<section><h2 class="sec">Who sold it</h2><div class="cardlist">${Object.entries(byStaff).sort((a, b) => (b[1] > a[1] ? 1 : -1))
      .map(([n, c]) => `<div class="brow"><span>${esc(n)}</span><b>${amt(c)}</b><i><i style="width:${pct(c)}%"></i></i></div>`).join("")}</div></section>` : ""}
    ${owner ? `<section><h2 class="sec">Grow the shop</h2><div class="cardlist">
      ${go("insbtn", "Sales insights", "Best sellers, busiest days and hours, and website against shop sales.")}
      ${go("visbtn", "Website visitors", navigator.onLine ? "Loading…" : "Connect to the internet to see website visits.", "", "visline")}
      ${go("revbtn", "Customer reviews", reviewsSummary(), pendingReviews().length ? ` <span class="chip due">${pendingReviews().length} to check</span>` : "")}</div></section>
    <section><h2 class="sec">Shop website</h2><div class="cardlist">
      ${go("extraset", "Gifts, hampers and bulk prices", extrasSummary())}
      ${go("delset", "Delivery", deliverySummary())}
      ${go("momoset", "MoMo payments", momoSummary())}
      ${go("contactset", "Message after an order", contactSummary())}
      ${go("bookset", "Decor and picnic setups", bookingsSummary())}
      ${go("aboutset", "About the CEO and social media", aboutSummary())}</div></section>
    <section><h2 class="sec">Website promotions</h2><div class="panel"><div id="promolist">${promoListHtml()}</div>
      <button class="btn ghost wide" id="promoadd">Add a flyer or video</button></div></section>
    <section><h2 class="sec">WhatsApp order alerts</h2><div class="panel"><div id="walist" class="muted">Loading…</div>
      <button class="btn ghost wide" id="waadd">Add a staff member</button></div></section>
    <section><h2 class="sec">Security</h2><div class="cardlist">
      ${go("wacodeset", "WhatsApp sign-in code", S.waOn ? "On: every sign-in needs a code from the shop WhatsApp." : "Off: sign-in is the device and PIN.", "", "wacodeline")}
      ${go("devbtn", "Devices", "Add a phone or PC with a one-time join code, or remove a lost phone.")}
      ${go("histbtn", "Change history", "See every change made to the shop.")}</div>
      <div class="panel" style="margin-top:10px"><h3>Locked out staff</h3><div id="locklist" class="muted">Loading…</div></div></section>` : ""}
    <section>    <button class="btn ghost wide" id="syncbtn">Sync now</button>
    <p class="muted" style="text-align:center">Full reports, products and staff are on the shop PC.</p></section>`;
  if (owner) {
    document.getElementById("delset").onclick = deliverySheet; document.getElementById("momoset").onclick = momoSheet; document.getElementById("contactset").onclick = contactSheet; wirePromos(); waPanel(); document.getElementById("aboutset").onclick = aboutSheet; document.getElementById("bookset").onclick = bookingsSheet;
    document.getElementById("revbtn").onclick = reviewsSheet;
    document.getElementById("extraset").onclick = extrasSheet;
    document.getElementById("insbtn").onclick = () => insightsSheet();
    document.getElementById("visbtn").onclick = () => visitsSheet();
    visitsLine();
    document.getElementById("devbtn").onclick = devicesSheet; document.getElementById("histbtn").onclick = historySheet;
    document.getElementById("wacodeset").onclick = waCodeSheet;
    lockPanel();
  }
  document.querySelector(".cartbar")?.remove();
  document.querySelectorAll("#periods button").forEach(b => (b.onclick = () => {
    if (b.dataset.p === period) return;
    const was = PERIODS.indexOf(period);
    Object.assign(view, { period: b.dataset.p, day: "", allSales: false });
    renderToday(); moveHero(total, was);
  }));
  document.querySelectorAll(".bars [data-day]").forEach(b => (b.onclick = () => { view.day = view.day === b.dataset.day ? "" : b.dataset.day; renderToday(); moveHero(total); }));
  document.getElementById("daybk")?.addEventListener("click", () => { view.day = ""; renderToday(); moveHero(total); });
  document.getElementById("allsales")?.addEventListener("click", () => { view.allSales = true; renderToday(); });
  document.querySelectorAll("[data-go]").forEach(b => (b.onclick = () => document.querySelector(`nav.tabs [data-t="${b.dataset.go}"]`).click()));
  view.total = total;
  document.querySelectorAll("#main .trow[data-u]").forEach(el => (el.onclick = () => receiptSheet(S.records["sale:" + el.dataset.u], true)));
  document.getElementById("syncbtn").onclick = async () => {
    try { const n = await syncNow(); toast(n ? `Synced, ${n} updates came in` : "Synced"); } catch (e) { toast(e.message); }
    render();
  };
}

/* ------------------------------------------------------------ website delivery (owner only) */
// Stored as the "delivery" setting: {mode: off|areas|flat|free|rider, flat_fee, areas:[{name, fee}]}.
// The website reads it; the shop PC ignores it.
const DEL_MODES = { off: "No delivery, pickup only", areas: "A fee for each area", flat: "One flat fee", free: "Free delivery", rider: "Fee varies: agree it by phone" };
function deliverySetting() {
  const v = setting("delivery", null);
  return v && typeof v === "object" ? v : { mode: "off", flat_fee: "0", areas: [] };
}
function deliverySummary() {
  const d = deliverySetting();
  if (d.mode === "areas") return (d.areas || []).length ? (d.areas || []).map(a => `${a.name} ${moneyNice(toCents(a.fee))}`).join(", ") : "Fee for each area, but no areas yet.";
  if (d.mode === "flat") return `${DEL_MODES.flat}: ${moneyNice(toCents(d.flat_fee) ?? 0n)}`;
  return DEL_MODES[d.mode] || DEL_MODES.off;
}
function deliverySheet() {
  const d = deliverySetting();
  const bg = sheet(`<h2>Website delivery</h2>
    <div class="modes">${Object.entries(DEL_MODES).map(([k, t]) => `<label><input type="radio" name="dm" value="${k}" ${d.mode === k ? "checked" : ""}> ${t}</label>`).join("")}</div>
    <div id="dm-areas"><label>Areas and fees, one per line</label><textarea id="areas" rows="8" placeholder="Osu 20\nEast Legon 30\nTema 40">${esc((d.areas || []).map(a => `${a.name} ${a.fee}`).join("\n"))}</textarea>
      <button type="button" class="btn ghost wide" id="sugareas" style="margin-top:8px">Fill in suggested Accra areas</button>
      <div class="muted" style="font-size:13px;margin-top:6px">Suggestions only: check each fee against what your rider charges, change or delete lines, then Save.</div></div>
    <div id="dm-flat"><label>Delivery fee (${CURRENCY})</label><input id="flat" inputmode="decimal" value="${esc(d.flat_fee && d.flat_fee !== "0" ? d.flat_fee : "")}"></div>
    <p class="error" id="derr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div>`);
  const mode = () => bg.querySelector('input[name="dm"]:checked')?.value || "off";
  const show = () => { bg.querySelector("#dm-areas").hidden = mode() !== "areas"; bg.querySelector("#dm-flat").hidden = mode() !== "flat"; };
  bg.querySelectorAll('input[name="dm"]').forEach(r => (r.onchange = show)); show();
  bg.querySelector("#sugareas").onclick = () => {
    const ta = bg.querySelector("#areas");
    if (ta.value.trim() && !confirm("Replace the areas you typed with the suggested list?")) return;
    ta.value = SUGGESTED_AREAS.join("\n");
  };
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = () => {
    const err = t => (bg.querySelector("#derr").textContent = t);
    const value = { mode: mode(), flat_fee: "0", areas: [] };
    if (value.mode === "areas") {
      for (const raw of bg.querySelector("#areas").value.split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        const m = line.match(/^(.*?)[\s:,\-–]+(?:GHS|GH₵|₵)?\s*(\d+(?:\.\d{1,2})?)$/i);
        if (!m || !m[1].trim()) return err(`"${line}" needs an area name and a fee, like "Osu 20".`);
        value.areas.push({ name: m[1].trim().slice(0, 60), fee: fixed(toCents(m[2])) });
      }
      if (!value.areas.length) return err("Add at least one area, like \"Osu 20\".");
    }
    if (value.mode === "flat") {
      const c = toCents(bg.querySelector("#flat").value);
      if (c === null) return err("The fee must be a number, like 20.");
      value.flat_fee = fixed(c);
    }
    const rec = { kind: "setting", uid: "delivery", updated_at: nowUtc(), device: S.device, data: { value } };
    S.records["setting:delivery"] = rec;
    S.outbox.push(rec);
    save();
    bg.remove();
    renderMain(); backgroundSync();
    toast("Saved. The website shows it within a minute.");
  };
}

// Suggested starting fees for Accra, roughly by distance from the city centre. The owner edits them before saving.
const SUGGESTED_AREAS = ["Accra Central 25", "Osu 30", "Labone 30", "Cantonments 30", "Airport Residential 35", "Dzorwulu 35", "Achimota 40", "Dansoman 40",
  "East Legon 40", "Spintex 45", "Teshie 45", "Madina 45", "Adenta 50", "Tema 60", "Kasoa 60"];

/* ------------------------------------------------------------ gifts, hampers and bulk prices (owner only)
   Stored as the "extras" setting. The website and the shop-orders server both price orders from it:
     gift: {on, wrap_fee}                                 gift wrap at checkout (the card message is always free)
     hamper: {on, fee, box_words, items:[{name, price}], baskets?:[{name, image, sizes:[{name, price}]}]}
                                                         build-your-own hamper: a basket (or, with no baskets, a box from the shop) + fillers + packing fee
     bulk: {on, words, tiers:[{min, off}]}                 off% per piece when a customer buys min+ of one product
     inside: {product uid: ["item", ...]}                 what's inside each ready-made hamper, listed on the website
   Until the owner saves, the suggested values below apply (the same ones the website uses). */
const EXTRAS_DEFAULT = { gift: { on: true, wrap_fee: "10.00" }, hamper: { on: true, fee: "20.00", box_words: "box", items: [] },
  bulk: { on: true, words: "bag, box", tiers: [{ min: 50, off: 5 }, { min: 100, off: 10 }, { min: 500, off: 15 }] } };
const SUGGESTED_FILLERS = ["Ferrero Rocher (16 pcs) 120", "Assorted chocolates 80", "Red wine 150", "Non-alcoholic wine 90", "Scented candle 60", "Mug 45",
  "Teddy bear 80", "Fresh flowers 100", "Biscuits and cookies 50", "Greeting card 15"];
function extrasSetting() {
  const v = setting("extras", null);
  return v && typeof v === "object" ? { ...EXTRAS_DEFAULT, ...v } : EXTRAS_DEFAULT;
}
function extrasSummary() {
  const x = extrasSetting(), out = [];
  out.push(x.gift?.on ? `Gift wrap ${CURRENCY} ${x.gift.wrap_fee}` : "Gift wrap off");
  const n = (x.hamper?.items || []).length;
  const bk = hamperBaskets(x), bkOpen = bk.reduce((k, b) => k + b.sizes.filter(z => !z.price).length, 0);
  if (x.hamper?.on && bk.length) out.push(`Hamper baskets: ${bk.map(b => b.name).join(", ")}${bkOpen ? `, ${bkOpen} sizes still without a price` : ""}`);
  out.push(!x.hamper?.on ? "Hamper builder off" : n ? `Hamper builder on, ${n} items to choose from${(k => k ? `, ${k} still without a price` : "")((x.hamper?.items || []).filter(i => !i.price).length)}` : "Hamper builder: add items to switch it on");
  const ready = Object.values(x.inside || {}).filter(l => Array.isArray(l) && l.length).length;
  if (ready) out.push(`${ready} ready-made hamper${ready > 1 ? "s" : ""} show what's inside`);
  out.push(x.bulk?.on && (x.bulk.tiers || []).length ? `Bulk prices: ${(x.bulk.tiers || []).map(t => `${t.min}+ ${t.off}% off`).join(", ")}` : "Bulk prices off");
  return out.join(". ") + (setting("extras", null) ? "." : ". (Suggested settings, not saved yet.)");
}
// The owner's hamper baskets (extras.hamper.baskets): when set, customers pick one of these, in a size, instead of a box.
const hamperBaskets = x => (Array.isArray(x.hamper?.baskets) ? x.hamper.baskets : []).filter(b => b && b.name && Array.isArray(b.sizes));
// Ready-made hampers and packages: products whose category or name says hamper or package.
const readyHampers = () => products().filter(p => /hamper|package/i.test(`${p.data.name} ${p.data.category || ""}`));
// Hamper photos: the website's own /img/products/ photos, product photos, or ones uploaded here (the shop's promos storage).
const hPhoto = u => photoUrl(u) || (typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "");
const NEW_BASKET_SIZES = ["Small", "Medium", "Large"];
const CAMERA_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>`;
function extrasSheet() {
  const x = extrasSetting(), inside = x.inside && typeof x.inside === "object" ? x.inside : {};
  const oldItems = (x.hamper?.items || []).filter(i => i && i.name), oldBaskets = hamperBaskets(x), dropped = [];
  const photoBtn = (img, label) => `<label class="xphoto${img ? " has" : ""}" title="${img ? "Change photo" : "Add a photo"}">
      ${img ? `<img src="${esc(img)}" alt="">` : CAMERA_ICON}<span>${img ? "Change" : "Photo"}</span>
      <input type="file" class="f-photo" accept="image/jpeg,image/png,image/webp" aria-label="${esc(label)}"></label>`;
  const itemRow = (it, i) => `<div class="xitem${it.price ? "" : " ask"}" data-i="${i}">
      ${photoBtn(hPhoto(it.image), `Photo for ${it.name || "new item"}`)}
      <div class="xfields"><input class="f-name" maxlength="60" value="${esc(it.name || "")}" placeholder="Item name, like Milo (one tin)" aria-label="Item name">
        <div class="xprice"><span>${CURRENCY}</span><input class="f-price" inputmode="decimal" value="${esc(it.price || "")}" placeholder="Price on call" aria-label="Price"></div></div>
      <button type="button" class="xdel" aria-label="Remove ${esc(it.name || "this item")}">×</button></div>`;
  const basketCard = (b, i) => `<div class="xbasket" data-i="${i}">
      <div class="xbtop">${photoBtn(hPhoto(b.image), `Photo for ${b.name || "new basket"}`)}
        <div class="xfields"><label>Basket name</label><input class="f-name" maxlength="40" value="${esc(b.name || "")}" placeholder="e.g. Round basket"></div>
        <button type="button" class="xdel" aria-label="Remove ${esc(b.name || "this basket")}">×</button></div>
      <div class="xsizes">${(b.sizes || []).map((z, j) => `<div><label>${esc(z.name)}</label><div class="xprice"><span>${CURRENCY}</span><input class="f-size" data-z="${j}" inputmode="decimal" value="${esc(z.price || "")}" placeholder="On call" aria-label="${esc(`${b.name || "Basket"} ${z.name} price`)}"></div></div>`).join("")}</div></div>`;
  const bg = sheet(`<h2>Gifts, hampers and bulk prices</h2>
    <p class="muted" style="margin:0 0 8px">Each basket and item has its photo, name and price. Leave a price empty and the website shows "Price on call".</p>
    <nav class="xjump"><a href="#xs-fees">Fees</a><a href="#xs-baskets">Baskets</a><a href="#xs-items">Hamper items</a>${readyHampers().length ? `<a href="#xs-ready">Ready hampers</a>` : ""}<a href="#xs-bulk">Bulk prices</a></nav>
    <section class="xsec" id="xs-fees"><h3>Gift wrap and packing</h3>
      <div class="xgrid2">
        <div><label class="check"><input type="checkbox" id="g-on" ${x.gift?.on ? "checked" : ""}> Offer gift wrap at checkout</label>
          <label>Gift wrap price</label><div class="xprice"><span>${CURRENCY}</span><input id="g-fee" inputmode="decimal" value="${esc(x.gift?.wrap_fee || "")}"></div></div>
        <div><label class="check"><input type="checkbox" id="h-on" ${x.hamper?.on ? "checked" : ""}> Show "Make your own hamper"</label>
          <label>Packing fee per hamper</label><div class="xprice"><span>${CURRENCY}</span><input id="h-fee" inputmode="decimal" value="${esc(x.hamper?.fee || "")}"></div></div>
      </div>
      <div class="muted xnote">Customers can always add a free message for the card. It shows in the order note.</div></section>
    <section class="xsec" id="xs-baskets"><h3>Hamper baskets <small id="xb-count"></small></h3>
      <div class="muted xnote" style="margin-top:0">Customers pick one of these, in a size, for their hamper.</div>
      <div id="xbaskets">${oldBaskets.map(basketCard).join("")}</div>
      <div id="xboxwords" ${oldBaskets.length ? "hidden" : ""}><label>With no baskets, customers choose a box from the shop: categories containing</label><input id="h-box" value="${esc(x.hamper?.box_words || "")}" placeholder="box"></div>
      <button type="button" class="btn ghost wide" id="xb-add">+ Add a basket</button></section>
    <section class="xsec" id="xs-items"><h3>Things to put inside <small id="xi-count"></small></h3>
      <div class="xtools"><input id="xi-find" type="search" placeholder="Find an item" aria-label="Find an item">
        <label class="check xonly"><input type="checkbox" id="xi-ask"> Only items without a price</label></div>
      <div id="xitems">${oldItems.map(itemRow).join("")}</div>
      <p class="muted xnote" id="xi-none" hidden>No items match.</p>
      <button type="button" class="btn pink wide" id="xi-add">+ Add an item</button>
      ${oldItems.length ? "" : `<button type="button" class="btn ghost wide" id="h-sug" style="margin-top:8px">Fill in suggested items</button>`}
      <div class="muted xnote">Only list things you keep in stock. The builder appears on the website once there is at least one item.</div></section>
    ${readyHampers().length ? `<section class="xsec" id="xs-ready"><h3>Ready-made hampers: what's inside</h3>
      <div class="muted xnote" style="margin-top:0">The website lists these under each hamper. One item per line, like "Milk (3)". Leave empty to show nothing.</div>
      ${readyHampers().map(p => `<label>${esc(p.data.name)}</label><textarea data-in="${esc(p.uid)}" rows="4" placeholder="Towel set\nWine\nCornflakes">${esc((Array.isArray(inside[p.uid]) ? inside[p.uid] : []).join("\n"))}</textarea>`).join("")}</section>` : ""}
    <section class="xsec" id="xs-bulk"><h3>Bulk prices</h3>
      <label class="check"><input type="checkbox" id="b-on" ${x.bulk?.on ? "checked" : ""}> Give a discount per piece on big orders</label>
      <label>For categories containing (empty means everything)</label><input id="b-words" value="${esc(x.bulk?.words || "")}" placeholder="bag, box">
      <label>Discounts, one per line: pieces, then % off</label><textarea id="b-tiers" rows="4" placeholder="50 5\n100 10\n500 15">${esc((x.bulk?.tiers || []).map(t => `${t.min} ${t.off}`).join("\n"))}</textarea>
      <div class="muted xnote">"100 10" means: buy 100 or more of one product (all sizes together) and each piece is 10% cheaper.</div></section>
    <div class="xfoot"><p class="error" id="xerr"></p>
      <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div></div>`);
  bg.firstElementChild.classList.add("xsheet");
  const $s = q => bg.querySelector(q), err = t => ($s("#xerr").textContent = t);
  bg.querySelectorAll(".xjump a").forEach(a => (a.onclick = e => { e.preventDefault(); $s(a.getAttribute("href")).scrollIntoView({ behavior: "smooth", block: "start" }); }));
  // Photos: a picked file shows at once and is uploaded on Save.
  const wirePhoto = row => {
    const inp = row.querySelector(".f-photo"), box = inp.closest(".xphoto");
    inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      if (f.size > 10 * 1024 * 1024) { inp.value = ""; return err("That photo is over 10 MB. Please choose a smaller one."); }
      err(""); row._file = f;
      box.classList.add("has"); box.querySelector("img, svg")?.remove();
      box.insertAdjacentHTML("afterbegin", `<img src="${URL.createObjectURL(f)}" alt="">`); box.querySelector("span").textContent = "Change";
    };
  };
  // Counts and the "find" filter for the items list.
  const refresh = () => {
    const rows = [...bg.querySelectorAll(".xitem")], q = $s("#xi-find").value.trim().toLowerCase(), onlyAsk = $s("#xi-ask").checked;
    let shown = 0;
    for (const r of rows) {
      const ask = !r.querySelector(".f-price").value.trim();
      r.classList.toggle("ask", ask);
      const hide = (q && !r.querySelector(".f-name").value.toLowerCase().includes(q)) || (onlyAsk && !ask);
      r.hidden = hide && !r.classList.contains("fresh"); if (!r.hidden) shown++;
    }
    const open = rows.filter(r => r.classList.contains("ask")).length;
    $s("#xi-count").textContent = `${rows.length} item${rows.length === 1 ? "" : "s"}${open ? ` · ${open} on call` : ""}`;
    $s("#xi-none").hidden = !rows.length || shown > 0;
    const bks = bg.querySelectorAll(".xbasket");
    $s("#xb-count").textContent = bks.length ? `${bks.length} basket${bks.length === 1 ? "" : "s"}` : "";
    $s("#xboxwords").hidden = bks.length > 0;
  };
  const wireItem = row => {
    wirePhoto(row);
    row.querySelector(".f-price").oninput = refresh;
    row.querySelector(".xdel").onclick = () => {
      const it = oldItems[row.dataset.i], name = row.querySelector(".f-name").value.trim();
      if (name && !confirm(`Remove "${name}" from the hamper items?`)) return;
      if (it && it.path) dropped.push(it.path);
      row.remove(); refresh();
    };
  };
  const wireBasket = row => {
    wirePhoto(row);
    row.querySelector(".xdel").onclick = () => {
      const b = oldBaskets[row.dataset.i], name = row.querySelector(".f-name").value.trim();
      if (name && !confirm(`Remove the "${name}"? Customers won't be able to pick it.`)) return;
      if (b && b.path) dropped.push(b.path);
      row.remove(); refresh();
    };
  };
  bg.querySelectorAll(".xitem").forEach(wireItem);
  bg.querySelectorAll(".xbasket").forEach(wireBasket);
  $s("#xi-find").oninput = refresh; $s("#xi-ask").onchange = refresh;
  $s("#xi-add").onclick = () => {
    if (bg.querySelectorAll(".xitem").length >= 60) return err("Please keep the hamper list to 60 items or fewer.");
    $s("#xitems").insertAdjacentHTML("beforeend", itemRow({}, "new"));
    const row = $s("#xitems").lastElementChild; row.classList.add("fresh"); wireItem(row); refresh();
    row.scrollIntoView({ behavior: "smooth", block: "center" }); row.querySelector(".f-name").focus({ preventScroll: true });
  };
  $s("#xb-add").onclick = () => {
    if (bg.querySelectorAll(".xbasket").length >= 8) return err("You can list up to 8 baskets.");
    $s("#xbaskets").insertAdjacentHTML("beforeend", basketCard({ sizes: NEW_BASKET_SIZES.map(name => ({ name, price: "" })) }, "new"));
    const row = $s("#xbaskets").lastElementChild; wireBasket(row); refresh();
    row.scrollIntoView({ behavior: "smooth", block: "center" }); row.querySelector(".f-name").focus({ preventScroll: true });
  };
  if ($s("#h-sug")) $s("#h-sug").onclick = () => {
    for (const line of SUGGESTED_FILLERS) {
      const m = line.match(/^(.*) (\d+)$/);
      $s("#xitems").insertAdjacentHTML("beforeend", itemRow({ name: m[1], price: m[2] }, "new"));
      wireItem($s("#xitems").lastElementChild);
    }
    $s("#h-sug").remove(); refresh();
  };
  refresh();
  $s("#cancel").onclick = () => bg.remove();
  $s("#ok").onclick = async () => {
    err("");
    const price = (v, what) => { v = v.trim().replace(/^(GHS|GH₵|₵)\s*/i, "").replace(/,/g, ""); if (!v) return ""; const c = toCents(v); if (c === null || c < 0n) throw new Error(`Type the price for ${what} as a number, like 40, or leave it empty.`); return fixed(c); };
    const uploads = [];
    let items, baskets, wrapFee, hfee;
    try {
      const wrap = price($s("#g-fee").value, "gift wrap");
      if ($s("#g-on").checked && !wrap) throw new Error("Type the gift wrap price, like 10.");
      wrapFee = wrap || "0.00"; hfee = price($s("#h-fee").value, "the packing fee") || "0.00";
      items = [];
      for (const row of bg.querySelectorAll(".xitem")) {
        const name = row.querySelector(".f-name").value.trim().slice(0, 60), p = row.querySelector(".f-price").value;
        if (!name && !p.trim() && !row._file) continue; // empty new row
        if (!name) throw new Error("Every hamper item needs a name.");
        if (items.some(i => i.name.toLowerCase() === name.toLowerCase())) throw new Error(`"${name}" is listed twice.`);
        const old = oldItems[row.dataset.i] || {};
        const it = { ...old, name, price: price(p, name) };
        items.push(it); if (row._file) uploads.push({ t: it, f: row._file, name });
      }
      if (items.length > 60) throw new Error("Please keep the hamper list to 60 items or fewer.");
      baskets = [];
      for (const row of bg.querySelectorAll(".xbasket")) {
        const name = row.querySelector(".f-name").value.trim().slice(0, 40), old = oldBaskets[row.dataset.i];
        if (!name) throw new Error("Every basket needs a name.");
        if (baskets.some(b => b.name.toLowerCase() === name.toLowerCase())) throw new Error(`There are two baskets called "${name}".`);
        const sizes = (old ? old.sizes : NEW_BASKET_SIZES.map(n => ({ name: n }))).map((z, j) => ({ ...z, price: price(row.querySelector(`[data-z="${j}"]`).value, `${name}, ${z.name}`) }));
        const b = { ...(old || {}), name, image: old?.image || "", sizes };
        if (!b.image && !row._file) throw new Error(`Add a photo for the ${name}, so customers can see it.`);
        baskets.push(b); if (row._file) uploads.push({ t: b, f: row._file, name, basket: true });
      }
    } catch (e) { return err(e.message); }
    const tiers = [];
    for (const raw of $s("#b-tiers").value.split("\n")) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^(\d+)\D+(\d+)\s*%?(?:\s*off)?$/i);
      if (!m || Number(m[1]) < 2 || Number(m[2]) < 1 || Number(m[2]) > 90) return err(`"${line}" should be pieces then % off, like "100 10".`);
      tiers.push({ min: Number(m[1]), off: Number(m[2]) });
    }
    tiers.sort((a, b) => a.min - b.min);
    if ($s("#b-on").checked && !tiers.length) return err("Add at least one bulk discount, like \"100 10\", or untick bulk prices.");
    const ins = {};
    for (const [uid, l] of Object.entries(inside)) if (Array.isArray(l) && l.length && !bg.querySelector(`[data-in="${uid}"]`)) ins[uid] = l; // hampers not shown here keep their list
    for (const t of bg.querySelectorAll("[data-in]")) {
      const l = t.value.split("\n").map(s => s.trim().slice(0, 80)).filter(Boolean);
      if (l.length > 40) return err("Please keep each hamper's list to 40 lines or fewer.");
      if (l.length) ins[t.dataset.in] = l;
    }
    const btn = $s("#ok"); btn.disabled = true;
    try {
      let n = 0;
      for (const u of uploads) {
        btn.textContent = `Uploading photo ${++n} of ${uploads.length}…`;
        const f = await prepImage(u.f, 900);
        const sg = await media("sign", { type: f.type });
        let put;
        try { put = await fetch(sg.upload_url, { method: "PUT", headers: { "Content-Type": f.type, apikey: ONLINE_KEY }, body: f }); }
        catch (e) { throw new Error("The upload stopped. Check your internet and try again."); }
        if (!put.ok) throw new Error(`The photo for ${u.name} didn't upload (${put.status}). Try a smaller photo.`);
        if (u.t.path) dropped.push(u.t.path);
        u.t.image = sg.public_url; u.t.path = sg.path;
      }
    } catch (e) { btn.disabled = false; btn.textContent = "Save"; return err(e.message); }
    const kept = setting("extras", null);
    const value = { ...(kept && typeof kept === "object" ? kept : {}),
      inside: ins,
      gift: { on: $s("#g-on").checked, wrap_fee: wrapFee },
      hamper: { ...(x.hamper || {}), on: $s("#h-on").checked, fee: hfee, box_words: $s("#h-box").value.trim().slice(0, 80) || x.hamper?.box_words || "box", items, ...(baskets.length ? { baskets } : {}) },
      bulk: { on: $s("#b-on").checked, words: $s("#b-words").value.trim().slice(0, 80), tiers },
    };
    if (!baskets.length) delete value.hamper.baskets;
    const rec = { kind: "setting", uid: "extras", updated_at: nowUtc(), device: S.device, data: { value } };
    S.records["setting:extras"] = rec;
    S.outbox.push(rec);
    save();
    for (const path of dropped) media("delete", { path }).catch(() => {});
    bg.remove();
    renderMain(); backgroundSync();
    toast("Saved. The website shows it within a minute.");
  };
}

/* ------------------------------------------------------------ sales insights (owner only)
   Worked out on this phone from the synced sales; nothing is sent anywhere. A sale counts as "Website" when it
   came from a website order (paid online, or rung up from the Orders tab), otherwise as "Shop". */
const INS_PERIODS = [["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["365", "12 months"]];
const NOT_PRODUCTS = new Set(["delivery", "booking", "giftwrap", "hamper", "hamper-item"]);
const isWeb = d => d.staff_uid === "website" || /^Web order /.test(String(d.reference || ""));
function insightsSheet(days = "30") {
  const n = Number(days), now = new Date();
  const dayKey = d => localStamp(d).slice(0, 10);
  const start = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1)));
  const prevStart = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (2 * n - 1)));
  const live = sales().filter(s => !s.data.voided);
  const cur = live.filter(s => s.data.created_at.slice(0, 10) >= start);
  const prev = live.filter(s => { const d = s.data.created_at.slice(0, 10); return d >= prevStart && d < start; });
  const sum = l => l.reduce((a, s) => a + (toCents(s.data.total) ?? 0n), 0n);
  const total = sum(cur), prevTotal = sum(prev);
  const change = prevTotal > 0n ? Math.round(Number((total - prevTotal) * 1000n / prevTotal) / 10) : null;
  const web = sum(cur.filter(s => isWeb(s.data))), shop = total - web;
  const pct = (a, b) => (b > 0n ? Math.round(Number(a * 1000n / b) / 10) : 0);
  // best sellers by money taken; hamper boxes and items are grouped under their own names
  const items = {};
  for (const s of cur) for (const it of s.data.items || []) {
    if (NOT_PRODUCTS.has(it.product_uid)) continue;
    const name = String(it.name).replace(/^Hamper \d+ box: /, "");
    const e = items[name] || (items[name] = { qty: 0, cents: 0n });
    e.qty += Number(it.quantity) || 0; e.cents += toCents(it.line_total) ?? 0n;
  }
  const best = Object.entries(items).sort((a, b) => (b[1].cents > a[1].cents ? 1 : b[1].cents < a[1].cents ? -1 : 0)).slice(0, 10);
  const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const byDay = DAYS.map(() => ({ c: 0n, n: 0 })), byHour = Array.from({ length: 24 }, () => ({ c: 0n, n: 0 }));
  for (const s of cur) {
    const t = s.data.created_at, d = new Date(t.slice(0, 10) + "T12:00:00"), h = Number(t.slice(11, 13));
    const v = toCents(s.data.total) ?? 0n, wd = (d.getDay() + 6) % 7;
    byDay[wd].c += v; byDay[wd].n++;
    if (h >= 0 && h < 24) { byHour[h].c += v; byHour[h].n++; }
  }
  // trend: one bar per day (7 and 30 days) or per week (90 days, 12 months)
  const step = n <= 30 ? 1 : 7, trend = [];
  for (let i = n - 1; i >= 0; i -= step) {
    const a = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
    const b = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, i - step + 1)));
    const l = cur.filter(s => { const d = s.data.created_at.slice(0, 10); return d >= a && d <= b; });
    trend.push({ label: step === 1 ? a : `${a} to ${b}`, short: a.slice(8, 10) + "/" + a.slice(5, 7), c: sum(l), n: l.length });
  }
  const every = Math.ceil(trend.length / 7); trend.forEach((x, i) => { if ((trend.length - 1 - i) % every) x.short = ""; });
  const hours = byHour.map((x, h) => ({ ...x, h })).filter((x, h) => x.n || (h >= 7 && h <= 21));
  const maxOf = l => l.reduce((m, x) => (x.c > m ? x.c : m), 0n);
  const h = (c, m) => (m > 0n ? Math.max(c > 0n ? 3 : 0, Number(c * 1000n / m) / 10) : 0);
  const cols = (list, label, tip) => { const m = maxOf(list); return `<div class="ins-cols" style="--n:${list.length}">${list.map(x =>
    `<div class="ins-col" tabindex="0" title="${esc(tip(x))}"><i style="height:${h(x.c, m)}%"></i><span>${esc(label(x))}</span></div>`).join("")}</div>`; };
  const peakDay = byDay.reduce((b, x, i) => (x.c > byDay[b].c ? i : b), 0);
  const peakHour = byHour.reduce((b, x, i) => (x.c > byHour[b].c ? i : b), 0);
  const hr = x => `${x % 12 || 12}${x < 12 ? "am" : "pm"}`;
  const bestMax = best.length ? best[0][1].cents : 0n;
  const bg = sheet(`<h2>Sales insights</h2>
    <div class="chips" id="insp">${INS_PERIODS.map(([k, t]) => `<button data-d="${k}" class="${k === days ? "on" : ""}">${t}</button>`).join("")}</div>
    ${!cur.length ? `<div class="empty">No sales in the last ${esc(INS_PERIODS.find(p => p[0] === days)[1])}.</div>` : `
    <div class="ins-kpis"><div><small>Sales</small><b>${moneyNice(total)}</b>${change === null ? "" : `<em class="${change >= 0 ? "up" : "down"}">${change >= 0 ? "▲" : "▼"} ${Math.abs(change)}% vs the ${n} days before</em>`}</div>
      <div><small>Number of sales</small><b>${cur.length}</b></div><div><small>Average sale</small><b>${moneyNice(total / BigInt(cur.length))}</b></div></div>
    <h3>Website and shop</h3>
    <div class="ins-split" role="img" aria-label="Website ${pct(web, total)}%, shop ${pct(shop, total)}%">${web > 0n ? `<i class="w" style="flex:${Number(web)}"></i>` : ""}${shop > 0n ? `<i class="s" style="flex:${Number(shop)}"></i>` : ""}</div>
    <div class="ins-legend"><span><i class="w"></i>Website <b>${moneyNice(web)}</b> · ${pct(web, total)}%</span><span><i class="s"></i>Shop <b>${moneyNice(shop)}</b> · ${pct(shop, total)}%</span></div>
    <h3>Sales over time</h3>${cols(trend, x => x.short, x => `${x.label}: ${moneyNice(x.c)}, ${x.n} sale${x.n === 1 ? "" : "s"}`)}
    <h3>Best sellers</h3>${best.length ? `<div class="ins-best">${best.map(([name, e], i) => `<div class="ins-row"><span class="ins-nm">${i + 1}. ${esc(name)}<small>${e.qty} sold</small></span><b>${moneyNice(e.cents)}</b>
      <i style="width:${h(e.cents, bestMax)}%"></i></div>`).join("")}</div>` : `<div class="muted">No items sold yet.</div>`}
    <h3>Busiest days</h3><div class="muted ins-note">Most money comes in on <b>${DAYS[peakDay]}</b>.</div>
    ${cols(byDay.map((x, i) => ({ ...x, d: DAYS[i] })), x => x.d, x => `${x.d}: ${moneyNice(x.c)}, ${x.n} sale${x.n === 1 ? "" : "s"}`)}
    <h3>Busiest hours</h3><div class="muted ins-note">The busiest hour is <b>${hr(peakHour)} to ${hr((peakHour + 1) % 24)}</b>.</div>
    ${cols(hours, x => (x.h % 3 === 0 ? hr(x.h) : ""), x => `${hr(x.h)} to ${hr((x.h + 1) % 24)}: ${moneyNice(x.c)}, ${x.n} sale${x.n === 1 ? "" : "s"}`)}
    <div class="muted ins-note">Tap a bar to see its amount. Undone sales are left out.</div>`}
    <button class="btn ghost wide" id="insclose" style="margin-top:14px">Close</button>`);
  bg.classList.add("ins");
  bg.querySelectorAll("#insp [data-d]").forEach(b => (b.onclick = () => { bg.remove(); insightsSheet(b.dataset.d); }));
  bg.querySelectorAll(".ins-col").forEach(c => (c.onclick = () => toast(c.title)));
  bg.querySelector("#insclose").onclick = () => bg.remove();
}

/* ------------------------------------------------------------ website visitors (owner only)
   Counted on the server without cookies or names (see shop-orders /visit). "Who to follow up" lists only people
   who left their own name and phone on the website (an order, booking or chat) and haven't finished, ranked by
   simple rules: Hot = worth a call today, Warm = this week, Cold = a gentle reminder. Needs internet. */
let visitsCache = null; // {at, data}
async function loadVisits(fresh = false) {
  if (!fresh && visitsCache && Date.now() - visitsCache.at < 120000) return visitsCache.data;
  const res = await fetch(`${ONLINE_URL}/functions/v1/shop-orders/visits`, {
    method: "POST", headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ device_key: S.key, session: syncToken() }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Could not load the website numbers (${res.status}).`);
  visitsCache = { at: Date.now(), data: out };
  return out;
}
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
async function visitsLine() {
  const el = document.getElementById("visline");
  if (!el || !navigator.onLine) return;
  try {
    const v = await loadVisits();
    const hot = v.leads.filter(l => l.level === "hot").length;
    const line = `${plural(v.today.visits, "visit")} today, ${v.week.visits} this week. ${v.leads.length ? `${plural(v.leads.length, "person", "people")} to follow up${hot ? `, ${hot} hot` : ""}.` : "Nobody to follow up right now."}`;
    const now = document.getElementById("visline"); if (now) now.textContent = line;
  } catch (e) { const now = document.getElementById("visline"); if (now) now.textContent = e.message === "Failed to fetch" ? "No internet. Try again later." : e.message; }
}
const LEVELS = { hot: ["Hot", "due"], warm: ["Warm", "del"], cold: ["Cold", "gone"] };
const COUNTRY = { GH: "Ghana", US: "USA", GB: "UK", NG: "Nigeria", CA: "Canada", DE: "Germany", FR: "France", ZA: "South Africa", KE: "Kenya", CI: "Côte d'Ivoire", TG: "Togo" };
function leadHtml(l) {
  const [word, cls] = LEVELS[l.level] || LEVELS.cold;
  const v = l.visit;
  const trail = v ? [v.looked_at.length ? `Looked at ${v.looked_at.join(", ")}` : "", v.used_builder ? "used the hamper builder" : "",
    v.from && v.from !== "Direct" ? `came from ${v.from}` : "", v.device ? `on a ${v.device}` : ""].filter(Boolean).join(" · ") : "";
  return `<div class="panel lead"><div class="rev-top"><b>${esc(l.name || "No name given")}</b><span class="chip ${cls}">${word}</span></div>
    ${l.reasons.map(r => `<div class="muted">${esc(r)}</div>`).join("")}
    ${trail ? `<div class="muted small" style="margin-top:4px">${esc(trail[0].toUpperCase() + trail.slice(1))}</div>` : ""}
    ${l.phone ? `<div class="bkcontact" style="margin-top:8px"><a href="tel:${esc(l.phone)}">Call ${esc(l.phone)}</a><a href="${esc(waTo(l.phone))}" target="_blank" rel="noopener">WhatsApp</a></div>` : ""}</div>`;
}
async function visitsSheet() {
  if (!navigator.onLine) return toast("Connect to the internet to see website visits.");
  let v;
  try { v = await loadVisits(true); } catch (e) { return toast(e.message === "Failed to fetch" ? "No internet. Try again." : e.message); }
  const w = v.week, max = Math.max(1, ...v.days.map(d => d.visits));
  const every = Math.ceil(v.days.length / 7);
  const row = (name, n) => `<div class="sale"><span>${esc(name)}</span><b>${n}</b></div>`;
  const list = (l, name = x => x.name) => l.length ? l.map(x => row(name(x), x.n)).join("") : `<div class="muted">Nothing yet.</div>`;
  const steps = [["Looked at a product", w.steps.product], ["Used the hamper builder", w.steps.builder], ["Added to cart", w.steps.cart], ["Opened checkout", w.steps.checkout], ["Ordered", w.steps.order]];
  const bg = sheet(`<h2>Website visitors</h2>
    <div class="ins-kpis"><div><small>Visits today</small><b>${v.today.visits}</b></div><div><small>Last 7 days</small><b>${w.visits}</b></div><div><small>Ordered, booked or messaged</small><b>${w.contacted}</b></div></div>
    <h3>Visits per day</h3><div class="ins-cols" style="--n:${v.days.length}">${v.days.map((d, i) => `<div class="ins-col" tabindex="0" title="${esc(d.day)}: ${plural(d.visits, "visit")}"><i style="height:${d.visits ? Math.max(3, d.visits * 100 / max) : 0}%"></i><span>${(v.days.length - 1 - i) % every ? "" : d.day.slice(8, 10) + "/" + d.day.slice(5, 7)}</span></div>`).join("")}</div>
    <h3>Who to follow up</h3>
    ${v.leads.length ? v.leads.map(leadHtml).join("") : `<div class="muted">Nobody right now. This lists people who left their name and phone on the website (an order, booking or chat) and haven't finished.</div>`}
    <h3>The last 7 days, step by step</h3>${steps.map(([t, n]) => row(t, n)).join("")}
    ${w.left_with_cart ? `<div class="muted ins-note">${plural(w.left_with_cart, "visitor")} added to the cart and left without ordering or messaging. They didn't leave a name, so they can't be contacted.</div>` : ""}
    <h3>Most viewed products</h3>${list(v.top_products)}
    <h3>Where visitors came from</h3>${list(v.sources)}
    <h3>Phone or computer</h3>${list(v.devices, x => x.name === "phone" ? "Phone" : x.name === "computer" ? "Computer" : x.name)}
    <h3>Countries</h3>${list(v.countries, x => COUNTRY[x.name] || x.name)}
    <div class="muted ins-note">Counted without cookies or names, and your staff phones aren't counted. A visit is one open browser tab, so one person can count twice. Kept for 90 days.</div>
    <button class="btn ghost wide" id="visclose" style="margin-top:14px">Close</button>`);
  bg.classList.add("ins");
  bg.querySelectorAll(".ins-col").forEach(c => (c.onclick = () => toast(c.title)));
  bg.querySelector("#visclose").onclick = () => bg.remove();
}

/* ------------------------------------------------------------ website MoMo payments (owner only) */
// Stored as the "momo" setting: {number, name, network}. With a number set, website customers can send
// the money by MoMo and type the transaction ID; staff confirm it in the Orders tab. The shop PC ignores it.
function momoSetting() {
  const v = setting("momo", null);
  return v && typeof v === "object" ? v : { number: "", name: "", network: "" };
}
function momoSummary() {
  const m = momoSetting();
  return m.number ? `Customers send MoMo to ${m.number}${m.name ? " (" + m.name + ")" : ""}${m.network ? ", " + m.network : ""}. You confirm each one in Orders.`
    : "Off. Set your MoMo number and customers can pay by MoMo transfer on the website.";
}
function momoSheet() {
  const m = momoSetting();
  const bg = sheet(`<h2>Website MoMo payments</h2>
    <p class="muted">Customers see this number at checkout, send the money, and type the transaction ID. Check it arrived before you confirm the order. Leave the number empty to switch this off.</p>
    <label>MoMo number</label><input id="mnum" type="tel" inputmode="tel" value="${esc(m.number)}" placeholder="024 000 0000">
    <label>Account name customers will see</label><input id="mname" value="${esc(m.name)}" placeholder="Lamat Boxes and Decor">
    <label>Network</label><select id="mnet">${["", "MTN", "Telecel", "AirtelTigo"].map(n => `<option value="${n}" ${m.network === n ? "selected" : ""}>${n || "Choose"}</option>`).join("")}</select>
    <p class="error" id="merr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div>`);
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = () => {
    const number = bg.querySelector("#mnum").value.trim().slice(0, 20), name = bg.querySelector("#mname").value.trim().slice(0, 80);
    if (number && number.replace(/\D/g, "").length < 9) return (bg.querySelector("#merr").textContent = "That MoMo number looks too short.");
    if (number && !name) return (bg.querySelector("#merr").textContent = "Type the account name, so customers can check they're paying the shop.");
    const rec = { kind: "setting", uid: "momo", updated_at: nowUtc(), device: S.device, data: { value: { number, name, network: bg.querySelector("#mnet").value } } };
    S.records["setting:momo"] = rec;
    S.outbox.push(rec);
    save();
    bg.remove();
    renderMain(); backgroundSync();
    toast(number ? "Saved. The website offers MoMo within a minute." : "MoMo payments switched off on the website.");
  };
}

/* ------------------------------------------------------------ message after an order (owner only) */
// Stored as the "contact" setting: {thanks, phone, whatsapp, address, hours, map}. The website shows it on the
// thank-you page, in the footer ("Where to find us") and on the help pages.
const DEFAULT_THANKS = "Your order has been received. We appreciate your business and will be in touch shortly.";
function contactSetting() {
  const v = setting("contact", null);
  const d = { thanks: "", phone: "", whatsapp: "", address: "", hours: "", map: "" };
  return v && typeof v === "object" ? { ...d, ...v } : d;
}
function contactSummary() {
  const c = contactSetting();
  return `“${c.thanks || DEFAULT_THANKS}”${c.phone ? ` · Call ${c.phone}` : ""}${c.whatsapp ? ` · WhatsApp ${c.whatsapp}` : ""}${c.address ? ` · ${c.address}` : " · No shop address yet"}`;
}
function contactSheet() {
  const c = contactSetting();
  const bg = sheet(`<h2>Shop contact details</h2>
    <p class="muted">Customers see this on the thank-you page after they order, with their order number and what happens next.</p>
    <label>Thank-you message</label><textarea id="cthanks" rows="3" maxlength="240" placeholder="${esc(DEFAULT_THANKS)}">${esc(c.thanks)}</textarea>
    <label>Shop phone number (for a Call button)</label><input id="cphone" type="tel" inputmode="tel" value="${esc(c.phone)}" placeholder="024 000 0000">
    <label>WhatsApp number (for a WhatsApp button)</label><input id="cwa" type="tel" inputmode="tel" value="${esc(c.whatsapp)}" placeholder="024 000 0000">
    <label>Shop address or area (shown as "Where to find us")</label><input id="caddr" maxlength="140" value="${esc(c.address)}" placeholder="e.g. Shop 12, Madina Market, Accra">
    <label>Opening hours</label><input id="chours" maxlength="120" value="${esc(c.hours)}" placeholder="e.g. Mon–Sat 8am–7pm, Sun closed">
    <label>Google Maps link <small>(optional)</small></label><input id="cmap" type="url" maxlength="300" value="${esc(c.map)}" placeholder="https://maps.app.goo.gl/…">
    <p class="error" id="cerr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div>`);
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = () => {
    const v = { thanks: bg.querySelector("#cthanks").value.trim().slice(0, 240), phone: bg.querySelector("#cphone").value.trim().slice(0, 20), whatsapp: bg.querySelector("#cwa").value.trim().slice(0, 20),
      address: bg.querySelector("#caddr").value.trim().slice(0, 140), hours: bg.querySelector("#chours").value.trim().slice(0, 120), map: bg.querySelector("#cmap").value.trim().slice(0, 300) };
    if (v.map && !/^https:\/\/\S+$/i.test(v.map)) return (bg.querySelector("#cerr").textContent = "The map link should start with https://");
    for (const n of [v.phone, v.whatsapp]) if (n && n.replace(/\D/g, "").length < 9) return (bg.querySelector("#cerr").textContent = `"${n}" looks too short for a phone number.`);
    const rec = { kind: "setting", uid: "contact", updated_at: nowUtc(), device: S.device, data: { value: v } };
    S.records["setting:contact"] = rec;
    S.outbox.push(rec);
    save();
    bg.remove();
    renderMain(); backgroundSync();
    toast("Saved. The website shows it within a minute.");
  };
}

/* ------------------------------------------------------------ about the CEO and social links (owner only) */
// Stored as the "about" setting: {ceo_name, ceo_title, ceo_line, photo_url, photo_path,
// social: {whatsapp, tiktok, instagram, facebook, snapchat, x}}. The website shows it above the footer.
const SOCIALS = [["whatsapp", "WhatsApp number", "024 123 4567"], ["tiktok", "TikTok", "@lamatboxes"], ["instagram", "Instagram", "@lamatboxes"],
  ["facebook", "Facebook page", "lamatboxes or a full link"], ["snapchat", "Snapchat", "@lamatboxes"], ["x", "X (Twitter)", "@lamatboxes"]];
function aboutSetting() {
  const v = setting("about", null);
  return v && typeof v === "object" ? { social: {}, ...v } : { ceo_name: "", ceo_title: "", ceo_line: "", photo_url: "", photo_path: "", social: {} };
}
function aboutSummary() {
  const a = aboutSetting(), n = SOCIALS.filter(([k]) => (a.social || {})[k]).length;
  return a.ceo_name || n ? `${a.ceo_name || "No CEO details yet"}${a.photo_url ? " · photo added" : ""} · ${n} social link${n === 1 ? "" : "s"}`
    : "Not set up yet. Add the CEO's photo, name and a short line, and your social media pages.";
}
function aboutSheet() {
  const a = aboutSetting(), soc = a.social || {};
  const wa = soc.whatsapp || contactSetting().whatsapp || "";
  const bg = sheet(`<h2>About the CEO</h2>
    ${a.photo_url ? `<img class="ceoprev" src="${esc(a.photo_url)}" alt="">` : ""}
    <label>${a.photo_url ? "Change photo" : "Photo"} (JPG or PNG)</label><input id="aphoto" type="file" accept="image/jpeg,image/png,image/webp">
    <label>Full name</label><input id="aname" maxlength="80" value="${esc(a.ceo_name)}" placeholder="e.g. Ama Mensah">
    <label>Title</label><input id="atitle" maxlength="60" value="${esc(a.ceo_title || "Founder & CEO")}">
    <label>A catchy line about her</label><textarea id="aline" rows="3" maxlength="200" placeholder="e.g. Every box we make carries a little care for your business.">${esc(a.ceo_line)}</textarea>
    <h3 style="margin:18px 0 4px">Social media</h3><p class="muted" style="margin:0 0 6px">Type the handle (like @lamatboxes) or paste the page link. Leave empty to hide an icon.</p>
    ${SOCIALS.map(([k, t, ph]) => `<label>${t}</label><input id="s-${k}" ${k === "whatsapp" ? 'type="tel" inputmode="tel"' : 'autocapitalize="off"'} value="${esc(k === "whatsapp" ? wa : soc[k] || "")}" placeholder="${esc(ph)}">`).join("")}
    <p class="error" id="aerr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div>`);
  const $b = q => bg.querySelector(q);
  $b("#cancel").onclick = () => bg.remove();
  $b("#ok").onclick = async () => {
    const err = t => ($b("#aerr").textContent = t);
    const social = {};
    for (const [k] of SOCIALS) {
      const v = $b("#s-" + k).value.trim().slice(0, 200);
      if (v && /^http/i.test(v) && !/^https:\/\/\S+$/i.test(v)) return err("Links must start with https://");
      if (k === "whatsapp" && v && !/^https/i.test(v) && v.replace(/\D/g, "").length < 9) return err("The WhatsApp number looks too short.");
      social[k] = v;
    }
    const value = { ...a, ceo_name: $b("#aname").value.trim(), ceo_title: $b("#atitle").value.trim(), ceo_line: $b("#aline").value.trim(), social };
    let f = $b("#aphoto").files[0];
    if (f) {
      if (f.size > 10 * 1024 * 1024) return err("That photo is over 10 MB. Please choose a smaller one.");
      const btn = $b("#ok"); btn.disabled = true; btn.textContent = "Uploading…";
      try {
        f = await prepImage(f, 1200);
        const sg = await media("sign", { type: f.type });
        let put;
        try { put = await fetch(sg.upload_url, { method: "PUT", headers: { "Content-Type": f.type, apikey: ONLINE_KEY }, body: f }); }
        catch (e) { throw new Error("The upload stopped. Check your internet and try again."); }
        if (!put.ok) throw new Error(`The upload failed (${put.status}). Try a smaller photo.`);
        const old = a.photo_path;
        value.photo_url = sg.public_url; value.photo_path = sg.path;
        if (old) media("delete", { path: old }).catch(() => {});
      } catch (e) { btn.disabled = false; btn.textContent = "Save"; return err(e.message); }
    }
    const rec = { kind: "setting", uid: "about", updated_at: nowUtc(), device: S.device, data: { value } };
    S.records["setting:about"] = rec;
    S.outbox.push(rec);
    save();
    bg.remove();
    renderMain(); backgroundSync();
    toast("Saved. The website shows it within a minute.");
  };
}

// A website address may end with " · Map: https://maps.google.com/?q=lat,lng" from the customer's map pin.
function addrHtml(a) {
  const m = String(a || "").match(/^(.*?)\s*·\s*Map:\s*(https:\/\/maps\.google\.com\/\?q=-?[\d.]+,-?[\d.]+)$/);
  return m ? `${esc(m[1])} <a class="maplink" href="${esc(m[2])}" target="_blank" rel="noopener">📍 Open in Maps</a>` : esc(a);
}

/* ------------------------------------------------------------ decor and picnic bookings (owner only) */
// Stored as the "bookings" setting: {intro, types: [{name, group, price, from, desc, photo_url, photo_path, hidden}]}.
// The website lists the setups; customers pick a date and time and send the booking on WhatsApp. The shop PC ignores it.
const SETUP_GROUPS = ["Decor", "Picnic", "Other"];
function bookingsSetting() {
  const v = setting("bookings", null);
  return v && typeof v === "object" && Array.isArray(v.types) ? v : { intro: "", types: [] };
}
function bookingsSummary() {
  const ts = bookingsSetting().types.filter(t => !t.hidden);
  return ts.length ? `${ts.length} setup${ts.length === 1 ? "" : "s"} on the website: ${ts.slice(0, 3).map(t => `${t.name} ${t.from ? "from " : ""}${moneyNice(toCents(t.price) ?? 0n)}`).join(", ")}${ts.length > 3 ? "…" : ""}. Bookings arrive on the shop WhatsApp.`
    : "Off. Add your decor and picnic setups with their prices, and customers can book a date on the website.";
}
// Until the owner adds their own photo, the website shows a matching stock photo for each setup (same rule as the website).
function stockSetup(t) {
  const n = `${t.name || ""} ${t.group || ""}`.toLowerCase(), has = (...w) => w.some(x => n.includes(x));
  if (has("picnic")) return `/img/setups/picnic-${has("propos") ? "proposal" : has("birthday") ? "birthday" : has("friend", "hangout", "group", "party") ? "friends" : "romantic"}.webp`;
  if (has("propos", "marry", "engage")) return "/img/setups/decor-proposal.webp";
  if (has("baby", "gender", "shower", "reveal")) return "/img/setups/decor-baby.webp";
  if (has("arch", "backdrop", "event", "balloon")) return "/img/setups/decor-arch.webp";
  if (has("birthday")) return "/img/setups/decor-birthday.webp";
  return "/img/setups/decor-surprise.webp";
}
const setupOwnPhoto = u => typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "";
const GROUP_TITLES = { Picnic: "Picnics", Decor: "Decor setups", Other: "Other setups" };
const GROUP_ADD = { Picnic: "+ Add a picnic", Decor: "+ Add a decor setup", Other: "+ Add another setup" };
function bookingsSheet() {
  const b = bookingsSetting(), dropped = [];
  const groupOf = t => (SETUP_GROUPS.includes(t.group) ? t.group : "Decor");
  const card = (t, i) => {
    const own = setupOwnPhoto(t.photo_url), img = own || (t.name ? stockSetup(t) : "");
    return `<div class="xbasket xsetup${t.hidden ? " off" : ""}" data-i="${i}">
      <div class="xbtop"><label class="xphoto${img ? " has" : ""}${own ? "" : " stock"}" title="${own ? "Change photo" : "Add your own photo"}">
          ${img ? `<img src="${esc(img)}" alt="">` : CAMERA_ICON}<span>${own ? "Change" : img ? "Sample" : "Photo"}</span>
          <input type="file" class="f-photo" accept="image/jpeg,image/png,image/webp" aria-label="${esc(`Photo for ${t.name || "new setup"}`)}"></label>
        <div class="xfields"><label>Setup name</label><input class="f-name" maxlength="60" value="${esc(t.name || "")}" placeholder="e.g. Romantic picnic for two"></div>
        <button type="button" class="xdel" aria-label="${esc(`Remove ${t.name || "this setup"}`)}">×</button></div>
      <div class="xsgrid">
        <div><label>Price</label><div class="xprice"><span>${CURRENCY}</span><input class="f-price" inputmode="decimal" value="${esc(t.price || "")}" placeholder="500" aria-label="Price"></div></div>
        <div><label>Deposit</label><div class="xprice"><span>${CURRENCY}</span><input class="f-dep" inputmode="decimal" value="${esc(t.deposit || "")}" placeholder="Optional" aria-label="Deposit"></div></div>
        <div><label>Type</label><select class="f-group" aria-label="Type">${SETUP_GROUPS.map(g => `<option ${groupOf(t) === g ? "selected" : ""}>${g}</option>`).join("")}</select></div>
      </div>
      <label class="check"><input type="checkbox" class="f-from" ${t.from ? "checked" : ""}> Show as a "from" price</label>
      <label>What's included</label><textarea class="f-desc" rows="3" maxlength="240" placeholder="e.g. Rug, cushions, picnic basket, flowers and balloons">${esc(t.desc || "")}</textarea>
      <label class="check"><input type="checkbox" class="f-hidden" ${t.hidden ? "checked" : ""}> Hide on the website for now</label></div>`;
  };
  // Sections follow the order the setups already have on the website, so saving doesn't reorder them.
  const order = [...new Set([...b.types.map(groupOf), "Picnic", "Decor", "Other"])];
  const sections = order.map(g => {
    const list = b.types.map((t, i) => [t, i]).filter(([t]) => groupOf(t) === g);
    if (g === "Other" && !list.length) return "";
    return `<section class="xsec" id="bs-${g}"><h3>${GROUP_TITLES[g]} <small data-count="${g}"></small></h3>
      <div class="xsetups" data-g="${g}">${list.map(([t, i]) => card(t, i)).join("")}</div>
      <button type="button" class="btn ghost wide" data-add="${g}">${GROUP_ADD[g]}</button></section>`;
  }).join("");
  const bg = sheet(`<h2>Decor and picnic setups</h2>
    <p class="muted" style="margin:0 0 8px">Each setup shows on the website with its photo, name and price. Customers pick one, choose a date and time, and send the booking to the shop WhatsApp${contactSetting().whatsapp ? ` (${esc(contactSetting().whatsapp)})` : ""}. A setup marked Sample shows a stock photo until you tap it and add your own.</p>
    <nav class="xjump">${order.filter(g => g !== "Other" || b.types.some(t => groupOf(t) === "Other")).map(g => `<a href="#bs-${g}">${GROUP_TITLES[g]}</a>`).join("")}<a href="#bs-intro">Intro line</a></nav>
    ${sections}
    <section class="xsec" id="bs-intro"><h3>Line above the setups</h3>
      <textarea id="bintro" rows="2" maxlength="200" placeholder="Birthdays, proposals, picnics and every celebration in between.">${esc(b.intro || "")}</textarea>
      <div class="muted xnote">Optional. Shows on the website above the setups.</div></section>
    <div class="xfoot"><p class="error" id="berr"></p>
      <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Save</button></div></div>`);
  bg.firstElementChild.classList.add("xsheet");
  const $b = q => bg.querySelector(q), err = t => ($b("#berr").textContent = t);
  bg.querySelectorAll(".xjump a").forEach(a => (a.onclick = e => { e.preventDefault(); $b(a.getAttribute("href")).scrollIntoView({ behavior: "smooth", block: "start" }); }));
  const refresh = () => {
    for (const box of bg.querySelectorAll(".xsetups")) {
      const n = box.querySelectorAll(".xsetup").length, off = box.querySelectorAll(".xsetup.off").length;
      const c = bg.querySelector(`[data-count="${box.dataset.g}"]`);
      if (c) c.textContent = n ? `${n} setup${n === 1 ? "" : "s"}${off ? ` · ${off} hidden` : ""}` : "";
    }
  };
  const wire = row => {
    const inp = row.querySelector(".f-photo"), box = inp.closest(".xphoto");
    inp.onchange = () => {
      const f = inp.files[0]; if (!f) return;
      if (f.size > 10 * 1024 * 1024) { inp.value = ""; return err("That photo is over 10 MB. Please choose a smaller one."); }
      err(""); row._file = f;
      box.classList.add("has"); box.classList.remove("stock"); box.querySelector("img, svg")?.remove();
      box.insertAdjacentHTML("afterbegin", `<img src="${URL.createObjectURL(f)}" alt="">`); box.querySelector("span").textContent = "Change";
    };
    row.querySelector(".f-hidden").onchange = e => { row.classList.toggle("off", e.target.checked); refresh(); };
    row.querySelector(".f-group").onchange = e => {
      let dest = bg.querySelector(`.xsetups[data-g="${e.target.value}"]`);
      if (!dest) return; // "Other" section only exists once something is in it
      dest.appendChild(row); refresh(); row.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    row.querySelector(".xdel").onclick = () => {
      const name = row.querySelector(".f-name").value.trim();
      if (name && !confirm(`Remove "${name}"? Customers won't be able to book it.`)) return;
      const t = b.types[row.dataset.i]; if (t && t.photo_path) dropped.push(t.photo_path);
      row.remove(); refresh();
    };
  };
  bg.querySelectorAll(".xsetup").forEach(wire);
  bg.querySelectorAll("[data-add]").forEach(btn => (btn.onclick = () => {
    if (bg.querySelectorAll(".xsetup").length >= 30) return err("You can list up to 30 setups.");
    const g = btn.dataset.add, box = bg.querySelector(`.xsetups[data-g="${g}"]`);
    box.insertAdjacentHTML("beforeend", card({ group: g }, "new"));
    const row = box.lastElementChild; wire(row); refresh();
    row.scrollIntoView({ behavior: "smooth", block: "center" }); row.querySelector(".f-name").focus({ preventScroll: true });
  }));
  refresh();
  $b("#cancel").onclick = () => bg.remove();
  $b("#ok").onclick = async () => {
    err("");
    const types = [];
    for (const row of bg.querySelectorAll(".xsetup")) {
      const q = c => row.querySelector(c), old = b.types[row.dataset.i] || {};
      const name = q(".f-name").value.trim().slice(0, 60), price = q(".f-price").value.trim().replace(/^(GHS|GH₵|₵)\s*/i, "").replace(/,/g, "");
      if (!name && !price && !q(".f-desc").value.trim() && !row._file) continue; // empty new card
      if (!name) return err("Every setup needs a name.");
      if (types.some(x => x.t.name.toLowerCase() === name.toLowerCase())) return err(`"${name}" is listed twice.`);
      if (toCents(price) === null || toCents(price) <= 0n) return err(`Type a price for "${name}", like 500 or 650.00.`);
      const deposit = q(".f-dep").value.trim().replace(/^(GHS|GH₵|₵)\s*/i, "").replace(/,/g, "");
      if (deposit && (toCents(deposit) === null || toCents(deposit) <= 0n)) return err(`The deposit for "${name}" should be a number, like 300.`);
      if (deposit && toCents(deposit) > toCents(price)) return err(`The deposit for "${name}" is more than its price.`);
      types.push({ f: row._file, t: { ...old, name, group: q(".f-group").value, price, deposit, from: q(".f-from").checked, desc: q(".f-desc").value.trim().slice(0, 240),
        hidden: q(".f-hidden").checked, photo_url: old.photo_url || "", photo_path: old.photo_path || "" } });
    }
    const btn = $b("#ok"); btn.disabled = true;
    try {
      const ups = types.filter(x => x.f); let n = 0;
      for (const x of ups) {
        btn.textContent = `Uploading photo ${++n} of ${ups.length}…`;
        const f = await prepImage(x.f, 1600);
        const sg = await media("sign", { type: f.type });
        let put;
        try { put = await fetch(sg.upload_url, { method: "PUT", headers: { "Content-Type": f.type, apikey: ONLINE_KEY }, body: f }); }
        catch (e) { throw new Error("The upload stopped. Check your internet and try again."); }
        if (!put.ok) throw new Error(`The photo for ${x.t.name} didn't upload (${put.status}). Try a smaller photo.`);
        if (x.t.photo_path) dropped.push(x.t.photo_path);
        x.t.photo_url = sg.public_url; x.t.photo_path = sg.path; x.f = null;
      }
    } catch (e) { btn.disabled = false; btn.textContent = "Save"; return err(e.message); }
    const rec = { kind: "setting", uid: "bookings", updated_at: nowUtc(), device: S.device, data: { value: { ...b, intro: $b("#bintro").value.trim().slice(0, 200), types: types.map(x => x.t) } } };
    S.records["setting:bookings"] = rec;
    S.outbox.push(rec);
    save();
    for (const path of dropped) media("delete", { path }).catch(() => {});
    bg.remove();
    renderMain(); backgroundSync();
    toast(types.length ? "Saved. The website shows your setups within a minute." : "Saved. Bookings are off on the website.");
  };
}

/* ------------------------------------------------------------ WhatsApp order alerts (owner only) */
// New website orders go to staff on WhatsApp through the free CallMeBot service. Each person gets their own
// key from the bot; the keys are kept on the server by the shop-notify function and never come back to the app.
async function notifyCall(action, body = {}) {
  let res;
  try {
    res = await fetch(`${ONLINE_URL}/functions/v1/shop-notify/${action}`, {
      method: "POST",
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, device_key: S.key, session: ownerToken() }),
    });
  } catch (e) { throw new Error("No internet. Try again when you're online."); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Something went wrong (${res.status}).`);
  return out;
}
function waListHtml(people) {
  if (!people.length) return `<div style="margin-bottom:10px">No one yet. Add staff and every new website order is sent to their WhatsApp.</div>`;
  return people.map(p => `<div class="waitem"><div><b>${esc(p.name)}</b><small>${esc(p.phone)}${p.last_error ? ` · <span class="werr">Last message failed: ${esc(p.last_error)}</span>` : p.last_sent_at ? " · Working" : ""}</small></div>
    <button class="btn ghost" data-watest="${esc(p.id)}">Test</button><button class="btn ghost" data-wadel="${esc(p.id)}" aria-label="Remove">✕</button></div>`).join("");
}
async function waPanel(people) {
  const box = document.getElementById("walist");
  if (!box) return;
  document.getElementById("waadd").onclick = waSheet;
  try { if (!people) people = (await notifyCall("list")).people || []; }
  catch (e) { box.textContent = e.message; return; }
  box.innerHTML = waListHtml(people);
  box.querySelectorAll("[data-watest]").forEach(b => (b.onclick = async () => {
    b.disabled = true;
    try { waPanel((await notifyCall("test", { id: b.dataset.watest })).people); toast("Test sent. Check WhatsApp."); }
    catch (e) { b.disabled = false; toast(e.message); }
  }));
  box.querySelectorAll("[data-wadel]").forEach(b => (b.onclick = async () => {
    if (!confirm("Stop sending website orders to this person?")) return;
    try { waPanel((await notifyCall("remove", { id: b.dataset.wadel })).people); } catch (e) { toast(e.message); }
  }));
}
function waSheet() {
  const bg = sheet(`<h2>WhatsApp order alerts</h2>
    <p class="muted">On the staff member's phone, do this once:</p>
    <ol class="wasteps"><li>Open <a href="https://www.callmebot.com/blog/free-api-whatsapp-messages/" target="_blank" rel="noopener">CallMeBot's WhatsApp page</a> and save the bot's number in their contacts.</li>
      <li>Send the bot this message on WhatsApp: <b>I allow callmebot to send me messages</b></li>
      <li>The bot replies with an API key. Type it below.</li></ol>
    <label>Name</label><input id="wname" placeholder="e.g. Ama">
    <label>Their WhatsApp number</label><input id="wphone" type="tel" inputmode="tel" placeholder="024 123 4567">
    <label>API key from the bot</label><input id="wkey" autocomplete="off" inputmode="numeric" placeholder="e.g. 123456">
    <p class="error" id="werr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Add and send a test</button></div>`);
  bg.querySelector("#cancel").onclick = () => bg.remove();
  bg.querySelector("#ok").onclick = async () => {
    const ok = bg.querySelector("#ok"), err = bg.querySelector("#werr");
    err.textContent = ""; ok.disabled = true; ok.textContent = "Sending a test…";
    try {
      const out = await notifyCall("add", { name: bg.querySelector("#wname").value, phone: bg.querySelector("#wphone").value, apikey: bg.querySelector("#wkey").value });
      bg.remove(); waPanel(out.people); toast("Added. A test message is on its way to their WhatsApp.");
    } catch (e) { err.textContent = e.message; ok.disabled = false; ok.textContent = "Add and send a test"; }
  };
}

/* ------------------------------------------------------------ WhatsApp sign-in code (owner only) */
// One shop WhatsApp number gets every sign-in code (CallMeBot, like the order alerts). The number and key stay
// on the server; the app only sees the last 4 digits. The owner checks the number with a test code first, and
// can only turn the code on once the number works.
const waAuth = (path, body = {}) => authCall(path, { session: ownerToken(), ...body }, "No internet. Try again when you're online.");
async function waCodeSheet() {
  const bg = sheet(`<h2>WhatsApp sign-in code</h2><div id="wcbody" class="muted">Loading…</div>`);
  const body = () => bg.querySelector("#wcbody");
  const draw = async st => {
    if (!st) { try { st = await waAuth("wa-status"); } catch (e) { body().textContent = e.message; return; } }
    S.waOn = !!st.on; save();
    const line = document.getElementById("wacodeline");
    if (line) line.textContent = S.waOn ? "On: every sign-in needs a code from the shop WhatsApp." : "Off: sign-in is the device and PIN.";
    body().innerHTML = `
      <p>${st.on ? `<b>On.</b> Every sign-in, on every phone, sends a code to the shop WhatsApp number ending ${esc(st.sent_to.replace("…", ""))}. Staff get their code from whoever has that phone.`
        : st.linked ? `<b>Off.</b> The shop WhatsApp number ending ${esc(st.sent_to.replace("…", ""))} is checked and ready.`
        : `<b>Off.</b> First link the WhatsApp number that should get every sign-in code.`}</p>
      <p class="muted">${st.linked ? "This number also gets a message when someone is locked out after wrong PINs, or a new phone types wrong join codes, whether codes are on or off." : "The same number gets a message when someone is locked out after wrong PINs, or a new phone types wrong join codes. Linking it doesn't turn codes on."}</p>
      ${st.on ? `<p class="muted">With no internet, nobody can sign in until it comes back. If the WhatsApp bot stops working, you can turn this off here while you are still signed in.</p>` : ""}
      <div class="row2">${st.linked ? `<button class="btn ghost" id="wcrelink">Change number</button>` : `<span></span>`}
        ${st.on ? `<button class="btn ghost" id="wcoff">Turn off</button>` : st.linked ? `<button class="btn pink" id="wcon">Turn on</button>` : `<button class="btn pink" id="wclink">Link the number</button>`}</div>
      <button class="btn ghost wide" id="wcclose" style="margin-top:10px">Close</button>`;
    bg.querySelector("#wcclose").onclick = () => bg.remove();
    bg.querySelector("#wclink")?.addEventListener("click", linkForm);
    bg.querySelector("#wcrelink")?.addEventListener("click", linkForm);
    bg.querySelector("#wcon")?.addEventListener("click", async e => {
      if (!confirm(`Turn on WhatsApp sign-in codes?\n\nEveryone else is signed out now. From now on every sign-in sends a code to the number ending ${st.sent_to.replace("…", "")}, and nobody can sign in without internet.\n\nUpdate the shop PC app first: older apps can't sign in while this is on.`)) return;
      e.target.disabled = true;
      try { await draw(await waAuth("wa-on")); toast("WhatsApp sign-in codes are on."); } catch (err) { e.target.disabled = false; toast(err.message); }
    });
    bg.querySelector("#wcoff")?.addEventListener("click", async e => {
      if (!confirm("Turn off WhatsApp sign-in codes? Sign-in goes back to the device and PIN.")) return;
      e.target.disabled = true;
      try { await draw(await waAuth("wa-off")); toast("WhatsApp sign-in codes are off."); } catch (err) { e.target.disabled = false; toast(err.message); }
    });
  };
  const linkForm = () => {
    body().innerHTML = `<p class="muted">On the phone that should get every sign-in code, do this once:</p>
      <ol class="wasteps"><li>Open <a href="https://www.callmebot.com/blog/free-api-whatsapp-messages/" target="_blank" rel="noopener">CallMeBot's WhatsApp page</a> and save the bot's number in the contacts.</li>
        <li>Send the bot this message on WhatsApp: <b>I allow callmebot to send me messages</b></li>
        <li>The bot replies with an API key. Type it below.</li></ol>
      <label>WhatsApp number</label><input id="wcphone" type="tel" inputmode="tel" placeholder="024 123 4567">
      <label>API key from the bot</label><input id="wckey" autocomplete="off" inputmode="numeric" placeholder="e.g. 123456">
      <p class="error" id="wcerr"></p>
      <div class="row2"><button class="btn ghost" id="wcback">Back</button><button class="btn pink" id="wcsend">Send a test code</button></div>`;
    bg.querySelector("#wcback").onclick = () => draw();
    bg.querySelector("#wcsend").onclick = async e => {
      const err = bg.querySelector("#wcerr");
      err.textContent = ""; e.target.disabled = true; e.target.textContent = "Sending…";
      try {
        const out = await waAuth("wa-link", { phone: bg.querySelector("#wcphone").value, apikey: bg.querySelector("#wckey").value });
        checkForm(out);
      } catch (x) { err.textContent = x.message; e.target.disabled = false; e.target.textContent = "Send a test code"; }
    };
  };
  const checkForm = sent => {
    body().innerHTML = `<p>A test code went to the number ending ${esc(sent.sent_to.replace("…", ""))}. Type it here to finish linking.</p>
      <label>Code</label><input id="wccode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 digits">
      <p class="error" id="wcerr"></p>
      <div class="row2"><button class="btn ghost" id="wcback">Back</button><button class="btn pink" id="wccheck">Check and save</button></div>`;
    bg.querySelector("#wcback").onclick = () => draw();
    bg.querySelector("#wccheck").onclick = async e => {
      const err = bg.querySelector("#wcerr");
      err.textContent = ""; e.target.disabled = true;
      try { await draw(await waAuth("wa-link-verify", { challenge: sent.challenge, code: bg.querySelector("#wccode").value })); toast("Number linked."); }
      catch (x) { err.textContent = x.message; e.target.disabled = false; }
    };
  };
  draw();
}

/* ------------------------------------------------------------ locked out staff (owner only) */
// 5 wrong PINs in 15 minutes, or 15 in a day, lock a person out (shop-auth). The shop WhatsApp number gets a message
// when a lock starts; here the owner sees who is locked and can let them in again straight away.
const shortTime = iso => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const dayTime = iso => { const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
  return today ? shortTime(iso) : d.toLocaleDateString([], { weekday: "short" }) + " " + shortTime(iso); };
function lockLine(p) {
  if (p.reason === "day") return `15 wrong PINs today. Locked until ${dayTime(p.until)}.`;
  if (p.reason === "code") return `Too many wrong WhatsApp codes. Locked until ${dayTime(p.until)}.`;
  return `5 wrong PINs. Locked until ${dayTime(p.until)}.`;
}
function lockEventLine(e) {
  const where = e.device ? ` on ${esc(e.device)}` : "";
  if (e.kind === "unlocked") return `${esc(e.name)} unlocked by you${where}`;
  const from = e.from ? ` · from ${esc(e.from)}` : "";
  const sent = e.alert_sent ? "WhatsApp sent" : `<span class="werr">WhatsApp not sent: ${esc(e.alert_error)}</span>`;
  if (e.kind === "join_wrong") return `<span class="werr">${Number(e.tries) || 5} wrong join codes</span> from a phone that isn't in the shop${from} · ${sent}`;
  const what = e.kind === "locked_day" ? "locked out for the day" : e.kind === "locked_offline" ? "locked out with no internet" : "locked out";
  return `${esc(e.name)} ${what}${where}${from} · ${sent}`;
}
async function lockPanel(out) {
  const box = document.getElementById("locklist");
  if (!box) return;
  try { if (!out) out = await waAuth("locks"); }
  catch (e) { box.textContent = e.message; return; }
  const locked = (out.people || []).filter(p => p.locked);
  box.innerHTML = `${locked.length ? locked.map(p => `<div class="waitem"><div><b>${esc(p.name)}</b><small>${esc(lockLine(p))}</small></div>
      <button class="btn pink" data-unlock="${esc(p.uid)}">Unlock</button></div>`).join("")
    : `<div style="margin-bottom:10px">Nobody is locked out.</div>`}
    <div style="margin:8px 0 10px">${out.alerts_to ? `When someone is locked out, or a phone that isn't in the shop types 5 wrong join codes, a WhatsApp message goes to the shop number ending ${esc(out.alerts_to.replace("…", ""))}. It says which device, its IP address and country.`
      : `To get a WhatsApp message when someone is locked out or types wrong join codes, link the shop WhatsApp number under WhatsApp sign-in code. Linking it doesn't turn sign-in codes on.`}</div>
    ${(out.recent || []).length ? `<div class="locklog">${out.recent.slice(0, 5).map(e => `<small>${esc(dayTime(e.at))} · ${lockEventLine(e)}</small>`).join("")}</div>` : ""}`;
  box.querySelectorAll("[data-unlock]").forEach(b => (b.onclick = async () => {
    const p = locked.find(x => x.uid === b.dataset.unlock);
    if (!p || !confirm(`Unlock ${p.name}? They can sign in again straight away.\n\nIf you don't know who typed the wrong PINs, check with ${p.name} first.`)) return;
    b.disabled = true;
    try {
      const res = await waAuth("unlock", { staff_uid: p.uid });
      if (S.pinFails && S.pinFails[p.uid]) { delete S.pinFails[p.uid]; save(); } // this phone's own count too
      lockPanel(res); toast(`${p.name} can sign in again.`);
    } catch (e) { b.disabled = false; toast(e.message); }
  }));
}

/* ------------------------------------------------------------ website promotions (owner only) */
// Records of kind "promo": {title, text, type: image|video|youtube, url, path, link, active, deleted, created_at}.
// Files go to the shop's public "promos" storage through the shop-media function (it checks the owner's session).
const MAX_UPLOAD = 50 * 1024 * 1024;
const promos = () => all("promo").filter(r => !r.data.deleted).sort((a, b) => b.data.created_at.localeCompare(a.data.created_at));
function savePromo(uid, data) {
  const rec = { kind: "promo", uid, updated_at: nowUtc(), device: S.device, data };
  S.records["promo:" + uid] = rec;
  S.outbox.push(rec);
  save();
}
function promoListHtml() {
  const list = promos();
  if (!list.length) return `<div class="muted" style="margin-bottom:10px">No promotions yet. Add a flyer picture, a short video, or a YouTube link and it shows on the website.</div>`;
  return list.map(r => { const d = r.data;
    const thumb = d.type === "image" ? `<img src="${esc(d.url)}" alt="">` : `<span class="vid">${d.type === "youtube" ? "YouTube" : "Video"}</span>`;
    return `<div class="promoitem${d.active ? "" : " off"}">${thumb}<div class="pi"><b>${esc(d.title || (d.type === "image" ? "Flyer" : "Video"))}</b><small>${d.active ? "Showing on the website" : "Hidden"}</small></div>
      <button class="btn ghost" data-ptog="${r.uid}">${d.active ? "Hide" : "Show"}</button><button class="btn ghost" data-pdel="${r.uid}" aria-label="Remove">✕</button></div>`; }).join("");
}
function wirePromos() {
  document.getElementById("promoadd").onclick = promoSheet;
  document.querySelectorAll("[data-ptog]").forEach(b => (b.onclick = () => {
    const r = S.records["promo:" + b.dataset.ptog];
    savePromo(r.uid, { ...r.data, active: !r.data.active });
    renderMain(); backgroundSync();
  }));
  document.querySelectorAll("[data-pdel]").forEach(b => (b.onclick = () => {
    const r = S.records["promo:" + b.dataset.pdel];
    if (!confirm("Remove this promotion from the website for good?")) return;
    savePromo(r.uid, { ...r.data, active: false, deleted: true });
    if (r.data.path) media("delete", { path: r.data.path }).catch(() => {});
    renderMain(); backgroundSync();
  }));
}
/* ------------------------------------------------------------ lighter photos
   Phone photos are often 3 to 5 MB. Before a picture goes on the website it is shrunk on this phone, so the
   website loads fast on mobile data. Videos and GIFs are sent as they are. */
async function shrinkImage(blob, max, quality) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
  return new Promise(ok => c.toBlob(ok, "image/jpeg", quality));
}
async function prepImage(f, max) {
  if (!f || !/^image\/(jpeg|png|webp)$/.test(f.type)) return f;
  try {
    const out = await shrinkImage(f, max, 0.84);
    return out && out.size < f.size ? new File([out], "photo.jpg", { type: "image/jpeg" }) : f;
  } catch { return f; }
}
// Product photos come from the shop PC at full size. When the owner signs in here, this quietly makes a
// 600-pixel copy of any product photo that doesn't have one yet; the website then shows the copy.
let tidying = false;
async function tidyPhotos() {
  if (tidying || !navigator.onLine || !ownerToken()) return;
  tidying = true;
  try {
    const { todo = [] } = await media("photo-list", {});
    for (const t of todo.slice(0, 60)) {
      try {
        const r = await fetch(t.url, { mode: "cors", cache: "no-store" });
        if (!r.ok) continue;
        const orig = await r.blob();
        const small = await shrinkImage(orig, 600, 0.78);
        const send = small && (small.size < orig.size || orig.type !== "image/jpeg") ? small : orig;
        const sg = await media("photo-sign", { name: t.name });
        await fetch(sg.upload_url, { method: "PUT", headers: { "Content-Type": "image/jpeg", apikey: ONLINE_KEY }, body: send });
      } catch (e) { /* try again next sign-in */ }
    }
  } catch (e) { /* offline or not the owner */ }
  tidying = false;
}

async function media(action, body) {
  let res;
  try {
    res = await fetch(`${ONLINE_URL}/functions/v1/shop-media/${action}`, {
      method: "POST",
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, device_key: S.key, session: ownerToken() }),
    });
  } catch (e) { throw new Error("No internet. Try again when you're online."); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Upload failed (${res.status}).`);
  return out;
}
function promoSheet() {
  const bg = sheet(`<h2>Add a promotion</h2>
    <div class="modes"><label><input type="radio" name="pt" value="file" checked> Picture or video from this phone</label>
      <label><input type="radio" name="pt" value="youtube"> YouTube link</label></div>
    <div id="pt-file"><label>Flyer picture or short video (up to 50 MB)</label><input id="pfile" type="file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"></div>
    <div id="pt-yt" hidden><label>YouTube link</label><input id="pyt" inputmode="url" placeholder="https://youtu.be/..."></div>
    <label>Title (optional)</label><input id="ptitle" maxlength="80" placeholder="e.g. 10% off pizza boxes this week">
    <label>Short text (optional)</label><textarea id="ptext" rows="2" maxlength="200"></textarea>
    <label>Button link (optional)</label><input id="plink" inputmode="url" placeholder="https://wa.me/233...">
    <p class="error" id="perr"></p>
    <div class="row2"><button class="btn ghost" id="cancel">Cancel</button><button class="btn pink" id="ok">Add to website</button></div>`);
  const $b = q => bg.querySelector(q);
  const kind = () => bg.querySelector('input[name="pt"]:checked').value;
  bg.querySelectorAll('input[name="pt"]').forEach(r => (r.onchange = () => { $b("#pt-file").hidden = kind() !== "file"; $b("#pt-yt").hidden = kind() !== "youtube"; }));
  $b("#cancel").onclick = () => bg.remove();
  $b("#ok").onclick = async () => {
    const err = t => ($b("#perr").textContent = t);
    const link = $b("#plink").value.trim();
    if (link && !/^https:\/\/\S+$/i.test(link)) return err("The button link must start with https://");
    const base = { title: $b("#ptitle").value.trim(), text: $b("#ptext").value.trim(), link, active: true, deleted: false,
                   created_at: localStamp(), added_by: user.data.name };
    const uid = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Date.now().toString(16) + Math.random().toString(16).slice(2);
    if (kind() === "youtube") {
      const u = $b("#pyt").value.trim();
      if (!/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{11}/.test(u)) return err("Paste a YouTube link, like https://youtu.be/abc123XYZ_0");
      savePromo(uid, { ...base, type: "youtube", url: u, path: "" });
    } else {
      let f = $b("#pfile").files[0];
      if (!f) return err("Choose a picture or video first.");
      if (f.size > MAX_UPLOAD) return err("That file is over 50 MB. For a long video, put it on YouTube and paste the link instead.");
      const btn = $b("#ok"); btn.disabled = true; btn.textContent = "Uploading…";
      try {
        f = await prepImage(f, 1600);
        const s = await media("sign", { type: f.type });
        let put;
        try { put = await fetch(s.upload_url, { method: "PUT", headers: { "Content-Type": f.type, apikey: ONLINE_KEY }, body: f }); }
        catch (e) { throw new Error("The upload stopped. Check your internet and try again."); }
        if (!put.ok) throw new Error(`The upload failed (${put.status}). Try a smaller file.`);
        savePromo(uid, { ...base, type: f.type.startsWith("video/") ? "video" : "image", url: s.public_url, path: s.path });
      } catch (e) { btn.disabled = false; btn.textContent = "Add to website"; return err(e.message); }
    }
    bg.remove();
    renderMain(); backgroundSync();
    toast("Added. It shows on the website within a minute.");
  };
}

/* ------------------------------------------------------------ devices and security (owner only) */
const ownerCall = (name, extra = {}) => rpc(name, { p_key: S.key, p_session: ownerToken(), ...extra });
const ago = iso => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
async function devicesSheet() {
  const bg = sheet(`<h2>Devices and security</h2><div id="devbody" class="muted">Loading…</div>
    <div class="row2"><button class="btn ghost" id="close">Close</button><button class="btn pink" id="addev">Add a phone or PC</button></div>`);
  bg.querySelector("#close").onclick = () => bg.remove();
  bg.querySelector("#addev").onclick = async () => {
    try {
      const j = await ownerCall("owner_join_code");
      bg.querySelector("#devbody").innerHTML = `<p>On the new phone or PC, choose <b>Join</b> and type this code:</p>
        <div class="kpi" style="text-align:center;letter-spacing:3px">${esc(j.code)}</div>
        <p class="muted">It works once, for the next ${j.minutes} minutes. Don't send it to anyone else.</p>`;
    } catch (e) { toast(e.message); }
  };
  const draw = async () => {
    let info;
    try { info = await ownerCall("owner_devices"); } catch (e) { bg.querySelector("#devbody").textContent = e.message; return; }
    const list = info.devices || [];
    bg.querySelector("#devbody").innerHTML = `
      ${info.sync_code_on ? `<div class="panel" style="margin:0 0 12px"><b>The old shared sync code still works.</b>
        <div class="muted" style="margin:6px 0 10px">Switch it off once every shop PC shows version 0.2.0 or newer and every staff phone has opened the app since today. Devices that already have their own key keep working.</div>
        <button class="btn ghost wide" id="codeoff">Switch off the old sync code</button></div>`
        : `<p class="muted">The old shared sync code is switched off. New devices join with a code.</p>`}
      ${list.length ? list.map(d => `<div class="sale"><span>${esc(d.name || "Unnamed")}${d.this ? " (this phone)" : ""}
          <small class="muted" style="display:block">${esc(d.kind === "pc" ? "PC" : d.kind === "phone" ? "Phone" : "Device")} · last seen ${esc(ago(d.last_seen))}${d.removed ? " · removed" : ""}</small></span>
          ${d.removed || d.this ? "" : `<button class="btn ghost" data-rm="${esc(d.id)}" data-n="${esc(d.name || "this device")}">Remove</button>`}</div>`).join("")
        : `<p class="muted">No devices have their own key yet. Each one gets it the next time it syncs.</p>`}`;
    bg.querySelector("#codeoff")?.addEventListener("click", async () => {
      if (!confirm("Switch off the old sync code? Any PC or phone that hasn't updated will stop syncing until it joins with a join code.")) return;
      try { await ownerCall("owner_sync_code_off"); toast("The old sync code is switched off."); draw(); } catch (e) { toast(e.message); }
    });
    bg.querySelectorAll("[data-rm]").forEach(b => (b.onclick = async () => {
      if (!confirm(`Remove ${b.dataset.n}? It stops syncing straight away, and forgets the shop the next time it connects.`)) return;
      try { await ownerCall("owner_device_remove", { p_id: b.dataset.rm }); toast("Removed."); draw(); } catch (e) { toast(e.message); }
    }));
  };
  draw();
}
const KIND_NAMES = { setting: "Setting", staff: "Staff", product: "Product", sale: "Sale", web_order: "Website order", promo: "Promotion", booking: "Booking", chat: "Website chat", chat_msg: "Chat message" };
const SETTING_NAMES = { shop_name: "Shop name", tax_rate: "Tax rate", momo: "Website MoMo number", delivery: "Website delivery" };
function changeText(h) {
  const o = h.old || {}, n = h.new || {}, name = n.name || o.name || n.title || o.title || "";
  const money = v => (v == null ? "?" : moneyNice(toCents(String(v)) ?? 0n));
  if (h.op === "DELETE") return `${KIND_NAMES[h.kind] || h.kind} deleted ${name}`;
  if (h.kind === "sale") {
    if (h.op === "INSERT") return `New sale ${money(n.total)} (${n.payment || ""}) by ${n.staff_name || "?"}`;
    if (Number(n.voided) && !Number(o.voided)) return `Sale ${money(n.total)} undone: ${n.void_reason || "no reason"}`;
    return `Sale ${money(n.total)} changed`;
  }
  if (h.kind === "web_order") {
    if (h.op === "INSERT") return `New website order ${n.reference || ""} ${money(n.total)}`;
    const bits = [];
    if (n.status !== o.status) bits.push(`${o.status || "new"} → ${n.status}`);
    if (n.paid && !o.paid) bits.push(`marked paid (${n.payment || ""})${n.confirmed_by ? " by " + n.confirmed_by : ""}`);
    return `Website order ${n.reference || o.reference || ""}: ${bits.join(", ") || "updated"}${n.handled_by ? " · " + n.handled_by : ""}`;
  }
  if (h.kind === "setting") {
    const v = x => (x && typeof x === "object" ? (x.number !== undefined ? `${x.number || "off"} ${x.name || ""}`.trim() : x.mode || JSON.stringify(x)) : String(x ?? ""));
    return `${SETTING_NAMES[h.uid] || h.uid}: ${h.op === "INSERT" ? "" : v(o.value) + " → "}${v(n.value)}`;
  }
  if (h.kind === "product") {
    if (h.op === "INSERT") return `Added product ${name} at ${money(n.price)}`;
    const bits = [];
    if (n.price !== o.price) bits.push(`price ${money(o.price)} → ${money(n.price)}`);
    if (n.name !== o.name) bits.push(`renamed from ${o.name}`);
    if (Boolean(Number(n.hidden)) !== Boolean(Number(o.hidden))) bits.push(Number(n.hidden) ? "hidden" : "shown again");
    if (JSON.stringify(n.sizes || []) !== JSON.stringify(o.sizes || [])) bits.push("sizes changed");
    if (n.image !== o.image) bits.push("photo changed");
    return `Product ${name}: ${bits.join(", ") || "changed"}`;
  }
  if (h.kind === "staff") {
    if (h.op === "INSERT") return `Added ${n.role === "owner" ? "owner" : "staff member"} ${name}`;
    const bits = [];
    if (h.pin_changed) bits.push("PIN changed");
    if (n.role !== o.role) bits.push(`role ${o.role} → ${n.role}`);
    if (Boolean(Number(n.active)) !== Boolean(Number(o.active))) bits.push(Number(n.active) ? "allowed to sign in again" : "can no longer sign in");
    if (n.name !== o.name) bits.push(`renamed from ${o.name}`);
    return `Staff ${name}: ${bits.join(", ") || "changed"}`;
  }
  if (h.kind === "promo") return `Promotion ${name || "(no title)"}: ${h.op === "INSERT" ? "added" : n.deleted ? "removed" : n.active ? "showing" : "hidden"}`;
  return `${KIND_NAMES[h.kind] || h.kind} ${h.op === "INSERT" ? "added" : "changed"}`;
}
async function historySheet() {
  let items = [], showSales = false;
  const bg = sheet(`<h2>Change history</h2>
    <p class="muted">Every change to prices, staff, settings, sales and website orders, with who made it. Nobody can edit or delete this list.</p>
    <label style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="showsales"> Show every new sale and order too</label>
    <div id="hist" class="muted">Loading…</div>
    <div class="row2"><button class="btn ghost" id="more">Load older</button><button class="btn pink" id="close">Close</button></div>`);
  const draw = () => {
    const list = items.filter(h => showSales || h.op !== "INSERT" || !["sale", "web_order"].includes(h.kind));
    bg.querySelector("#hist").innerHTML = list.length ? list.map(h => `<div class="sale" style="display:block"><div>${esc(changeText(h))}</div>
      <small class="muted">${esc(localStamp(new Date(h.at)).replace("T", " ").slice(0, 16))} · ${esc(h.actor)}</small></div>`).join("")
      : `<p class="muted">Nothing yet.</p>`;
  };
  const load = async () => {
    try {
      const more = await ownerCall("owner_history", { p_before: items.length ? items[items.length - 1].id : null, p_limit: 200 }) || [];
      items = items.concat(more);
      bg.querySelector("#more").hidden = more.length < 200;
      draw();
    } catch (e) { bg.querySelector("#hist").textContent = e.message; }
  };
  bg.querySelector("#showsales").onchange = e => { showSales = e.target.checked; draw(); };
  bg.querySelector("#more").onclick = load;
  bg.querySelector("#close").onclick = () => bg.remove();
  load();
}

/* ------------------------------------------------------------ start */
if (S.session || S.staffSession) { S.session = null; S.staffSession = null; save(); } // everyone signs in again each time the app opens
render();
if (S.key || S.code) backgroundSync();
setInterval(() => { if ((S.key || S.code) && !document.querySelector(".sheet-bg")) backgroundSync(); }, SYNC_EVERY_MS);
window.addEventListener("online", () => backgroundSync());
/* Install as an app: the browser's own prompt on Android and desktop Chrome/Edge, Share > Add to Home Screen steps on iPhone/iPad. */
const INST_KEY = "shopsales.inst.v1";
const instStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const instIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let instEvt = null;
function instShow() {
  const el = document.getElementById("inst");
  el.hidden = instStandalone() || !(instEvt || instIOS) || Date.now() - Number(localStorage.getItem(INST_KEY) || 0) < 7 * 864e5;
}
document.getElementById("inst-x").onclick = () => { localStorage.setItem(INST_KEY, String(Date.now())); document.getElementById("inst").hidden = true; };
document.getElementById("inst-go").onclick = async () => {
  if (instEvt) {
    instEvt.prompt(); await instEvt.userChoice.catch(() => null); instEvt = null; document.getElementById("inst").hidden = true;
  } else if (instIOS) {
    const bg = sheet(`<h2>Add Shop Sales to your home screen</h2>
      <ol class="inst-steps"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (the square with an arrow).</li>
      <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>
      <p class="muted">Then open Shop Sales from its icon. Sign-in, Face ID and offline sales all work the same.</p>
      <button class="btn wide" id="inst-ok">Got it</button>`);
    bg.querySelector("#inst-ok").onclick = () => bg.remove();
  }
};
addEventListener("beforeinstallprompt", e => { e.preventDefault(); instEvt = e; instShow(); });
addEventListener("appinstalled", () => { instEvt = null; document.getElementById("inst").hidden = true; });
instShow();

if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js");
