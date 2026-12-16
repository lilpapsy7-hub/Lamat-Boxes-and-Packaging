// Lock-out alerts and owner unlock in shop-auth, against the in-memory fake database and a fake WhatsApp bot.
// Run from this folder:  deno run --allow-env --allow-read --import-map=import_map.json test_locks.ts
import { tables } from "./mock_supabase.ts";
Deno.env.set("SUPABASE_URL", "http://x"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "k");
let handler: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; };
const sent: string[] = [];
let botFails = false;
globalThis.fetch = (async (u: string) => { sent.push(decodeURIComponent(new URL(String(u)).searchParams.get("text") ?? "")); return new Response(botFails ? "APIKey is invalid" : "Message queued"); }) as any;
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, "0")).join("");
const sha = async (t: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
async function pinHash(pin: string, saltHex: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array((saltHex.match(/../g) ?? []).map(h => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 120000 }, key, 256));
}
const KEY = "a".repeat(64), KEY2 = "b".repeat(64);
const salt = "00112233445566778899aabbccddeeff";
const staff = async (uid: string, name: string, pin: string, role = "staff") => ({ kind: "staff", uid, data: { name, role, active: 1, pin_salt: salt, pin_hash: await pinHash(pin, salt) } });
tables.devices = [{ id: "d1", name: "Owner phone", key_hash: await sha(KEY), revoked_at: null }, { id: "d2", name: "Till", key_hash: await sha(KEY2), revoked_at: null }];
tables.records = [await staff("own", "Papa", "123456", "owner"), await staff("ama", "Ama", "2468"), await staff("kofi", "Kofi", "1357"), await staff("esi", "Esi", "9753")];
tables.shop_security = [{ id: 1, wa_code_on: false }];
tables.auth_failures = []; tables.sessions = []; tables.signin_codes = []; tables.lock_events = [];
tables.signin_whatsapp = [{ id: 1, phone: "+233241234567", apikey: "123456", verified_at: new Date().toISOString() }];
await import("../../functions/shop-auth/index.ts");
const call = async (path: string, body: any) => { const r = await handler(new Request("http://x/shop-auth/" + path, { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
let pass = 0, failN = 0;
const t = (name: string, ok: boolean, extra?: unknown) => { if (ok) pass++; else { failN++; console.log("FAIL", name, JSON.stringify(extra ?? "")); } };
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000).toISOString();

let r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456" });
const ownerTok = r.body.token;
t("owner in", r.status === 200 && r.body.role === "owner", r);

// 1. Four wrong PINs: no alert. The fifth starts the lock: one alert, naming person and device, no PINs in it.
for (let i = 0; i < 4; i++) r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "1111" });
t("4 wrong, no alert", r.status === 401 && sent.length === 0, r);
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "1111" });
t("5th wrong still says wrong", r.status === 401, r);
t("one alert", sent.length === 1 && tables.lock_events.length === 1 && tables.lock_events[0].kind === "locked", sent);
t("alert names Ama and Till", /Ama is locked out/.test(sent[0]) && /on Till at \d\d:\d\d/.test(sent[0]) && /5 wrong PINs/.test(sent[0]), sent[0]);
t("alert has no PINs", !/1111|2468|123456/.test(sent[0]), sent[0]);
t("alert says how to unlock", /Locked out staff, Unlock/.test(sent[0]) && /lifts by itself at \d\d:\d\d/.test(sent[0]), sent[0]);
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468" });
t("locked even with right PIN", r.status === 429 && /15 minutes/.test(r.body.error), r);
for (let i = 0; i < 3; i++) await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "1111" });
t("no more alerts while locked", sent.length === 1 && tables.lock_events.length === 1);

// 2. Owner sees it; others can't
r = await call("locks", { device_key: KEY, session: ownerTok });
const ama = r.body.people?.find((p: any) => p.uid === "ama");
t("locks list", r.status === 200 && ama?.locked && ama.reason === "pin" && r.body.alerts_to === "…4567", r);
t("locked first in list", r.body.people[0].uid === "ama", r.body.people);
const mins = (new Date(ama.until).getTime() - Date.now()) / 60000;
t("until about 15 min", mins > 14 && mins <= 15.01, ama);
t("recent shows alert sent", r.body.recent?.[0]?.name === "Ama" && r.body.recent[0].device === "Till" && r.body.recent[0].alert_sent === true, r.body.recent);
t("locks list hides PIN hashes", !JSON.stringify(r.body).includes("pin_hash"));
r = await call("locks", { device_key: KEY }); t("locks needs owner", r.status === 403, r);
r = await call("unlock", { device_key: KEY2, session: "x".repeat(64), staff_uid: "ama" }); t("unlock needs owner", r.status === 403, r);
r = await call("signin", { device_key: KEY2, staff_uid: "kofi", pin: "1357" });
const staffTok = r.body.token;
r = await call("unlock", { device_key: KEY2, session: staffTok, staff_uid: "ama" }); t("staff session can't unlock", r.status === 403, r);
r = await call("locks", { device_key: KEY2, session: ownerTok }); t("owner session on another device refused", r.status === 403, r);

// 3. Unlock: Ama can sign in at once; wrong-PIN history is kept
r = await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "nobody" }); t("unlock unknown", r.status === 404, r);
const failsBefore = tables.auth_failures.length;
r = await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "ama" });
t("unlocked", r.status === 200 && r.body.people.find((p: any) => p.uid === "ama").locked === false, r);
t("history kept", tables.auth_failures.length === failsBefore && tables.lock_events.some(e => e.kind === "unlocked" && e.by_uid === "own" && e.device_id === "d1"));
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468" });
t("Ama signs in after unlock", r.status === 200 && !!r.body.token, r);
// counting starts again: 5 more wrong PINs lock again with a new alert
for (let i = 0; i < 5; i++) r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "0000" });
t("second lock, second alert", sent.length === 2 && tables.lock_events.filter(e => e.kind === "locked").length === 2, sent);

// 4. Day lock: 15 wrong in a day
for (let i = 0; i < 14; i++) tables.auth_failures.push({ what: "pin", who: "kofi", at: hoursAgo(2 + i / 10) });
r = await call("signin", { device_key: KEY, staff_uid: "kofi", pin: "0000" });
t("15th wrong today: day alert", sent.length === 3 && /15 wrong PINs today/.test(sent[2]) && /tomorrow/.test(sent[2]) && /on Owner phone/.test(sent[2]), sent[2]);
t("day event", tables.lock_events.at(-1).kind === "locked_day");
r = await call("signin", { device_key: KEY, staff_uid: "kofi", pin: "1357" }); t("day locked", r.status === 429 && /tomorrow/.test(r.body.error), r);
r = await call("locks", { device_key: KEY, session: ownerTok });
t("locks shows day", r.body.people.find((p: any) => p.uid === "kofi").reason === "day", r.body.people);
r = await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "kofi" });
r = await call("signin", { device_key: KEY, staff_uid: "kofi", pin: "1357" }); t("day lock lifted by owner", r.status === 200, r);

// 5. Too many wrong WhatsApp codes count as locked too, and unlock clears them
for (let i = 0; i < 10; i++) tables.auth_failures.push({ what: "wa_code", who: "esi", at: new Date().toISOString() });
r = await call("locks", { device_key: KEY, session: ownerTok });
t("code lock shown", r.body.people.find((p: any) => p.uid === "esi").reason === "code", r.body.people);
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "esi" });
r = await call("locks", { device_key: KEY, session: ownerTok });
t("code lock cleared", r.body.people.find((p: any) => p.uid === "esi").locked === false, r.body.people);

// 6. Made-up names: counted, but no alert and no event
const ev = tables.lock_events.length, s0 = sent.length;
for (let i = 0; i < 5; i++) await call("signin", { device_key: KEY2, staff_uid: "ghost", pin: "1111" });
t("no alert for made-up name", sent.length === s0 && tables.lock_events.length === ev);

// 7. Bot down: sign-in answer unchanged, error recorded
botFails = true;
for (let i = 0; i < 5; i++) r = await call("signin", { device_key: KEY2, staff_uid: "esi", pin: "1111" });
botFails = false;
t("bot down: still 401", r.status === 401, r);
t("bot error recorded", /invalid/i.test(tables.lock_events.at(-1).alert_error), tables.lock_events.at(-1));
r = await call("locks", { device_key: KEY, session: ownerTok });
t("recent shows not sent", r.body.recent[0].alert_sent === false && r.body.recent[0].name === "Esi", r.body.recent[0]);
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "esi" });

// 8. No shop number linked: nothing sent, reason recorded
const keep = tables.signin_whatsapp; tables.signin_whatsapp = [];
const s1 = sent.length;
for (let i = 0; i < 5; i++) await call("signin", { device_key: KEY2, staff_uid: "esi", pin: "1111" });
t("no number: not sent", sent.length === s1 && /No shop WhatsApp number/.test(tables.lock_events.at(-1).alert_error));
r = await call("locks", { device_key: KEY, session: ownerTok }); t("alerts_to empty", r.body.alerts_to === "", r.body);
tables.signin_whatsapp = keep;
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "esi" });

// 9. Hourly cap (10 alerts an hour)
for (let i = 0; i < 10; i++) tables.lock_events.push({ kind: "locked", staff_uid: "x", at: new Date().toISOString(), alert_error: "" });
const s2 = sent.length;
for (let i = 0; i < 5; i++) await call("signin", { device_key: KEY2, staff_uid: "esi", pin: "1111" });
t("cap: not sent", sent.length === s2 && /this hour/.test(tables.lock_events.at(-1).alert_error));
tables.lock_events = tables.lock_events.filter(e => e.staff_uid !== "x");

// 10. Offline lock reports from a phone
const s3 = sent.length;
r = await call("lock-report", { device_key: KEY2, staff_uid: "ama", at: new Date(Date.now() - 120000).toISOString() });
t("offline report sent", r.status === 200 && r.body.sent === true && sent.length === s3 + 1 && /while that phone had no internet/.test(sent.at(-1)!) && /Ama/.test(sent.at(-1)!) && /on Till/.test(sent.at(-1)!), sent.at(-1));
r = await call("lock-report", { device_key: KEY2, staff_uid: "ama", at: new Date().toISOString() });
t("same report again dropped", r.body.sent === false && sent.length === s3 + 1, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "ghost", at: new Date().toISOString() }); t("unknown person dropped", r.body.sent === false, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "kofi", at: hoursAgo(30) }); t("old report dropped", r.body.sent === false, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "kofi", at: "soon" }); t("bad time dropped", r.body.sent === false, r);
r = await call("lock-report", { device_key: "c".repeat(64), staff_uid: "kofi", at: new Date().toISOString() }); t("unknown device refused", r.status === 403, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "kofi", at: new Date().toISOString() }); t("2nd person ok", r.body.sent === true, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "esi", at: new Date().toISOString() }); t("3rd ok", r.body.sent === true, r);
r = await call("lock-report", { device_key: KEY2, staff_uid: "own", at: new Date().toISOString() }); t("4th from same device in a day dropped", r.body.sent === false, r);
t("offline reports don't lock anyone on the server", (await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456" })).status === 200);

// 11. Where the wrong PINs came from: device type, IP and country, in the alert and the owner's list
const IPH = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1";
const callH = async (path: string, body: any, headers: Record<string, string>) => { const r = await handler(new Request("http://x/shop-auth/" + path, { method: "POST", body: JSON.stringify(body), headers })); return { status: r.status, body: await r.json() }; };
tables.lock_events = []; tables.auth_failures = [];
const s4 = sent.length;
const H = { "cf-connecting-ip": "41.66.12.34", "cf-ipcountry": "GH", "user-agent": IPH };
for (let i = 0; i < 5; i++) r = await callH("signin", { device_key: KEY2, staff_uid: "kofi", pin: "0000" }, H);
const msg = sent.at(-1)!;
t("alert sent with details", sent.length === s4 + 1, sent.slice(s4));
t("alert has device type, IP, country", /on Till \(Safari on an iPhone, IP 41\.66\.12\.34, Ghana\) at \d\d:\d\d/.test(msg), msg);
t("check line names the device only once", /check who has Till\./.test(msg), msg);
t("still no PIN in alert", !/0000|1357/.test(msg), msg);
t("failures keep IP", tables.auth_failures.every((f: any) => f.ip === "41.66.12.34" && f.country === "GH"), tables.auth_failures);
t("event keeps IP", tables.lock_events[0].ip === "41.66.12.34" && tables.lock_events[0].user_agent === IPH, tables.lock_events[0]);
r = await call("locks", { device_key: KEY, session: ownerTok });
t("owner list shows where from", r.body.recent[0].from === "Safari on an iPhone, IP 41.66.12.34, Ghana", r.body.recent[0]);
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "kofi" });
r = await call("locks", { device_key: KEY, session: ownerTok });
t("unlock line has no IP", r.body.recent[0].kind === "unlocked" && r.body.recent[0].from === "", r.body.recent[0]);
// x-forwarded-for fallback, made-up header values ignored, scripts named as such
tables.lock_events = []; tables.auth_failures = [];
for (let i = 0; i < 5; i++) await callH("signin", { device_key: KEY2, staff_uid: "kofi", pin: "0000" }, { "x-forwarded-for": "102.176.1.2, 10.0.0.1", "cf-ipcountry": "<b>", "user-agent": "python-requests/2.31 http://evil.example" });
t("forwarded IP used, bad country dropped, script named", /\(a script or automated browser, IP 102\.176\.1\.2\)/.test(sent.at(-1)!) && !/evil/.test(sent.at(-1)!), sent.at(-1));
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "kofi" });
tables.lock_events = []; tables.auth_failures = [];
for (let i = 0; i < 5; i++) await callH("signin", { device_key: KEY2, staff_uid: "kofi", pin: "0000" }, { "cf-connecting-ip": "1.2.3.4; drop", "user-agent": "Mozilla/5.0 (Linux; Android 9; Infinix X652C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/101.0.0.0 Mobile Safari/537.36", "cf-ipcountry": "NG" });
t("bad IP dropped, Android named, no model", /\(Chrome on an Android phone, Nigeria\)/.test(sent.at(-1)!) && !/Infinix|drop/.test(sent.at(-1)!), sent.at(-1));
await call("unlock", { device_key: KEY, session: ownerTok, staff_uid: "kofi" });
// offline report from a phone: says the details are from when it reported
tables.lock_events = [];
r = await callH("lock-report", { device_key: KEY2, staff_uid: "esi", at: new Date().toISOString() }, H);
t("offline report: reported later from", /on Till \(it reported this later from Safari on an iPhone, IP 41\.66\.12\.34, Ghana\)/.test(sent.at(-1)!), sent.at(-1));
// IP and browser details older than 30 days are cleared on the next alert
tables.auth_failures.push({ what: "pin", who: "zz", at: new Date(Date.now() - 31 * 86400000).toISOString(), ip: "9.9.9.9", country: "US", user_agent: "x" });
tables.lock_events.push({ kind: "locked", staff_uid: "zz", at: new Date(Date.now() - 31 * 86400000).toISOString(), alert_error: "", ip: "9.9.9.9", country: "US", user_agent: "x" });
tables.auth_failures.push({ what: "pin", who: "zz", at: new Date(Date.now() - 29 * 86400000).toISOString(), ip: "8.8.8.8", country: "US", user_agent: "y" });
for (let i = 0; i < 5; i++) await callH("signin", { device_key: KEY2, staff_uid: "ama", pin: "0000" }, H);
t("old IPs cleared", !tables.auth_failures.some((f: any) => f.ip === "9.9.9.9") && !tables.lock_events.some((f: any) => f.ip === "9.9.9.9"), tables.auth_failures.filter((f: any) => f.who === "zz"));
t("recent IPs kept", tables.auth_failures.some((f: any) => f.ip === "8.8.8.8"));

console.log(`${pass} passed, ${failN} failed`);
if (failN) Deno.exit(1);
