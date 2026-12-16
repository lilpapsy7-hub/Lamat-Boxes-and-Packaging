// Staff and owner sign-in checked on the server.
//
// Sign-in has up to three steps: this device's own key, the person's PIN and, once the owner turns it on,
// a one-time code sent on WhatsApp. For now every code goes to ONE shop WhatsApp number (CallMeBot) that the
// owner links in the staff app. Until the owner links that number and turns the code on, sign-in works
// exactly as before (device key + PIN).
//
//   POST /shop-auth/signin  {device_key, staff_uid, pin, wa_code?: true}
//        -> {token, role, name, expires_at, short_pin}                  (code off)
//        -> {need_code: true, challenge, sent_to, expires_at}          (code on: a code was sent)
//   POST /shop-auth/verify  {device_key, challenge, code}  -> {token, role, name, expires_at, short_pin}
//   POST /shop-auth/status  {device_key}                    -> {wa_code_on}
// Owner only (a current owner sign-in on one of the shop's devices: {device_key, session}):
//   POST /shop-auth/wa-status                        -> {on, linked, sent_to, verified_at}
//   POST /shop-auth/wa-link         {phone, apikey}  -> sends a code to that number: {challenge, sent_to}
//   POST /shop-auth/wa-link-verify  {challenge, code} -> saves the number once its code comes back
//   POST /shop-auth/wa-on / wa-off                   -> turns the code step on or off
//   POST /shop-auth/locks                            -> who is locked out now, recent lock-outs and wrong join codes, where alerts go
//   POST /shop-auth/unlock          {staff_uid}      -> lets that person sign in again straight away
// Any shop device:
//   POST /shop-auth/lock-report     {device_key, staff_uid, at} -> a phone with no internet locked someone out
//                                                       earlier (its own 15-minute lock); tells the owner
//
// The device must be one of the shop's devices (see the devices table). The PIN is checked against
// the staff record's PBKDF2 hash (same as the apps: SHA-256, 120000 rounds, hex salt).
// Wrong PINs are counted: 5 in 15 minutes or 15 in a day lock that person out for a while.
// When a lock starts, the shop WhatsApp number (the one linked for sign-in codes) gets one message naming the
// person, the device, the kind of device and browser, its IP address and country, never the PIN.
// IP addresses and browser details are kept 30 days for security, then cleared. The owner can unlock someone early; that only stops older wrong PINs
// from counting (they stay in auth_failures as history). See the lock_events table.
// Codes: 6 digits, work once, for 5 minutes. 5 wrong tries end a code; 10 wrong codes in 15 minutes lock that
// person out for a while. At most 3 codes per person per 15 minutes (12 a day), and 5 per device per 15 minutes.
// Clients that don't send wa_code: true (older app versions) are told to update while the code step is on.
//
// Emergency switch-off, in the Supabase SQL editor:  update shop_security set wa_code_on = false where id = 1;
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (message: string, status = 400) => json({ error: message }, status);
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (t: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
const minutesAgo = (m: number) => new Date(Date.now() - m * 60000).toISOString();
const SESSION_HOURS = 12;
const KEEP_IP_DAYS = 30;

/* ------------------------------------------------------------ who is asking: IP, country, device type */
type Info = { ip: string; country: string; ua: string };
const NO_INFO: Info = { ip: "", country: "", ua: "" };
function requestInfo(req: Request): Info {
  const h = (k: string) => req.headers.get(k) ?? "";
  const ip = (h("cf-connecting-ip") || h("x-real-ip") || h("x-forwarded-for").split(",")[0]).trim();
  const country = h("cf-ipcountry").trim().toUpperCase();
  return {
    ip: /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : "",
    country: /^[A-Z]{2}$/.test(country) && !["XX", "T1"].includes(country) ? country : "",
    ua: h("user-agent").slice(0, 300),
  };
}
// "Safari on an iPhone", "Chrome on an Android phone". Fixed words only: the user agent is the sender's own text.
function deviceType(ua: string) {
  if (!ua) return "";
  if (/headless|bot|crawl|spider|curl|wget|python|okhttp|go-http|postman|insomnia/i.test(ua)) return "a script or automated browser";
  const os = /iPhone/.test(ua) ? "an iPhone" : /iPad/.test(ua) ? "an iPad" : /Android/.test(ua) ? (/Mobile/.test(ua) ? "an Android phone" : "an Android tablet")
    : /CrOS/.test(ua) ? "a Chromebook" : /Windows/.test(ua) ? "a Windows computer" : /Macintosh|Mac OS X/.test(ua) ? "a Mac (or an iPad)"
    : /Linux/.test(ua) ? "a Linux computer" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet"
    : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  if (br && os) return `${br} on ${os}`;
  return os || (br ? `${br} browser` : "an unknown browser");
}
function countryName(code: string) {
  if (!code) return "";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) || code; } catch (_e) { return code; }
}
// "Safari on an iPhone, IP 41.66.1.2, Ghana"
function whereFrom(i: Info) {
  return [deviceType(i.ua), i.ip ? `IP ${i.ip}` : "", countryName(i.country)].filter(Boolean).join(", ");
}
const CODE_MINUTES = 5;
const CODE_TRIES = 5;

async function pinHash(pin: string, saltHex: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array((saltHex.match(/../g) ?? []).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 120000 }, key, 256));
}
function same(a: string, b: string) { // constant time
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// When the owner last unlocked this person (within a day), or "" if not. Wrong tries before it don't count.
async function lastUnlock(who: string) {
  const { data } = await db.from("lock_events").select("at").eq("kind", "unlocked").eq("staff_uid", who).gt("at", minutesAgo(24 * 60));
  return (data ?? []).reduce((m: string, r: any) => (!m || new Date(r.at) > new Date(m) ? new Date(r.at).toISOString() : m), "");
}
const later = (a: string, b: string) => (b && new Date(b) > new Date(a) ? b : a);
async function failures(who: string, minutes: number, what = "pin") {
  const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true })
    .eq("what", what).eq("who", who).gt("at", later(minutesAgo(minutes), await lastUnlock(who)));
  return count ?? 0;
}
// Whether a person is locked out now, why, and until when.
async function lockState(who: string) {
  const unlocked = await lastUnlock(who);
  const times = async (what: string, minutes: number) => {
    const { data } = await db.from("auth_failures").select("at").eq("what", what).eq("who", who).gt("at", later(minutesAgo(minutes), unlocked));
    return (data ?? []).map((r: any) => new Date(r.at).getTime()).sort((a: number, b: number) => b - a); // newest first
  };
  const pins = await times("pin", 24 * 60), codes = await times("wa_code", 15);
  const now = Date.now(), pins15 = pins.filter((t: number) => t > now - 15 * 60000);
  const at = (t: number) => new Date(t).toISOString();
  let reason = "", until = "";
  if (pins.length >= 15) { reason = "day"; until = at(pins[14] + 24 * 3600000); }
  else if (pins15.length >= 5) { reason = "pin"; until = at(pins15[4] + 15 * 60000); }
  else if (codes.length >= 10) { reason = "code"; until = at(codes[9] + 15 * 60000); }
  return { locked: !!reason, reason, until, wrong_today: pins.length, wrong_15: pins15.length };
}
async function device(deviceKey: string) {
  if (!/^[0-9a-f]{64}$/.test(deviceKey)) return { error: fail("Unknown device. Join the shop again.", 403) };
  const { data: dev } = await db.from("devices").select("id, name, revoked_at").eq("key_hash", await sha(deviceKey)).maybeSingle();
  if (!dev) return { error: fail("Unknown device. Join the shop again.", 403) };
  if (dev.revoked_at) return { error: fail("This device was removed from the shop. Ask the owner for a join code.", 403) };
  return { dev };
}
async function staffRecord(staffUid: string) {
  const { data: rec } = await db.from("records").select("data").eq("kind", "staff").eq("uid", staffUid).maybeSingle();
  return rec?.data ?? {};
}
async function newSession(dev: { id: string }, staffUid: string, d: any, pinLength: number) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_HOURS * 3600000).toISOString();
  await db.from("sessions").delete().lt("expires_at", new Date().toISOString());
  const role = d.role === "owner" ? "owner" : "staff";
  const ins = await db.from("sessions").insert({
    token_hash: await sha(token), device_id: dev.id, staff_uid: staffUid, staff_name: String(d.name ?? ""),
    role, expires_at: expires,
  });
  if (ins.error) return fail("Could not sign in. Try again.", 500);
  await db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", dev.id);
  return json({ token, role, name: d.name ?? "", expires_at: expires, short_pin: pinLength < 6 });
}

/* ------------------------------------------------------------ WhatsApp codes (CallMeBot) */
// Ghana numbers: 024 123 4567 -> +233241234567 (same as shop-notify)
function intl(phone: string) {
  const d = String(phone ?? "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("00")) return "+" + d.slice(2);
  if (d.startsWith("0")) return "+233" + d.slice(1);
  if (d.startsWith("233")) return "+" + d;
  return "+" + d;
}
const masked = (phone: string) => "…" + String(phone ?? "").replace(/\D/g, "").slice(-4);
async function send(phone: string, apikey: string, text: string): Promise<string> {
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&apikey=${encodeURIComponent(apikey)}&text=${encodeURIComponent(text)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const body = (await res.text()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (!res.ok || (/error|invalid|not valid|wrong/i.test(body) && !/queued|sent/i.test(body))) return body.slice(0, 200) || `HTTP ${res.status}`;
    return "";
  } catch (_e) {
    return "Could not reach the WhatsApp bot.";
  }
}
function sixDigits() { // uniform 000000-999999 (rejection sampling, no modulo bias)
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < 4294000000) return String(buf[0] % 1000000).padStart(6, "0");
  }
}
async function codeOn() {
  const { data } = await db.from("shop_security").select("wa_code_on").eq("id", 1).maybeSingle();
  return !!data?.wa_code_on;
}
async function shopNumber() {
  const { data } = await db.from("signin_whatsapp").select("phone, apikey, verified_at").eq("id", 1).maybeSingle();
  return data;
}

/* ------------------------------------------------------------ lock-out alerts to the shop WhatsApp number */
const ALERTS_PER_HOUR = 10;
function clock(iso: string) { // shop time (Accra)
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Accra", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  } catch (_e) { return new Date(iso).toISOString().slice(11, 16); }
}
function alertText(kind: string, name: string, devName: string, when: string, until: string, info: Info = NO_INFO) {
  const from = whereFrom(info);
  const on = from ? `${devName} (${kind === "locked_offline" ? "it reported this later from " : ""}${from})` : devName;
  const sooner = `To let ${name} in sooner: staff app, Today, Locked out staff, Unlock.`;
  const check = `If that wasn't ${name}, check who has ${devName}.`;
  if (kind === "locked_day") {
    return `Shop Sales: ${name} is locked out of the staff app after 15 wrong PINs today. The last try was on ${on} at ${clock(when)}. ` +
      `It lifts at ${clock(until)} tomorrow. ${check} ${sooner}`;
  }
  if (kind === "locked_offline") {
    return `Shop Sales: ${name} was locked out of the staff app on ${on} at ${clock(when)} after 5 wrong PINs, while that phone had no internet. ` +
      `The phone lets them try again 15 minutes later. ${check}`;
  }
  return `Shop Sales: ${name} is locked out of the staff app after 5 wrong PINs on ${on} at ${clock(when)}. ` +
    `It lifts by itself at ${clock(until)}. ${check} ${sooner}`;
}
// Records the lock and sends one WhatsApp message about it (if a shop number is linked and the hourly cap allows).
async function lockAlert(kind: "locked" | "locked_day" | "locked_offline", staffUid: string, name: string,
                         dev: { id: string; name?: string }, when: string, until = "", info: Info = NO_INFO) {
  const devName = String(dev.name || "a shop device").slice(0, 40);
  const num = await shopNumber();
  const { count } = await db.from("lock_events").select("id", { count: "exact", head: true }).neq("kind", "unlocked").gt("at", minutesAgo(60));
  let alertError = "";
  if (!num) alertError = "No shop WhatsApp number is linked.";
  else if ((count ?? 0) >= ALERTS_PER_HOUR) alertError = `More than ${ALERTS_PER_HOUR} lock-out alerts this hour; not sent.`;
  else alertError = await send(num.phone, num.apikey, alertText(kind, name.slice(0, 40), devName, when, until, info));
  await db.from("lock_events").insert({
    kind, staff_uid: staffUid, device_id: dev.id, happened_at: when, alert_error: alertError.slice(0, 200),
    ip: info.ip || null, country: info.country || null, user_agent: info.ua || null,
  });
  await forgetOldIps();
  if (alertError) console.error("lock-out alert not sent:", alertError);
}
// IP addresses and browser details are only kept for KEEP_IP_DAYS.
async function forgetOldIps() {
  const old = minutesAgo(KEEP_IP_DAYS * 24 * 60);
  await db.from("lock_events").update({ ip: null, country: null, user_agent: null }).lt("at", old).not("ip", "is", null);
  await db.from("auth_failures").update({ ip: null, country: null, user_agent: null }).lt("at", old).not("ip", "is", null);
}
// Sends in the background where the runtime allows it, so the person's sign-in screen doesn't wait for WhatsApp.
function inBackground(p: Promise<unknown>) {
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) { rt.waitUntil(p.catch((e) => console.error(e))); return Promise.resolve(); }
  return p.catch((e) => console.error(e));
}

async function sentSince(column: "staff_uid" | "device_id", value: string, minutes: number, purpose?: string) {
  let q = db.from("signin_codes").select("token_hash", { count: "exact", head: true }).eq(column, value).gt("created_at", minutesAgo(minutes));
  if (purpose) q = q.eq("purpose", purpose);
  const { count } = await q;
  return count ?? 0;
}
// Makes a code, stores its hash, sends it. Returns {challenge, expires_at} or {error}.
async function issueCode(o: { purpose: "signin" | "link"; deviceId: string; staffUid: string; phone: string; apikey: string;
                              text: (code: string) => string; holdNumber?: boolean }) {
  const challenge = randomToken(), code = sixDigits();
  const tokenHash = await sha(challenge);
  const expires = new Date(Date.now() + CODE_MINUTES * 60000).toISOString();
  await db.from("signin_codes").delete().lt("created_at", minutesAgo(2 * 24 * 60)); // keep two days for the limits
  const ins = await db.from("signin_codes").insert({
    token_hash: tokenHash, purpose: o.purpose, device_id: o.deviceId, staff_uid: o.staffUid,
    code_hash: await sha(challenge + ":" + code), expires_at: expires,
    phone: o.holdNumber ? o.phone : null, apikey: o.holdNumber ? o.apikey : null,
  });
  if (ins.error) return { error: fail("Could not make a code. Try again.", 500) };
  const err = await send(o.phone, o.apikey, o.text(code));
  if (err) {
    await db.from("signin_codes").delete().eq("token_hash", tokenHash);
    return { error: fail(`The WhatsApp code didn't go through: ${err}. Try again in a minute.`, 502) };
  }
  return { challenge, expires_at: expires };
}
// Checks a typed code against a challenge made on this device. Returns the code row or {error}.
async function useCode(purpose: "signin" | "link", deviceId: string, challenge: string, code: string) {
  if (!/^[0-9a-f]{64}$/.test(challenge)) return { error: fail("That code has run out. Ask for a new one.", 410) };
  const { data: row } = await db.from("signin_codes").select("*").eq("token_hash", await sha(challenge)).maybeSingle();
  if (!row || row.purpose !== purpose || row.device_id !== deviceId || row.used_at || new Date(row.expires_at) <= new Date()) {
    return { error: fail("That code has run out. Ask for a new one.", 410) };
  }
  if (row.tries >= CODE_TRIES) return { error: fail("Too many wrong codes. Ask for a new one.", 429) };
  const who = row.staff_uid || "device:" + deviceId;
  if ((await failures(who, 15, "wa_code")) >= 10) return { error: fail("Too many wrong codes. Wait 15 minutes, then try again.", 429) };
  const typed = String(code ?? "").replace(/\D/g, "");
  if (typed.length !== 6 || !same(await sha(challenge + ":" + typed), row.code_hash)) {
    await db.from("signin_codes").update({ tries: row.tries + 1 }).eq("token_hash", row.token_hash);
    await db.from("auth_failures").insert({ what: "wa_code", who });
    const left = CODE_TRIES - row.tries - 1;
    return { error: fail(left > 0 ? `That code is wrong. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code is wrong. Ask for a new one.", 401) };
  }
  // use it once, even if two taps arrive together
  const { data: used } = await db.from("signin_codes").update({ used_at: new Date().toISOString() })
    .eq("token_hash", row.token_hash).is("used_at", null).select("token_hash");
  if (!used?.length) return { error: fail("That code has run out. Ask for a new one.", 410) };
  return { row };
}

/* ------------------------------------------------------------ sign-in */
async function signin(body: any, info: Info = NO_INFO) {
  const staffUid = String(body?.staff_uid ?? ""), pin = String(body?.pin ?? "");
  const { dev, error } = await device(String(body?.device_key ?? ""));
  if (error) return error;
  if (!staffUid || staffUid.length > 64) return fail("Name or PIN is wrong.", 401);
  if ((await failures(staffUid, 15)) >= 5) return fail("Too many wrong PINs. Wait 15 minutes, then try again.", 429);
  if ((await failures(staffUid, 24 * 60)) >= 15) return fail("Too many wrong PINs today. Try again tomorrow, or ask the owner.", 429);
  const d = await staffRecord(staffUid);
  const ok = /^\d{4,8}$/.test(pin) && d.pin_hash && d.pin_salt && Number(d.active ?? 1) && same(await pinHash(pin, d.pin_salt), d.pin_hash);
  if (!ok) {
    await db.from("auth_failures").insert({ what: "pin", who: staffUid, ip: info.ip || null, country: info.country || null, user_agent: info.ua || null });
    if (d.name) { // a lock that starts with this try: tell the owner once (not for made-up names)
      const st = await lockState(staffUid); // counts only reach 5 (or 15) once: later tries are refused before counting
      const kind = st.wrong_today === 15 ? "locked_day" : st.wrong_15 === 5 ? "locked" : "";
      if (kind) await inBackground(lockAlert(kind, staffUid, String(d.name), dev, new Date().toISOString(), st.until, info));
    }
    return fail("Name or PIN is wrong.", 401);
  }
  if (!(await codeOn())) return await newSession(dev, staffUid, d, pin.length);

  const num = await shopNumber();
  if (!num) { // can't happen through the app (it needs a checked number to turn on); don't lock the shop out
    console.error("wa_code_on is set but no shop WhatsApp number is linked; signing in with device + PIN");
    return await newSession(dev, staffUid, d, pin.length);
  }
  if (body?.wa_code !== true) {
    return fail("Sign-in now needs a WhatsApp code, and this app is too old for it. Close the app fully and open it again to update, or update the shop PC app.", 426);
  }
  if ((await sentSince("staff_uid", staffUid, 15, "signin")) >= 3) return fail("Three codes were sent in the last 15 minutes. Use the newest one, or wait a few minutes.", 429);
  if ((await sentSince("staff_uid", staffUid, 24 * 60, "signin")) >= 12) return fail("Too many codes today. Try again tomorrow, or ask the owner.", 429);
  if ((await sentSince("device_id", dev.id, 15)) >= 5) return fail("Too many codes from this device. Wait 15 minutes, then try again.", 429);
  const name = String(d.name ?? "staff").slice(0, 40);
  const out = await issueCode({
    purpose: "signin", deviceId: dev.id, staffUid, phone: num.phone, apikey: num.apikey,
    text: (c) => `Shop Sales sign-in code for ${name} on ${String(dev.name || "a device").slice(0, 40)}: ${c}\nIt works once, for ${CODE_MINUTES} minutes. Only give it to ${name}, in person or by phone.`,
  });
  if (out.error) return out.error;
  return json({ need_code: true, challenge: out.challenge, sent_to: masked(num.phone), expires_at: out.expires_at, short_pin: pin.length < 6 });
}

async function verify(body: any) {
  const { dev, error } = await device(String(body?.device_key ?? ""));
  if (error) return error;
  const used = await useCode("signin", dev.id, String(body?.challenge ?? ""), String(body?.code ?? ""));
  if (used.error) return used.error;
  const staffUid = used.row.staff_uid;
  const d = await staffRecord(staffUid);
  if (!d.pin_hash || !Number(d.active ?? 1)) return fail("Name or PIN is wrong.", 401); // removed while the code was out
  return await newSession(dev, staffUid, d, 6); // the PIN-length tip was already given by the app at step two
}

/* ------------------------------------------------------------ owner: the shop WhatsApp number */
async function owner(body: any) {
  const { dev, error } = await device(String(body?.device_key ?? ""));
  if (error) return { error };
  const tokenHash = await sha(String(body?.session ?? ""));
  const { data: s } = await db.from("sessions").select("role, expires_at, device_id, staff_uid").eq("token_hash", tokenHash).maybeSingle();
  if (!s || s.device_id !== dev.id || s.role !== "owner" || new Date(s.expires_at) <= new Date()) {
    return { error: fail("Owner sign-in needed. Sign in again as the owner with internet on.", 403) };
  }
  return { dev, tokenHash, staffUid: s.staff_uid as string };
}
async function locksList() {
  const { data: staff } = await db.from("records").select("uid, data").eq("kind", "staff");
  const people = [];
  for (const r of staff ?? []) {
    const d = r.data ?? {};
    if (!Number(d.active ?? 1) || !d.name) continue;
    people.push({ uid: r.uid, name: String(d.name), ...(await lockState(r.uid)) });
  }
  people.sort((a: any, b: any) => Number(b.locked) - Number(a.locked) || a.name.localeCompare(b.name));
  const names = Object.fromEntries((staff ?? []).map((r: any) => [r.uid, String(r.data?.name ?? "")]));
  const { data: devs } = await db.from("devices").select("id, name");
  const devNames = Object.fromEntries((devs ?? []).map((x: any) => [x.id, String(x.name ?? "")]));
  const { data: ev } = await db.from("lock_events").select("at, kind, staff_uid, device_id, alert_error, ip, country, user_agent, tries").gt("at", minutesAgo(7 * 24 * 60));
  const recent = (ev ?? []).sort((a: any, b: any) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 8)
    .map((e: any) => ({ at: e.at, kind: e.kind, name: e.kind === "join_wrong" ? "" : names[e.staff_uid] || "Someone", device: devNames[e.device_id] || "",
      alert_sent: e.kind === "unlocked" ? null : !e.alert_error, alert_error: e.alert_error || "", tries: e.tries ?? null,
      from: e.kind === "unlocked" ? "" : whereFrom({ ip: e.ip ?? "", country: e.country ?? "", ua: e.user_agent ?? "" }) }));
  const num = await shopNumber();
  return json({ people, recent, alerts_to: num ? masked(num.phone) : "" });
}
async function lockReport(body: any, info: Info = NO_INFO) {
  const { dev, error } = await device(String(body?.device_key ?? ""));
  if (error) return error;
  const staffUid = String(body?.staff_uid ?? "").slice(0, 64);
  const when = new Date(String(body?.at ?? ""));
  const d = staffUid ? await staffRecord(staffUid) : {};
  // Old, future or unknown reports are dropped quietly so the phone stops resending them.
  if (!d.name || isNaN(when.getTime()) || when.getTime() < Date.now() - 24 * 3600000 || when.getTime() > Date.now() + 5 * 60000) return json({ ok: true, sent: false });
  const { data: mine } = await db.from("lock_events").select("staff_uid, at").eq("kind", "locked_offline").eq("device_id", dev.id).gt("at", minutesAgo(24 * 60));
  if ((mine ?? []).length >= 3 || (mine ?? []).some((e: any) => e.staff_uid === staffUid && new Date(e.at).getTime() > Date.now() - 20 * 60000)) return json({ ok: true, sent: false });
  await inBackground(lockAlert("locked_offline", staffUid, String(d.name), dev, when.toISOString(), "", info));
  return json({ ok: true, sent: true });
}
async function waStatus() {
  const num = await shopNumber();
  return json({ on: await codeOn(), linked: !!num, sent_to: num ? masked(num.phone) : "", verified_at: num?.verified_at ?? null });
}

Deno.serve(async (req): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return fail("Not found", 404);
  const path = new URL(req.url).pathname.split("/").pop();
  try {
    const body = await req.json().catch(() => ({}));
    const info = requestInfo(req);
    if (path === "signin") return await signin(body, info);
    if (path === "verify") return await verify(body);
    if (path === "status") {
      const { error } = await device(String(body?.device_key ?? ""));
      if (error) return error;
      return json({ wa_code_on: await codeOn() });
    }
    if (path === "lock-report") return await lockReport(body, info);
    if (!path?.startsWith("wa-") && path !== "locks" && path !== "unlock") return fail("Not found", 404);

    const me = await owner(body);
    if (me.error) return me.error;
    if (path === "locks") return await locksList();
    if (path === "unlock") {
      const staffUid = String(body?.staff_uid ?? "").slice(0, 64);
      const d = staffUid ? await staffRecord(staffUid) : {};
      if (!d.name) return fail("That staff member wasn't found. Sync and try again.", 404);
      const { error } = await db.from("lock_events").insert({ kind: "unlocked", staff_uid: staffUid, device_id: me.dev.id, by_uid: me.staffUid });
      if (error) return fail("Could not unlock. Try again.", 500);
      return await locksList();
    }
    if (path === "wa-status") return await waStatus();
    if (path === "wa-link") {
      const phone = intl(String(body?.phone ?? ""));
      const apikey = String(body?.apikey ?? "").trim().slice(0, 40);
      if (phone.replace(/\D/g, "").length < 11) return fail("Type the WhatsApp number, like 024 123 4567.");
      if (!/^[A-Za-z0-9]{4,40}$/.test(apikey)) return fail("Type the API key the WhatsApp bot sent (letters and numbers).");
      if ((await sentSince("device_id", me.dev.id, 15, "link")) >= 3) return fail("Three test codes were sent in the last 15 minutes. Wait a few minutes.", 429);
      const out = await issueCode({
        purpose: "link", deviceId: me.dev.id, staffUid: me.staffUid, phone, apikey, holdNumber: true,
        text: (c) => `Shop Sales: your code to link this number for staff sign-in codes is ${c}. It works for ${CODE_MINUTES} minutes.`,
      });
      if (out.error) return out.error;
      return json({ challenge: out.challenge, sent_to: masked(phone), expires_at: out.expires_at });
    }
    if (path === "wa-link-verify") {
      const used = await useCode("link", me.dev.id, String(body?.challenge ?? ""), String(body?.code ?? ""));
      if (used.error) return used.error;
      const { error } = await db.from("signin_whatsapp").upsert({
        id: 1, phone: used.row.phone, apikey: used.row.apikey, verified_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      });
      await db.from("signin_codes").update({ phone: null, apikey: null }).eq("token_hash", used.row.token_hash);
      if (error) return fail("Could not save the number. Try again.", 500);
      return await waStatus();
    }
    if (path === "wa-on") {
      if (!(await shopNumber())) return fail("Link and check the shop WhatsApp number first.");
      const { error } = await db.from("shop_security").update({ wa_code_on: true, wa_code_changed_at: new Date().toISOString() }).eq("id", 1);
      if (error) return fail("Could not turn it on. Try again.", 500);
      // everyone else signs in again, this time with a code (this owner sign-in stays)
      await db.from("sessions").delete().neq("token_hash", me.tokenHash);
      return await waStatus();
    }
    if (path === "wa-off") {
      const { error } = await db.from("shop_security").update({ wa_code_on: false, wa_code_changed_at: new Date().toISOString() }).eq("id", 1);
      if (error) return fail("Could not turn it off. Try again.", 500);
      return await waStatus();
    }
    return fail("Not found", 404);
  } catch (e) {
    console.error(e);
    return fail("Something went wrong. Please try again.", 500);
  }
});
