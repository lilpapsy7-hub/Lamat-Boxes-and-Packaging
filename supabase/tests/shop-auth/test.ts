// Checks shop-auth against an in-memory fake database and a fake WhatsApp bot. Nothing real is touched.
// Run from this folder:  deno run --allow-env --allow-read --import-map=import_map.json test.ts
import { tables } from "./mock_supabase.ts";
Deno.env.set("SUPABASE_URL", "http://x"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "k");
let handler: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; };
const sent: { url: string }[] = [];
let botFails = false;
globalThis.fetch = (async (u: string) => { sent.push({ url: String(u) }); return new Response(botFails ? "APIKey is invalid" : "Message queued"); }) as any;
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, "0")).join("");
const sha = async (t: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
async function pinHash(pin: string, saltHex: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array((saltHex.match(/../g) ?? []).map(h => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 120000 }, key, 256));
}
const KEY = "a".repeat(64), KEY2 = "b".repeat(64);
const salt = "00112233445566778899aabbccddeeff";
tables.devices = [{ id: "d1", name: "Owner phone", key_hash: await sha(KEY), revoked_at: null }, { id: "d2", name: "Till", key_hash: await sha(KEY2), revoked_at: null }];
tables.records = [{ kind: "staff", uid: "own", data: { name: "Papa", role: "owner", active: 1, pin_salt: salt, pin_hash: await pinHash("123456", salt) } },
                  { kind: "staff", uid: "ama", data: { name: "Ama", role: "staff", active: 1, pin_salt: salt, pin_hash: await pinHash("2468", salt) } }];
tables.shop_security = [{ id: 1, wa_code_on: false }];
tables.auth_failures = []; tables.sessions = []; tables.signin_codes = []; tables.signin_whatsapp = [];
await import("../../functions/shop-auth/index.ts");
const call = async (path: string, body: any) => { const r = await handler(new Request("http://x/shop-auth/" + path, { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const lastCode = () => decodeURIComponent(new URL(sent[sent.length - 1].url).searchParams.get("text")!).match(/\b(\d{6})\b/)![1];
let pass = 0, failN = 0;
const t = (name: string, cond: boolean, extra?: unknown) => { if (cond) pass++; else { failN++; console.log("FAIL", name, JSON.stringify(extra)); } };

// 1. Off: works exactly as before
let r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456" });
t("off: token", r.status === 200 && !!r.body.token && r.body.role === "owner", r);
const ownerTok = r.body.token;
r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "000000" });
t("off: wrong pin", r.status === 401, r);
r = await call("status", { device_key: KEY }); t("status off", r.body.wa_code_on === false, r);
// 2. Can't turn on without a linked number; non-owner can't use wa- endpoints
r = await call("wa-on", { device_key: KEY, session: ownerTok }); t("on needs number", r.status === 400, r);
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468" });
r = await call("wa-status", { device_key: KEY2, session: r.body.token }); t("staff session not owner", r.status === 403, r);
r = await call("wa-status", { device_key: KEY2, session: ownerTok }); t("owner session on other device refused", r.status === 403, r);
// 3. Link: bad key refused without saving; good one sends a code; wrong code; right code saves
botFails = true;
r = await call("wa-link", { device_key: KEY, session: ownerTok, phone: "024 123 4567", apikey: "123456" });
t("link bot fail", r.status === 502 && tables.signin_codes.length === 0, r);
botFails = false;
r = await call("wa-link", { device_key: KEY, session: ownerTok, phone: "024 123 4567", apikey: "123456" });
t("link sent", r.status === 200 && r.body.sent_to === "…4567" && sent.at(-1)!.url.includes("%2B233241234567"), r);
const linkCh = r.body.challenge, linkCode = lastCode();
t("code not stored plain", !JSON.stringify(tables.signin_codes).includes('"' + linkCode + '"'));
r = await call("wa-link-verify", { device_key: KEY, session: ownerTok, challenge: linkCh, code: linkCode === "111111" ? "222222" : "111111" });
t("link wrong code", r.status === 401 && tables.signin_whatsapp.length === 0, r);
r = await call("wa-link-verify", { device_key: KEY, session: ownerTok, challenge: linkCh, code: linkCode });
t("link saved", r.status === 200 && r.body.linked && !r.body.on && tables.signin_whatsapp.length === 1, r);
t("pending key cleared", tables.signin_codes.every(c => !c.apikey));
r = await call("wa-link-verify", { device_key: KEY, session: ownerTok, challenge: linkCh, code: linkCode });
t("link code single use", r.status === 410, r);
// 4. Turn on: other sessions removed, owner's stays
r = await call("wa-on", { device_key: KEY, session: ownerTok });
t("on", r.status === 200 && r.body.on === true, r);
t("others signed out", tables.sessions.length === 1 && tables.sessions[0].staff_uid === "own");
// 5. Old app refused; wrong PIN still counted, no code sent
const before = sent.length;
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468" }); t("old app 426", r.status === 426 && !r.body.token, r);
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "1111", wa_code: true }); t("wrong pin no code", r.status === 401 && sent.length === before, r);
// 6. New app: code needed; verify gives session; wrong device/challenge refused
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468", wa_code: true });
t("need code", r.status === 200 && r.body.need_code && !r.body.token && r.body.sent_to === "…4567", r);
let ch = r.body.challenge, code = lastCode();
t("message names person", decodeURIComponent(sent.at(-1)!.url).includes("Ama"));
r = await call("verify", { device_key: KEY, challenge: ch, code }); t("other device can't use code", r.status === 410, r);
r = await call("verify", { device_key: KEY2, challenge: ch, code }); t("verify ok", r.status === 200 && r.body.token && r.body.role === "staff", r);
r = await call("verify", { device_key: KEY2, challenge: ch, code }); t("single use", r.status === 410, r);
// 7. Five wrong tries ends the code
r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456", wa_code: true });
ch = r.body.challenge; code = lastCode();
const wrong = code === "000000" ? "000001" : "000000";
for (let i = 0; i < 5; i++) r = await call("verify", { device_key: KEY, challenge: ch, code: wrong });
t("5th wrong", r.status === 401 && /Ask for a new one/.test(r.body.error), r);
r = await call("verify", { device_key: KEY, challenge: ch, code }); t("dead after 5", r.status === 429, r);
// 8. Expired code
r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456", wa_code: true });
ch = r.body.challenge; code = lastCode();
tables.signin_codes.forEach(c => { if (c.purpose === "signin") c.expires_at = new Date(Date.now() - 1000).toISOString(); });
r = await call("verify", { device_key: KEY, challenge: ch, code }); t("expired", r.status === 410, r);
// 9. Send limit: 3 per person per 15 min (owner already had 2)
r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456", wa_code: true }); t("3rd send ok", r.status === 200 && r.body.need_code, r);
const ch3 = r.body.challenge, code3 = lastCode();
r = await call("signin", { device_key: KEY, staff_uid: "own", pin: "123456", wa_code: true }); t("4th send limited", r.status === 429, r);
r = await call("verify", { device_key: KEY, challenge: ch3, code: code3 }); t("owner verify", r.status === 200 && r.body.role === "owner", r);
const tok2 = r.body.token;
// 10. Bot down while on: sign-in fails cleanly, no leftover code; owner can still turn off
tables.signin_codes = [];
botFails = true;
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468", wa_code: true });
t("bot down", r.status === 502 && tables.signin_codes.length === 0 && !r.body.token, r);
botFails = false;
r = await call("wa-off", { device_key: KEY, session: tok2 }); t("off", r.status === 200 && r.body.on === false, r);
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468", wa_code: true }); t("off again: token", r.status === 200 && !!r.body.token, r);
// 11. Removed device
tables.devices[1].revoked_at = new Date().toISOString();
r = await call("signin", { device_key: KEY2, staff_uid: "ama", pin: "2468", wa_code: true }); t("removed device", r.status === 403, r);
console.log(`${pass} passed, ${failN} failed`);
if (failN) Deno.exit(1);
