// Staff and owner sign-in checked on the server.
//   POST /shop-auth/signin  {device_key, staff_uid, pin} -> {token, role, name, expires_at}
// The device must be one of the shop's devices (see the devices table). The PIN is checked against
// the staff record's PBKDF2 hash (same as the apps: SHA-256, 120000 rounds, hex salt).
// Wrong PINs are counted: 5 in 15 minutes or 15 in a day lock that person out for a while.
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
const SESSION_HOURS = 12;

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
async function failures(who: string, minutes: number) {
  const since = new Date(Date.now() - minutes * 60000).toISOString();
  const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true })
    .eq("what", "pin").eq("who", who).gt("at", since);
  return count ?? 0;
}

async function signin(body: any) {
  const deviceKey = String(body?.device_key ?? ""), staffUid = String(body?.staff_uid ?? ""), pin = String(body?.pin ?? "");
  if (!/^[0-9a-f]{64}$/.test(deviceKey)) return fail("Unknown device. Join the shop again.", 403);
  const { data: dev } = await db.from("devices").select("id, name, revoked_at").eq("key_hash", await sha(deviceKey)).maybeSingle();
  if (!dev) return fail("Unknown device. Join the shop again.", 403);
  if (dev.revoked_at) return fail("This device was removed from the shop. Ask the owner for a join code.", 403);
  if (!staffUid || staffUid.length > 64) return fail("Name or PIN is wrong.", 401);
  if ((await failures(staffUid, 15)) >= 5) return fail("Too many wrong PINs. Wait 15 minutes, then try again.", 429);
  if ((await failures(staffUid, 24 * 60)) >= 15) return fail("Too many wrong PINs today. Try again tomorrow, or ask the owner.", 429);
  const { data: rec } = await db.from("records").select("data").eq("kind", "staff").eq("uid", staffUid).maybeSingle();
  const d = rec?.data ?? {};
  const ok = /^\d{4,8}$/.test(pin) && d.pin_hash && d.pin_salt && Number(d.active ?? 1) && same(await pinHash(pin, d.pin_salt), d.pin_hash);
  if (!ok) {
    await db.from("auth_failures").insert({ what: "pin", who: staffUid });
    return fail("Name or PIN is wrong.", 401);
  }
  const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const expires = new Date(Date.now() + SESSION_HOURS * 3600000).toISOString();
  await db.from("sessions").delete().lt("expires_at", new Date().toISOString());
  const ins = await db.from("sessions").insert({
    token_hash: await sha(token), device_id: dev.id, staff_uid: staffUid, staff_name: String(d.name ?? ""),
    role: d.role === "owner" ? "owner" : "staff", expires_at: expires,
  });
  if (ins.error) return fail("Could not sign in. Try again.", 500);
  await db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", dev.id);
  return json({ token, role: d.role === "owner" ? "owner" : "staff", name: d.name ?? "", expires_at: expires,
                short_pin: pin.length < 6 });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return fail("Not found", 404);
  const path = new URL(req.url).pathname.split("/").pop();
  try {
    const body = await req.json().catch(() => ({}));
    if (path === "signin") return await signin(body);
    return fail("Not found", 404);
  } catch (e) {
    console.error(e);
    return fail("Something went wrong. Please try again.", 500);
  }
});
