// Customer website orders, paid online with Paystack (MoMo or card, in GHS).
//   POST /shop-orders/start    {items:[{uid,size,qty} | {hamper:{box:{uid,size},items:[{name,qty}]},qty}], gift?:{message,wrap}, customer:{name,phone,email,note}, pay:"shop"|"online"|"momo",
//                               pay_method:"Cash"|"MoMo"|"Card" (pay "shop" only: how the customer will pay),
//                               delivery:{area,address} (leave out for pickup), return_url}
//        Delivery fees come from the shop's "delivery" setting; a fee is added as a line "Delivery (Area)".
//        pay "shop": the order is placed for collection and paid at the shop. It appears in the
//        phone app's Orders tab (a "web_order" record); staff take payment when the customer collects.
//        -> prices are looked up here (never trusted from the browser), order saved as pending,
//           returns the Paystack checkout link.
//        pay "momo": manual Mobile Money. The customer sends the total to the shop's MoMo number (the
//        "momo" setting) and attaches a screenshot of the MoMo payment {momo:{proof: "data:image/jpeg;base64,...",
//        sender}} (older pages send a typed transaction ID {momo:{txid}} instead). The screenshot is kept in the
//        private "momo-proofs" storage bucket. The order goes to the Orders tab as "MoMo sent, check it"; staff
//        look at the screenshot (POST /proof), check the money shows on the shop's MoMo, then confirm it, which
//        records the sale as MoMo. The same screenshot can't pay for two orders.
//        pay "prompt": MoMo prompt, like paying in a delivery app. {prompt:{phone, network:"mtn"|"vod"|"atl"}}.
//        Paystack sends a payment request to that MoMo number; the customer approves it with their MoMo PIN
//        (Telecel may ask for a code first). The order is saved as pending and returns {reference, status:
//        "waiting"|"otp"|"paid"|"failed", text}. It is marked paid only when Paystack confirms the payment
//        (webhook, or /prompt asking Paystack), exactly like a payment on Paystack's page.
//        pay "online" with card_only:true: Paystack's page with card only (MoMo then goes by prompt).
//   POST /shop-orders/book     {setup, date, time, location, landmark, map, guests, customer:{name,phone,note}}
//        A decor or picnic booking: saved as a "booking" record (source "website") for the shop apps.
//   POST /shop-orders/chat-start {name, phone, message, transcript, page} -> {id, token}: a live chat with staff
//   POST /shop-orders/chat-send  {id, token, text}    POST /shop-orders/chat-poll {id, token} -> {status, messages}
//        Saved as "chat" and "chat_msg" records; staff reply from the staff app's Chats tab.
//        A chat closes by itself after 5 minutes with no message from either side (closed_by "timeout").
//   POST /shop-orders/places   {q} -> {results:[{label, lat, lon}]}, or {lat, lon, reverse:true} -> {label}: address help
//   POST /shop-orders/status   {reference}  -> checks with Paystack, returns the order summary.
//   POST /shop-orders/prompt   {reference} -> asks Paystack how a MoMo prompt payment stands: {status: waiting|otp|paid|failed, text}
//                              {reference, otp} -> sends the code the customer was given (Telecel) to Paystack.
//   POST /shop-orders/proof    {reference, device_key, session} -> {url}: a link to that order's MoMo screenshot,
//                              good for 10 minutes. Staff or owner only (a current sign-in on one of the shop's devices).
//   POST /shop-orders/track    {refs:[...]} -> "My orders" on the customer's device: each order's progress.
//                              {reference, phone} -> the same for one order, when the phone matches (adds it to "My orders").
//   POST /shop-orders/review   {reference, phone, answers:{quality,packaging,on_time,value,recommend} each 1-5, text, name}
//                              -> a customer's review of an order they have received: 5 quick questions and an optional
//                              comment. Saved as one "review" record, status "pending", with the overall stars (the
//                              average of the 5 answers, rounded) and every product in the order (product_uids), until
//                              the owner approves it in the staff app; approved ones appear in shop_catalog under each
//                              of those products. The older form {reference, phone, product_uid, rating 1-5, text, name}
//                              (one item) still works for pages opened before this change.
//   POST /shop-orders/wa-intent {kind:"cart", items, customer?} | {kind:"quote", quote:{item,qty,size,needed,notes}, customer}
//                              -> a WhatsApp alert to the staff when a customer taps "Order on WhatsApp" or sends a quote.
//   POST /shop-orders/visit    {tab, ev, path, item, ref, utm, link} -> 204. A website visit event, sent through the
//                              Worker's /api/v (which adds x-visit-country). No IP, cookie or name is stored; see site_visits.
//   POST /shop-orders/visits   {device_key, session} -> website numbers for the staff app: visits per day (14 days),
//                              today and this week (product, builder, cart, checkout, order), top products, where visitors
//                              came from, and "leads": people who left their own name and phone (an order, booking or
//                              chat) and haven't finished, ranked hot/warm/cold by simple rules. Staff or owner only.
//   POST /shop-orders/webhook  (Paystack calls this; signature checked)
//   POST /shop-orders/info     -> {pay_online}: true once the Paystack key is set; {momo_prompt}: true once it is the LIVE key
// A payment Paystack made in TEST mode (domain "test") is never counted as money: its sale is saved already voided
// and the order is marked cancelled for the staff, so a test can't end up handed over or in the takings.
// When an order is paid online it is written as a "sale" record (payment MoMo or Card, served by
// "Website") so it shows in the Windows and phone apps and in the reports, plus a "web_order" record
// marked paid so staff see it in the phone app's Orders tab and hand it over.
// The Windows app only accepts the payments Cash, MoMo and Card, so never write anything else.
// Visitor check: start, book and chat-start also take {human}, the token from the Cloudflare Turnstile box on
// the website. Once TURNSTILE_SECRET_KEY is set, a request without a good token is refused, so scripts can't
// flood the Orders tab or the staff's WhatsApp. If Cloudflare can't be reached, the request goes through.
// Limits per connection use the visitor's real address (cf-connecting-ip), not the x-forwarded-for header,
// whose first value the visitor can write themselves.
// Secrets: PAYSTACK_SECRET_KEY and TURNSTILE_SECRET_KEY (set in Supabase > Edge Functions > Secrets).
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const PAYSTACK = "https://api.paystack.co";
// Trimmed, and any quotes around it removed, in case it was pasted with a space or in quotes.
const secret = () => (Deno.env.get("PAYSTACK_SECRET_KEY") ?? "").trim().replace(/^["']|["']$/g, "").trim();
const keyShape = () => { // for the logs only: never the key itself
  const k = secret();
  const names = Object.keys(Deno.env.toObject()).filter((n) => /paystack/i.test(n));
  return `paystack key: ${k ? (k.startsWith("sk_test_") ? "test secret" : k.startsWith("sk_live_") ? "live secret" : k.startsWith("pk_") ? "PUBLIC key (wrong one)" : "unexpected format") + `, ${k.length} chars` : "missing"}; env names: ${names.join(", ") || "none"}`;
};
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (message: string, status = 400) => json({ error: message }, status);

/* Visitor check (Cloudflare Turnstile). Returns "" when the visitor may go on, or a message for them. */
const turnstileSecret = () => (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim().replace(/^["']|["']$/g, "").trim();
async function verifyHuman(token: unknown, ip: string): Promise<string> {
  const key = turnstileSecret();
  if (!key) return ""; // not switched on yet
  const t = typeof token === "string" ? token.trim() : "";
  if (!t || t.length > 2048) return "Please wait for the security check under the form to finish, then try again.";
  const form = new FormData();
  form.append("secret", key);
  form.append("response", t);
  if (ip) form.append("remoteip", ip);
  let out: any;
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form, signal: AbortSignal.timeout(6000) });
    out = await res.json();
  } catch (e) {
    console.error("turnstile unreachable, letting the request through", String(e).slice(0, 120));
    return "";
  }
  if (out?.success === true) return "";
  const codes: string[] = Array.isArray(out?.["error-codes"]) ? out["error-codes"] : [];
  if (codes.some((c) => /secret|internal-error/.test(c))) { // our side, not the visitor's
    console.error("turnstile setup problem, letting the request through:", codes.join(","));
    return "";
  }
  console.log("turnstile refused:", codes.join(",") || "no reason");
  return "The security check didn't go through. Please refresh the page and try again, or call the shop.";
}

/* The visitor's own address. Cloudflare sets cf-connecting-ip itself; the first x-forwarded-for value can be
   anything the visitor sends, so it is only the last resort. */
function clientIp(req: Request) {
  const h = (n: string) => (req.headers.get(n) ?? "").trim();
  return (h("cf-connecting-ip") || h("x-real-ip") || h("x-forwarded-for").split(",")[0].trim()).slice(0, 64);
}

/* money in whole pesewas */
function toCents(text: string): bigint | null {
  const m = String(text ?? "").trim().replace(/,/g, "").match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (m[1] === "" && !m[2])) return null;
  const frac = (m[2] || "").padEnd(3, "0");
  let c = BigInt(m[1] || "0") * 100n + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) c += 1n;
  return c;
}
const fixed = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
function taxCents(sub: bigint, rateText: string): bigint {
  const [w, f = ""] = String(rateText).split(".");
  const scale = 10n ** BigInt(f.length);
  const rate = BigInt(w || "0") * scale + BigInt(f || "0");
  const den = 100n * scale;
  return (sub * rate * 2n + den) / (2n * den);
}
const nowUtc = () => new Date().toISOString().slice(0, 23) + "000+00:00";
const ghanaStamp = () => new Date().toISOString().slice(0, 19); // Ghana is on GMT all year

const PAY_LATER = ["Cash", "MoMo", "Card"];
// MoMo networks for prompts, with Paystack's codes. Telecel is the old Vodafone Cash.
const NETWORKS: Record<string, string> = { mtn: "MTN", vod: "Telecel", atl: "AirtelTigo" };
async function paystack(path: string, body?: unknown) {
  try {
    const res = await fetch(`${PAYSTACK}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${secret()}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000),
    });
    const out = await res.json().catch(() => ({}));
    return { http: res.status, out };
  } catch (e) {
    console.error("paystack unreachable", path.split("/")[1], String(e).slice(0, 120));
    return { http: 0, out: {} as any }; // not known whether Paystack got it
  }
}

/* Limits so nobody can flood the Orders tab with fake orders. */
const since = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
async function tooMany(ip: string, phone: string): Promise<string> {
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true })
      .eq("what", "order").eq("who", ip).gt("at", since(30));
    if ((count ?? 0) >= 10) return "Too many orders from this connection. Please wait a little, or call the shop.";
  }
  const { count: all } = await db.from("web_orders").select("reference", { count: "exact", head: true }).gt("created_at", since(60));
  if ((all ?? 0) >= 60) return "The shop is getting a lot of orders right now. Please try again in a few minutes, or call the shop.";
  const { count: mine } = await db.from("web_orders").select("reference", { count: "exact", head: true })
    .eq("customer->>phone", phone).in("status", ["placed", "pending"]).gt("created_at", since(24 * 60));
  if ((mine ?? 0) >= 5) return "You already have several orders waiting. Please call the shop to add to them.";
  return "";
}

async function start(body: any, ip = "") {
  const payOnline = body?.pay === "online";
  const payMomo = body?.pay === "momo";
  const payPrompt = body?.pay === "prompt";
  let prompt: { phone: string; network: string } | null = null;
  if (payPrompt) {
    const digits = String(body?.prompt?.phone ?? "").replace(/\D/g, "");
    const local = digits.length === 12 && digits.startsWith("233") ? "0" + digits.slice(3) : digits.length === 9 ? "0" + digits : digits;
    const network = String(body?.prompt?.network ?? "").toLowerCase();
    if (!/^0[235]\d{8}$/.test(local)) return fail("Please type your 10-digit MoMo number, for example 024 123 4567.");
    if (!NETWORKS[network]) return fail("Please choose your MoMo network.");
    prompt = { phone: local, network };
  }
  let momo: any = null;
  let proofFile: { bytes: Uint8Array; type: string; ext: string; hash: string } | null = null;
  if (payMomo) {
    const txid = String(body?.momo?.txid ?? "").trim().replace(/\s+/g, "").slice(0, 40);
    const sender = String(body?.momo?.sender ?? "").replace(/[^\d+]/g, "").slice(0, 16);
    const shot = proofImage(body?.momo?.proof);
    if (typeof shot === "string") return fail(shot);
    if (!shot && !txid) return fail("Please add a screenshot of your MoMo payment showing the amount and the transaction ID.");
    if (txid && !/^[A-Za-z0-9.\-]{5,40}$/.test(txid)) return fail("Please type the MoMo transaction ID from your confirmation message.");
    momo = { ...(txid ? { txid } : {}), sender, ...(shot ? { proof_hash: shot.hash } : {}) };
    if (shot) { shot.hash = await sha256Hex(shot.bytes); momo.proof_hash = shot.hash; proofFile = shot; }
  }
  // Paying later: the customer says how (Cash, MoMo or Card, the only values the Windows app accepts).
  const payMethod = payOnline || payPrompt ? "" : payMomo ? "MoMo" : PAY_LATER.find((m) => m.toLowerCase() === String(body?.pay_method ?? "").toLowerCase()) ?? "";
  if (!payOnline && !payMomo && !payPrompt && body?.pay_method !== undefined && !payMethod) return fail("Please choose cash, MoMo or card.");
  if ((payOnline || payPrompt) && !secret()) return fail("Online payment is not switched on yet. Please call the shop.", 503);
  const c = body?.customer ?? {};
  const name = String(c.name ?? "").trim().slice(0, 80);
  const phone = String(c.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16);
  const email = String(c.email ?? "").trim().slice(0, 120);
  const noteIn = String(c.note ?? "").trim().slice(0, 300);
  if (!name) return fail("Please type your name.");
  if (phone.replace(/\D/g, "").length < 9) return fail("Please type a phone number we can call.");
  const human = await verifyHuman(body?.human, ip);
  if (human) return fail(human, 403);
  const limit = await tooMany(ip, phone);
  if (limit) return fail(limit, 429);
  if (payMomo && momo.txid) { // each MoMo payment can only pay for one order
    const { count } = await db.from("web_orders").select("reference", { count: "exact", head: true }).eq("customer->momo->>txid", momo.txid);
    if ((count ?? 0) > 0) return fail("That MoMo transaction ID has already been used for an order. Please check the ID in your MoMo message, or call the shop.");
  }
  if (payMomo && momo.proof_hash) {
    const { count } = await db.from("web_orders").select("reference", { count: "exact", head: true }).eq("customer->momo->>proof_hash", momo.proof_hash);
    if ((count ?? 0) > 0) return fail("That screenshot has already been used for an order. Please add the screenshot of this payment, or call the shop.");
  }
  if ((payOnline || email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail("Please type a correct email address.");
  const wanted = Array.isArray(body?.items) ? body.items : [];
  if (!wanted.length || wanted.length > 100) return fail("Your basket is empty.");

  const { data: cat, error } = await db.rpc("shop_catalog");
  if (error) return fail("Could not load prices. Try again.", 500);
  if (payMomo) {
    if (!cat.momo?.number) return fail("Paying by MoMo transfer is not switched on. Please choose another way to pay.");
    momo.to = cat.momo.number;
  }
  const byUid = new Map((cat.products as any[]).map((p) => [p.uid, p]));
  // Owner's extras (same rules as the website's app.js): bulk prices, hampers, gift wrap.
  const ex = cat.extras ?? {};
  const wordsOf = (s: any) => String(s ?? "").toLowerCase().split(",").map((w) => w.trim().replace(/(es|s)$/, "")).filter(Boolean);
  const catHas = (p: any, words: string[]) => !words.length || words.some((w) => String(p.category ?? "").toLowerCase().includes(w));
  const bulkOff = (p: any, n: number) => {
    const b = ex.bulk;
    if (!b?.on || !catHas(p, wordsOf(b.words))) return 0;
    const tiers = (Array.isArray(b.tiers) ? b.tiers : []).map((t: any) => ({ min: Number(t.min), off: Number(t.off) }))
      .filter((t: any) => Number.isInteger(t.min) && t.min > 1 && Number.isInteger(t.off) && t.off > 0 && t.off < 100).sort((a: any, b: any) => a.min - b.min);
    return tiers.reduce((o: number, t: any) => (n >= t.min ? t.off : o), 0);
  };
  const priceOf = (p: any, sizeName: string): { name: string; price: bigint } | string => {
    // A product with sizes is sold per size: line "Product (Size)" at that size's price, same product_uid.
    const sizes = (Array.isArray(p.sizes) ? p.sizes : []).filter((s: any) => s && s.name && toCents(s.price) !== null);
    let name = p.name, priceText = p.price;
    if (sizes.length) {
      const s = sizes.find((x: any) => x.name === sizeName);
      if (!s) return `Please choose a size for ${p.name}. Refresh the page if sizes have changed.`;
      name = `${p.name} (${s.name})`; priceText = s.price;
    } else if (sizeName) return "Sizes have changed. Please refresh the page.";
    const price = toCents(priceText);
    return price === null ? "A price is missing. Please call the shop." : { name, price };
  };
  const pieces = new Map<string, number>(); // bulk prices count every size of a product together
  for (const w of wanted) if (!w?.hamper) pieces.set(String(w?.uid), (pieces.get(String(w?.uid)) ?? 0) + (Number(w?.qty) || 0));
  const items = [];
  let sub = 0n, hamperNo = 0;
  const askNames: string[] = []; // hamper items without a price yet
  for (const w of wanted) {
    const qty = Number(w?.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) return fail("Quantities must be whole numbers.");
    if (w?.hamper) { // build-your-own hamper: the box, each filler and the packing fee, as separate lines
      const h = ex.hamper;
      if (!h?.on) return fail("Custom hampers are not available right now. Please remove the hamper from your cart.");
      // The container: one of the owner's hamper baskets (extras.hamper.baskets, a size may have no price yet),
      // or, when there are none, one of the shop's boxes (products in the box_words categories).
      const baskets = (Array.isArray(h.baskets) ? h.baskets : []).filter((b: any) => b && b.name && Array.isArray(b.sizes));
      const boxUid = String(w.hamper.box?.uid ?? ""), boxSize = String(w.hamper.box?.size ?? "");
      let box: { uid: string; name: string; price: bigint; ask: boolean; word: string };
      if (baskets.length) {
        const b = baskets.find((x: any) => "basket#" + x.name === boxUid);
        const z = b ? b.sizes.find((x: any) => x && x.name === boxSize) : null;
        if (!z) return fail("The hamper baskets have changed. Please build your hamper again.");
        const bpc = toCents(z.price);
        box = { uid: "hamper-item", name: `${b.name} (${z.name})`, price: bpc ?? 0n, ask: bpc === null, word: "basket" };
      } else {
        const bp = byUid.get(boxUid);
        if (!bp || !catHas(bp, wordsOf(h.box_words))) return fail("The hamper box is no longer sold. Please build your hamper again.");
        const pr = priceOf(bp, boxSize);
        if (typeof pr === "string") return fail(pr);
        box = { uid: bp.uid, name: pr.name, price: pr.price, ask: false, word: "box" };
      }
      // An item the owner left without a price is still offered: it goes on the order at 0 with "price by phone",
      // and the shop confirms its price when they call (paid on collection or delivery, like a rider delivery fee).
      const list = (Array.isArray(h.items) ? h.items : []).filter((i: any) => i && i.name);
      const want = Array.isArray(w.hamper.items) ? w.hamper.items.slice(0, 40) : [];
      if (!want.length) return fail("Your hamper is empty. Please add something to it.");
      if (qty > 50) return fail("Please call the shop for more than 50 hampers.");
      const n = ++hamperNo, tag = `Hamper ${n}`;
      const add = (uid: string, name: string, price: bigint, q: number) => {
        const line = price * BigInt(q); sub += line;
        items.push({ product_uid: uid, name, price: fixed(price), quantity: q, line_total: fixed(line) });
      };
      if (box.ask) askNames.push(`${tag}: ${box.name}`);
      add(box.uid, `${tag} ${box.word}: ${box.name}${box.ask ? " (price by phone)" : ""}`, box.price, qty);
      for (const it of want) {
        const f = list.find((x: any) => x.name === String(it?.name));
        const q = Number(it?.qty);
        if (!f) return fail("The hamper items have changed. Please build your hamper again.");
        if (!Number.isInteger(q) || q < 1 || q > 20) return fail("Quantities must be whole numbers.");
        const fp = toCents(f.price);
        if (fp === null) askNames.push(`${tag}: ${f.name}`);
        add("hamper-item", `${tag}: ${f.name}${fp === null ? " (price by phone)" : ""}`, fp ?? 0n, q * qty);
      }
      const fee = toCents(h.fee) ?? 0n;
      if (fee > 0n) add("hamper", `${tag} packing`, fee, qty);
      continue;
    }
    const p = byUid.get(String(w.uid));
    if (!p) return fail("Something in your basket is no longer sold. Please refresh the page.");
    const pr = priceOf(p, String(w.size ?? ""));
    if (typeof pr === "string") return fail(pr);
    const off = bulkOff(p, pieces.get(p.uid) ?? 0);
    const price = off ? (pr.price * BigInt(100 - off) + 50n) / 100n : pr.price;
    const line = price * BigInt(qty);
    sub += line;
    items.push({ product_uid: p.uid, name: pr.name, price: fixed(price), quantity: qty, line_total: fixed(line) });
  }
  // Gift: a free card message (added to the note for the shop) and, if the owner offers it, gift wrap.
  let note = noteIn, giftMsg = "";
  if (body?.gift) {
    giftMsg = String(body.gift.message ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (giftMsg) note = (note ? note + "\n" : "") + `Gift card message: ${giftMsg}`;
    else note = (note ? note + "\n" : "") + "This is a gift.";
    if (body.gift.wrap) {
      const fee = ex.gift?.on ? toCents(ex.gift.wrap_fee) : null;
      if (fee === null) return fail("Gift wrap is not available right now. Please untick it.");
      if (fee > 0n) { sub += fee; items.push({ product_uid: "giftwrap", name: "Gift wrap", price: fixed(fee), quantity: 1, line_total: fixed(fee) }); }
      note += " Please gift wrap it.";
    }
  }
  if (askNames.length) note = (note ? note + "\n" : "") + `Price to confirm by phone, paid on collection or delivery: ${askNames.join(", ")}.`;
  // Delivery: checked against the owner's settings, never trusted from the browser.
  const dset = cat.delivery ?? { mode: "off" };
  let delivery: any = null, deliveryFee = 0n;
  if (body?.delivery) {
    const address = String(body.delivery.address ?? "").trim().slice(0, 300);
    const areaName = String(body.delivery.area ?? "").trim();
    if (!["areas", "flat", "free", "rider"].includes(dset.mode)) return fail("Sorry, we don't deliver right now. Please choose pickup.");
    if (address.length < 5) return fail("Please type the delivery address, with a landmark.");
    let fee: bigint | null = 0n, area = "";
    if (dset.mode === "areas") {
      const a = (dset.areas ?? []).find((x: any) => x.name === areaName);
      if (!a) return fail("Please choose your delivery area. Refresh the page if the areas have changed.");
      area = a.name; fee = toCents(a.fee);
    } else if (dset.mode === "flat") fee = toCents(dset.flat_fee);
    if (fee === null) return fail("A delivery fee is missing. Please call the shop.");
    delivery = { mode: dset.mode, area, address, fee: fixed(fee) };
    if (fee > 0n) {
      deliveryFee = fee; // not taxed
      items.push({ product_uid: "delivery", name: area ? `Delivery (${area})` : "Delivery", price: fixed(fee), quantity: 1, line_total: fixed(fee) });
    }
  }
  const rate = String(cat.tax_rate ?? "0");
  const tax = taxCents(sub, rate);
  sub += deliveryFee;
  const total = sub + tax;
  if (total <= 0n) return fail("The total must be more than zero.");

  const reference = "WEB" + crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
  if (proofFile && momo) { // the screenshot goes in first, so an order never points at a missing file
    const file = `${reference}.${proofFile.ext}`;
    const up = await db.storage.from(PROOFS).upload(file, proofFile.bytes, { contentType: proofFile.type, upsert: false });
    if (up.error) { console.error("proof upload", up.error); return fail("Could not send your screenshot. Please try again.", 500); }
    momo.proof = file;
  }
  const ins = await db.from("web_orders").insert({
    reference, customer: { name, phone, email, note, delivery, ...(payMethod ? { pay_method: payMethod } : {}), ...(momo ? { momo } : {}), ...(prompt ? { prompt } : {}) }, items,
    subtotal: fixed(sub), tax_rate: rate, tax: fixed(tax), total: fixed(total), amount_pesewas: Number(total),
    status: payOnline || payPrompt ? "pending" : "placed",
  });
  if (ins.error) return fail("Could not save your order. Try again.", 500);
  if (ip) await db.from("auth_failures").insert({ what: "order", who: ip }); // counts orders per connection

  if (payPrompt && prompt) {
    // Paystack needs an email; customers paying by prompt don't have to give one, so one is made from the
    // MoMo number on the shop's own website address (Paystack's receipt then goes nowhere: MoMo sends its own SMS).
    const { http, out } = await paystack("/charge", {
      email: email || `momo${prompt.phone}@lamatboxesanddecor.com`, amount: Number(total), currency: "GHS", reference,
      mobile_money: { phone: prompt.phone, provider: prompt.network },
      metadata: { shop_order: reference, customer_name: name, customer_phone: phone, paid_by: "momo prompt" },
    });
    console.log(`prompt ${reference} ${prompt.network}: http ${http}, ${out?.data?.status ?? out?.message ?? "no answer"}`);
    return json({ reference, total: fixed(total), network: NETWORKS[prompt.network], ...(await promptAnswer(reference, http, out)) });
  }

  if (!payOnline) {
    const rec = await db.from("records").insert({
      kind: "web_order", uid: reference.toLowerCase(), updated_at: nowUtc(), device: "website",
      data: {
        reference, created_at: ghanaStamp(), status: "new", paid: false, delivery, pay_method: payMethod, ...(momo ? { momo } : {}),
        customer: { name, phone, note }, items, subtotal: fixed(sub), tax_rate: rate, tax: fixed(tax), total: fixed(total),
      },
    });
    if (rec.error) return fail("Could not send your order to the shop. Try again.", 500);
    inBackground(notifyStaff(orderAlert({
      reference, name, phone, items, total: fixed(total), delivery, note,
      pay: momo ? `Payment: MoMo sent${momo.txid ? ", ID " + momo.txid : ""}${momo.sender ? " from " + momo.sender : ""}${momo.proof ? ", screenshot in the app" : ""}. Check it arrived, then confirm in the app.`
        : `Payment: on ${delivery ? "delivery" : "collection"}${payMethod ? ", by " + payMethod : ""}`,
    })));
    return json({ reference, status: "placed", total: fixed(total) });
  }

  let returnUrl = "";
  try { const u = new URL(String(body?.return_url)); if (u.protocol === "https:") returnUrl = u.origin + u.pathname; } catch { /* none */ }
  const res = await fetch(`${PAYSTACK}/transaction/initialize`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email, amount: Number(total), currency: "GHS", reference,
      channels: body?.card_only === true ? ["card"] : ["mobile_money", "card"],
      ...(returnUrl ? { callback_url: `${returnUrl}?order=${reference}` } : {}),
      metadata: { shop_order: reference, customer_name: name, customer_phone: phone },
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out?.data?.authorization_url) {
    await db.from("web_orders").update({ status: "failed", paystack: out }).eq("reference", reference);
    return fail("The payment page could not open. Try again in a minute.", 502);
  }
  return json({ reference, pay_url: out.data.authorization_url, total: fixed(total) });
}

/* Mark paid once, and add the sale so the shop apps see it. Safe to call many times. */
async function settle(reference: string, tx: any) {
  const { data: order } = await db.from("web_orders").select("*").eq("reference", reference).maybeSingle();
  if (!order) return null;
  // A prompt order marked failed can still be paid: Paystack's word that the money came wins.
  const open = order.status === "pending" || (order.status === "failed" && !!order.customer?.prompt);
  if (!open) return order;
  if (tx?.status !== "success" || tx?.reference !== reference) return order;
  if (Number(tx.amount) !== Number(order.amount_pesewas) || String(tx.currency).toUpperCase() !== "GHS") {
    await db.from("web_orders").update({ status: "failed", paystack: tx }).eq("reference", reference);
    return { ...order, status: "failed" };
  }
  const upd = await db.from("web_orders").update({ status: "paid", paid_at: new Date().toISOString(), paystack: tx })
    .eq("reference", reference).eq("status", order.status).select().maybeSingle();
  if (!upd.data) return (await db.from("web_orders").select("*").eq("reference", reference).maybeSingle()).data;
  const c = order.customer;
  const payment = tx.channel === "card" ? "Card" : "MoMo";
  const saleUid = reference.toLowerCase();
  // Paystack test mode: no real money moved. Keep it out of the takings and off the staff's to-do list.
  const test = tx.domain === "test";
  const TEST_NOTE = "TEST payment (Paystack test mode): no real money was received. Do not hand this over.";
  const how = c.prompt ? `MoMo prompt to ${c.prompt.phone}` : `Paystack ${tx.channel || ""}`;
  await db.from("records").upsert({
    kind: "sale", uid: saleUid, updated_at: nowUtc(), device: "website",
    data: {
      created_at: ghanaStamp(), staff_uid: "website", staff_name: "Website",
      subtotal: order.subtotal, tax_rate: order.tax_rate, tax: order.tax, total: order.total,
      payment, cash_given: null, change_given: null,
      reference: `${test ? "TEST " : ""}Web order ${reference}, paid online (${how}) by ${c.name}, ${c.phone}${c.delivery ? `. Deliver to ${c.delivery.area ? c.delivery.area + ": " : ""}${c.delivery.address}` : ""}`.slice(0, 400),
      voided: test ? 1 : 0, void_reason: test ? TEST_NOTE : "", items: order.items,
    },
  }, { onConflict: "kind,uid", ignoreDuplicates: true });
  await db.from("records").upsert({
    kind: "web_order", uid: saleUid, updated_at: nowUtc(), device: "website",
    data: {
      reference, created_at: ghanaStamp(), status: test ? "cancelled" : "new", paid: true, payment, sale_uid: saleUid, delivery: c.delivery ?? null,
      ...(test ? { test: true, handled_by: "Website (test payment)", handled_at: ghanaStamp() } : {}),
      ...(c.prompt ? { paid_from: `${c.prompt.phone} (${NETWORKS[c.prompt.network] ?? c.prompt.network})` } : {}),
      customer: { name: c.name, phone: c.phone, note: test ? [TEST_NOTE, c.note].filter(Boolean).join("\n") : c.note }, items: order.items,
      subtotal: order.subtotal, tax_rate: order.tax_rate, tax: order.tax, total: order.total,
    },
  }, { onConflict: "kind,uid", ignoreDuplicates: true });
  inBackground(notifyStaff(orderAlert({
    reference, name: c.name, phone: c.phone, items: order.items, total: order.total, delivery: c.delivery ?? null, note: c.note,
    pay: test ? `Payment: ${TEST_NOTE}` : `Payment: PAID online by ${payment}${c.prompt ? ` (prompt to ${c.prompt.phone})` : ""}`,
  })));
  return upd.data;
}

async function verify(reference: string) {
  const { out } = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
  return out?.data;
}

/* MoMo prompt: what Paystack said about the charge, in the words the website needs. */
async function promptAnswer(reference: string, http: number, out: any): Promise<{ status: string; text: string }> {
  const d = out?.data ?? {};
  const st = String(d.status ?? "");
  const said = cleanText(d.display_text || d.message || out?.message, 200);
  if (st === "success") {
    const o = await settle(reference, await verify(reference));
    return o?.status === "paid" ? { status: "paid", text: "" } : { status: "waiting", text: said };
  }
  if (st === "send_otp") return { status: "otp", text: said || "Type the code you were given on your phone." };
  if (["pay_offline", "pending", "ongoing", "processing"].includes(st)) return { status: "waiting", text: said };
  // No clear answer (Paystack busy or out of reach): don't call it failed, the next check asks Paystack again.
  if (!http || http >= 500) return { status: "waiting", text: "" };
  // Paystack said no (a wrong number, a declined payment, or a step this shop can't take on its website).
  await db.from("web_orders").update({ status: "failed", paystack: out }).eq("reference", reference).eq("status", "pending");
  const why = cleanText(d.gateway_response || d.message || out?.message, 160);
  return { status: "failed", text: why && !/^(failed|declined)$/i.test(why) ? why : "The MoMo payment didn't go through. No money was taken." };
}

const PROMPT_WAIT_MS = 4 * 60 * 1000; // Paystack gives the customer 3 minutes to approve
async function promptCheck(body: any, ip: string) {
  const reference = String(body?.reference ?? "");
  if (!/^WEB[0-9A-F]{12}$/.test(reference)) return fail("Unknown order.", 404);
  const { data: order } = await db.from("web_orders").select("*").eq("reference", reference).maybeSingle();
  if (!order || !order.customer?.prompt) return fail("Unknown order.", 404);
  if (order.status === "paid") return json({ reference, status: "paid", text: "" });
  if (body?.otp !== undefined) {
    if (order.status !== "pending") return json({ reference, status: "failed", text: "This payment has ended. Please try again." });
    const otp = String(body.otp).replace(/\s+/g, "");
    if (!/^[A-Za-z0-9]{3,12}$/.test(otp)) return fail("Please type the code from your phone.");
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "prompt-otp").eq("who", reference);
    if ((count ?? 0) >= 5) return fail("Too many tries for this payment. Please start again, or choose another way to pay.", 429);
    await db.from("auth_failures").insert({ what: "prompt-otp", who: reference });
    const { http, out } = await paystack("/charge/submit_otp", { otp, reference });
    console.log(`prompt ${reference} code: http ${http}, ${out?.data?.status ?? out?.message ?? "no answer"}`);
    return json({ reference, ...(await promptAnswer(reference, http, out)) });
  }
  const tx = await verify(reference);
  if (tx?.status === "success") {
    const o = await settle(reference, tx);
    if (o?.status === "paid") return json({ reference, status: "paid", text: "" });
    if (o?.status === "failed") return json({ reference, status: "failed", text: "The amount paid didn't match the order. Please call the shop." });
  }
  if (order.status === "failed") return json({ reference, status: "failed", text: cleanText(order.paystack?.data?.gateway_response || order.paystack?.gateway_response, 160) || "The MoMo payment didn't go through. No money was taken." });
  const age = Date.now() - (Date.parse(order.created_at) || Date.now());
  if (tx?.status === "failed" || tx?.status === "reversed" || (age > PROMPT_WAIT_MS && (!tx || tx.status === "abandoned"))) {
    await db.from("web_orders").update({ status: "failed", paystack: tx ?? order.paystack }).eq("reference", reference).eq("status", "pending");
    const why = cleanText(tx?.gateway_response, 160);
    return json({ reference, status: "failed", text: why && !/^(failed|declined|abandoned)$/i.test(why) ? why : "The MoMo payment didn't go through. No money was taken." });
  }
  return json({ reference, status: "waiting", text: "" });
}

async function status(body: any) {
  const reference = String(body?.reference ?? "");
  if (!/^WEB[0-9A-F]{12}$/.test(reference)) return fail("Unknown order.", 404);
  let { data: order } = await db.from("web_orders").select("*").eq("reference", reference).maybeSingle();
  if (!order) return fail("Unknown order.", 404);
  if (order.status === "pending" && secret()) order = await settle(reference, await verify(reference)) ?? order;
  return json({
    reference, status: order.status, total: order.total, items: order.items,
    name: order.customer?.name ?? "", created_at: order.created_at,
  });
}

/* ------------------------------------------------------------ order tracking ("My orders") */
const lastDigits = (p: string) => String(p ?? "").replace(/\D/g, "").slice(-9);
async function trackOne(order: any) {
  const { data: rec } = await db.from("records").select("data").eq("kind", "web_order").eq("uid", order.reference.toLowerCase()).maybeSingle();
  const r = rec?.data ?? {}, c = order.customer ?? {};
  const delivery = !!c.delivery;
  const stage = order.status === "failed" ? "failed" : order.status === "pending" ? "awaiting_payment"
    : r.status === "cancelled" ? "cancelled" : r.status === "collected" ? (delivery ? "delivered" : "collected")
    : rec ? "preparing" : "received";
  return {
    reference: order.reference, created_at: order.created_at, total: order.total, items: order.items, stage,
    paid: order.status === "paid" || !!r.paid, delivery, pay_method: c.pay_method ?? (c.momo ? "MoMo" : order.status === "paid" ? "Online" : ""),
    done_at: r.handled_at ?? null, name: c.name ?? "",
    reviewed: r.status === "collected" ? await orderReviewed(order.reference) : false,
  };
}
async function track(body: any, ip: string) {
  if (Array.isArray(body?.refs)) {
    const refs = body.refs.map(String).filter((r: string) => /^WEB[0-9A-F]{12}$/.test(r)).slice(0, 30);
    if (!refs.length) return json({ orders: [] });
    const { data } = await db.from("web_orders").select("*").in("reference", refs);
    const orders = await Promise.all((data ?? []).map(trackOne));
    orders.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return json({ orders });
  }
  const reference = String(body?.reference ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const phone = lastDigits(body?.phone);
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "track").eq("who", ip).gt("at", since(30));
    if ((count ?? 0) >= 8) return fail("Too many tries. Please wait 30 minutes, or ask us on WhatsApp.", 429);
  }
  const { data: order } = /^WEB[0-9A-F]{12}$/.test(reference) && phone.length === 9
    ? await db.from("web_orders").select("*").eq("reference", reference).maybeSingle() : { data: null };
  if (!order || lastDigits(order.customer?.phone) !== phone) {
    if (ip) await db.from("auth_failures").insert({ what: "track", who: ip });
    return fail("We couldn't find that order. Check the order number (it starts with WEB) and the phone number you ordered with.", 404);
  }
  return json({ orders: [await trackOne(order)] });
}

/* ------------------------------------------------------------ WhatsApp orders and quotes started on the website
   "Order on WhatsApp" (the cart) and "Get a quote" open the customer's WhatsApp with the message written; the
   website also calls this so the staff get a WhatsApp alert straight away, even if the customer never presses
   send. Item names and prices are looked up here, never taken from the browser. Limited per connection and
   per hour so nobody can flood the staff's WhatsApp. */
async function waIntent(body: any, ip: string) {
  const kind = body?.kind === "quote" ? "quote" : "cart";
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "wa-intent").eq("who", ip).gt("at", since(60));
    if ((count ?? 0) >= 6) return json({ ok: false });
  }
  const { count: all } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "wa-intent").gt("at", since(60));
  if ((all ?? 0) >= 40) return json({ ok: false });
  const c = body?.customer ?? {};
  const name = cleanText(c.name, 60), phone = String(c.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16);
  const who = name || phone ? `${name || "Name not given"}${phone ? " · " + phone : ""}` : "Customer not known yet (they hadn't checked out before)";
  const L: string[] = [];
  if (kind === "quote") {
    const q = body?.quote ?? {};
    const item = cleanText(q.item, 40), qty = cleanText(q.qty, 12);
    if (!item || !qty) return fail("Missing details.");
    L.push("*Quote request started on the website*", who, "", `Item: ${item}`, `Quantity: ${qty}`);
    for (const [k, v] of [["Size/colour", q.size], ["Needed by", q.needed], ["Notes", q.notes]]) { const t = cleanText(v, 200); if (t) L.push(`${k}: ${t}`); }
  } else {
    const wanted = (Array.isArray(body?.items) ? body.items : []).slice(0, 40);
    if (!wanted.length) return fail("Your basket is empty.");
    const { data: cat, error } = await db.rpc("shop_catalog");
    if (error) return fail("Try again.", 500);
    const byUid = new Map((cat.products as any[]).map((p) => [p.uid, p]));
    let total = 0n, lines = 0;
    L.push("*WhatsApp order started on the website*", who, "");
    for (const w of wanted) {
      const qty = Number(w?.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) continue;
      if (w?.hamper) {
        const bu = String(w.hamper.box?.uid ?? "");
        const bk = bu.startsWith("basket#") ? (Array.isArray(cat.extras?.hamper?.baskets) ? cat.extras.hamper.baskets : []).find((x: any) => x && "basket#" + x.name === bu) : null;
        const bz = bk && Array.isArray(bk.sizes) ? bk.sizes.find((x: any) => x && x.name === String(w.hamper.box?.size ?? "")) : null;
        const box = bk ? { name: `${bk.name}${bz ? ` (${bz.name})` : ""}` } : byUid.get(bu);
        const n = Array.isArray(w.hamper.items) ? w.hamper.items.length : 0;
        L.push(`${qty} × Custom hamper${box ? ` (${box.name})` : ""}, ${n} item${n === 1 ? "" : "s"} inside`); lines++;
        continue;
      }
      const p = byUid.get(String(w?.uid));
      if (!p) continue;
      const sizes = (Array.isArray(p.sizes) ? p.sizes : []).filter((x: any) => x && x.name && toCents(x.price) !== null);
      const s = sizes.find((x: any) => x.name === String(w.size ?? ""));
      if (sizes.length && !s) continue;
      const price = toCents(s ? s.price : p.price);
      if (price === null) continue;
      total += price * BigInt(qty); lines++;
      L.push(`${qty} × ${p.name}${s ? ` (${s.name})` : ""}  GHS ${fixed(price * BigInt(qty))}`);
    }
    if (!lines) return fail("Your basket is empty.");
    if (total > 0n) L.push(`*About GHS ${fixed(total)}* at list prices${wanted.some((w: any) => w?.hamper) ? ", plus the hamper" : ""}`);
  }
  L.push("", "They were sent to WhatsApp to message you. If their message doesn't arrive, give them a call.");
  if (ip) await db.from("auth_failures").insert({ what: "wa-intent", who: ip });
  else await db.from("auth_failures").insert({ what: "wa-intent", who: "unknown" });
  inBackground(notifyStaff(L.join("\n")));
  return json({ ok: true });
}

/* ------------------------------------------------------------ reviews from customers who received their order */
// The 5 questions customers answer (the website shows the same keys; the staff app shows the short labels).
const REVIEW_QS: [string, string][] = [
  ["quality", "Quality"], ["packaging", "Packaging and presentation"], ["on_time", "Ready or delivered on time"],
  ["value", "Value for money"], ["recommend", "Would recommend us"],
];
const orderReviewed = async (reference: string) => {
  const { count } = await db.from("records").select("uid", { count: "exact", head: true }).eq("kind", "review").eq("data->>order_ref", reference);
  return (count ?? 0) > 0;
};
async function review(body: any, ip: string) {
  const reference = String(body?.reference ?? "").trim().toUpperCase().replace(/\s+/g, "");
  const phone = lastDigits(body?.phone);
  const productUid = String(body?.product_uid ?? "").slice(0, 64);
  const isOrder = body?.answers && typeof body.answers === "object";
  const answers: Record<string, number> = {};
  if (isOrder) {
    for (const [k] of REVIEW_QS) {
      const v = Number(body.answers[k]);
      if (!Number.isInteger(v) || v < 1 || v > 5) return fail("Please answer all 5 questions with 1 to 5 stars.");
      answers[k] = v;
    }
  }
  const rating = isOrder ? Math.round(Object.values(answers).reduce((a, b) => a + b, 0) / REVIEW_QS.length) : Number(body?.rating);
  const text = cleanText(body?.text, 500);
  const words = cleanText(body?.name, 60).split(/\s+/).filter(Boolean);
  const name = words.length ? `${words[0]}${words.length > 1 ? " " + words[words.length - 1][0].toUpperCase() + "." : ""}`.slice(0, 40) : "Customer";
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return fail("Please choose from 1 to 5 stars.");
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "review").eq("who", ip).gt("at", since(60));
    if ((count ?? 0) >= 12) return fail("Too many reviews from this connection. Please try again later.", 429);
    await db.from("auth_failures").insert({ what: "review", who: ip });
  }
  const { data: order } = /^WEB[0-9A-F]{12}$/.test(reference) && phone.length === 9
    ? await db.from("web_orders").select("*").eq("reference", reference).maybeSingle() : { data: null };
  if (!order || lastDigits(order.customer?.phone) !== phone) return fail("We couldn't match this order to your phone number.", 404);
  const { data: rec } = await db.from("records").select("data").eq("kind", "web_order").eq("uid", reference.toLowerCase()).maybeSingle();
  if (rec?.data?.status !== "collected") return fail("You can review this once you've received your order.");
  let data: Record<string, unknown>, uid: string, what: string;
  if (isOrder) {
    // Every real product in the order (not hamper fillers, packing or delivery lines) gets these stars on its page.
    const lines = (order.items ?? []).filter((i: any) => i?.product_uid && !/^Hamper \d/.test(String(i.name ?? "")));
    const uids = [...new Set(lines.map((i: any) => String(i.product_uid)))].slice(0, 30);
    const { data: prods } = uids.length ? await db.from("records").select("uid").eq("kind", "product").in("uid", uids) : { data: [] };
    const known = new Set((prods ?? []).map((p: any) => p.uid));
    const keep = lines.filter((i: any) => known.has(String(i.product_uid)));
    const productUids = [...new Set(keep.map((i: any) => String(i.product_uid)))];
    const names = [...new Set(keep.map((i: any) => String(i.name ?? "").replace(/\s*\([^)]*\)\s*$/, "")))];
    if (await orderReviewed(reference)) return fail("You've already reviewed this order. Thank you!", 409);
    uid = "rv" + (await sha(`${reference}:order`)).slice(0, 14);
    what = names.length ? names.join(", ").slice(0, 200) : `Order ${reference}`;
    data = { product_uid: productUids[0] ?? "", product_uids: productUids, product_name: what, order_ref: reference, name, rating, answers, text };
  } else {
    const item = (order.items ?? []).find((i: any) => i.product_uid === productUid);
    if (!item) return fail("That item isn't in this order.", 404);
    const { data: whole } = await db.from("records").select("uid").eq("kind", "review").eq("uid", "rv" + (await sha(`${reference}:order`)).slice(0, 14)).maybeSingle();
    if (whole) return fail("You've already reviewed this order. Thank you!", 409);
    uid = "rv" + (await sha(`${reference}:${productUid}`)).slice(0, 14);
    what = String(item.name ?? "").replace(/\s*\([^)]*\)\s*$/, "");
    data = { product_uid: productUid, product_name: what, order_ref: reference, name, rating, text };
  }
  const { data: had } = await db.from("records").select("uid").eq("kind", "review").eq("uid", uid).maybeSingle();
  if (had) return fail(isOrder ? "You've already reviewed this order. Thank you!" : "You've already reviewed this item. Thank you!", 409);
  const ins = await db.from("records").insert({ kind: "review", uid, updated_at: nowUtc(), device: "website", data: {
    ...data, created_at: ghanaStamp(), status: "pending", reply: "", handled_by: "", handled_at: "",
  } });
  if (ins.error) return fail("Could not save your review. Try again.", 500);
  const st = (n: number) => `${"★".repeat(n)}${"☆".repeat(5 - n)}`;
  inBackground(notifyStaff([`*New review* ${st(rating)}`, `${what.slice(0, 120)} · ${name}`,
    ...(isOrder ? ["", ...REVIEW_QS.map(([k, l]) => `${l}: ${st(answers[k])}`)] : []),
    ...(text ? ["", text.slice(0, 300)] : []), "",
    "Open the staff app, Today, Customer reviews, to approve it."].join("\n")));
  return json({ ok: true });
}

async function hmacHex(key: string, text: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/* Compares in the same time whatever the input, so the signature can't be guessed a character at a time. */
function sameText(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i] ?? 0);
  return diff === 0;
}

async function webhook(req: Request) {
  const raw = await req.text();
  if (!secret() || !sameText(await hmacHex(secret(), raw), (req.headers.get("x-paystack-signature") ?? "").toLowerCase())) {
    return new Response("bad signature", { status: 401 });
  }
  const ev = JSON.parse(raw);
  if (ev?.event === "charge.success" && ev?.data?.reference) {
    // Ask Paystack directly rather than trusting the message body alone.
    await settle(ev.data.reference, await verify(ev.data.reference));
  }
  return new Response("ok");
}

/* A decor or picnic booking from the website: saved as a "booking" record the shop apps sync, plus a staff alert. */
async function book(body: any, ip = "") {
  const c = body?.customer ?? {};
  const name = String(c.name ?? "").trim().slice(0, 80);
  const phone = String(c.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16);
  const note = String(c.note ?? "").trim().slice(0, 400);
  if (!name) return fail("Please type your name.");
  if (phone.replace(/\D/g, "").length < 9) return fail("Please type a phone number we can reach you on.");
  const date = String(body?.date ?? "");
  const time = String(body?.time ?? "");
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const lastDay = new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < tomorrow || date > lastDay) return fail("Please choose a date from tomorrow onwards.");
  if (!/^\d{2}:\d{2}$/.test(time)) return fail("Please choose a time.");
  const location = String(body?.location ?? "").trim().slice(0, 160);
  const landmark = String(body?.landmark ?? "").trim().slice(0, 80);
  const map = /^https:\/\/maps\.google\.com\/\?q=-?\d{1,2}\.\d+,-?\d{1,3}\.\d+$/.test(String(body?.map ?? "")) ? String(body.map) : "";
  const guests = Math.max(0, Math.min(999, Math.floor(Number(body?.guests) || 0)));
  if (location.length < 3) return fail("Please tell us where the setup will be.");
  if (landmark.length < 3) return fail("Please add a landmark near the location.");
  const human = await verifyHuman(body?.human, ip);
  if (human) return fail(human, 403);
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "booking").eq("who", ip).gt("at", since(60));
    if ((count ?? 0) >= 6) return fail("Too many bookings from this connection. Please wait a little, or call the shop.", 429);
  }
  const { count: mine } = await db.from("records").select("uid", { count: "exact", head: true })
    .eq("kind", "booking").eq("data->customer->>phone", phone).eq("data->>status", "new");
  if ((mine ?? 0) >= 3) return fail("You already have bookings waiting. Please call or WhatsApp the shop.", 429);

  const { data: cat, error } = await db.rpc("shop_catalog");
  if (error) return fail("Could not load the setups. Try again.", 500);
  const t = ((cat.bookings?.types ?? []) as any[]).find((x) => x.name === String(body?.setup ?? ""));
  if (!t || toCents(t.price) === null) return fail("That setup is no longer offered. Please refresh the page.");

  const reference = "BK" + crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase();
  const data = {
    reference, created_at: ghanaStamp(), source: "website", status: "new",
    setup: t.name, group: t.group || "", price: t.price, from: !!t.from, deposit: t.deposit || "",
    date, time, location, landmark, map, guests, customer: { name, phone, note },
    deposit_paid: false, deposit_method: "", deposit_sale_uid: "", balance_sale_uid: "", handled_by: "", handled_at: "",
  };
  const rec = await db.from("records").insert({ kind: "booking", uid: reference.toLowerCase(), updated_at: nowUtc(), device: "website", data });
  if (rec.error) return fail("Could not save your booking. Try again.", 500);
  if (ip) await db.from("auth_failures").insert({ what: "booking", who: ip });
  const day = new Date(date + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  inBackground(notifyStaff([`*New booking ${reference}*`, `${name} · ${phone}`, "",
    `${t.name} (${t.from ? "from " : ""}GHS ${t.price})`, `${day} at ${time}`, `${location}${landmark ? " · near " + landmark : ""}`,
    ...(map ? [map] : []), ...(guests ? [`Guests: ${guests}`] : []), ...(t.deposit ? [`Deposit: GHS ${t.deposit}`] : []), ...(note ? [`Details: ${note}`] : []),
    "", "Open the staff app, Orders tab, to confirm."].join("\n")));
  return json({ reference, date, time, setup: t.name, deposit: t.deposit || "" });
}

/* Live chat: when the website assistant can't help, the customer talks to staff from the website.
   A "chat" record (one per conversation) and "chat_msg" records (one per message) sync to the staff app,
   where staff reply in the Chats tab. The website only sees its own chat, with the token it was given. */
async function sha(text: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const cleanText = (t: unknown, max = 600) => String(t ?? "").replace(/[\u0000-\u0008\u000B-\u001F]/g, "").trim().slice(0, max);
async function chatMsg(chat: string, from: string, text: string) {
  const uid = "cm" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const at = nowUtc();
  const r = await db.from("records").insert({ kind: "chat_msg", uid, updated_at: at, device: "website", data: { chat, from, staff_name: "", text, at } });
  return r.error ? null : uid;
}
async function ownChat(body: any) {
  const id = String(body?.id ?? "").toLowerCase();
  const token = String(body?.token ?? "");
  if (!/^ch[0-9a-f]{12}$/.test(id) || token.length < 20) return null;
  const { data: rec } = await db.from("records").select("data, updated_at").eq("kind", "chat").eq("uid", id).maybeSingle();
  if (!rec || rec.data?.token_hash !== await sha(token)) return null;
  return { id, data: rec.data };
}
async function chatStart(body: any, ip = "") {
  const name = cleanText(body?.name, 80);
  const phone = String(body?.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16);
  const text = cleanText(body?.message);
  if (!name) return fail("Please type your name.");
  if (phone.replace(/\D/g, "").length < 9) return fail("Please type a phone number we can reach you on.");
  if (!text) return fail("Please type your message.");
  const human = await verifyHuman(body?.human, ip);
  if (human) return fail(human, 403);
  if (ip) {
    const { count } = await db.from("auth_failures").select("id", { count: "exact", head: true }).eq("what", "chat").eq("who", ip).gt("at", since(60));
    if ((count ?? 0) >= 5) return fail("Too many chats from this connection. Please message us on WhatsApp instead.", 429);
  }
  const { count: open } = await db.from("records").select("uid", { count: "exact", head: true }).eq("kind", "chat").eq("data->>status", "open").gt("updated_at", since(60));
  if ((open ?? 0) >= 40) return fail("Our team is very busy right now. Please message us on WhatsApp.", 429);
  const transcript = (Array.isArray(body?.transcript) ? body.transcript : []).slice(-12)
    .map((m: any) => ({ from: m?.from === "customer" ? "customer" : "assistant", text: cleanText(m?.text, 300) })).filter((m: any) => m.text);
  const id = "ch" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const at = nowUtc();
  const rec = await db.from("records").insert({ kind: "chat", uid: id, updated_at: at, device: "website",
    data: { created_at: ghanaStamp(), name, phone, status: "open", page: cleanText(body?.page, 120), transcript, token_hash: await sha(token),
            last_at: at, last_from: "customer", handled_by: "" } });
  if (rec.error) return fail("Could not start the chat. Please try WhatsApp.", 500);
  await chatMsg(id, "customer", text);
  if (ip) await db.from("auth_failures").insert({ what: "chat", who: ip });
  inBackground(notifyStaff([`*Website chat from ${name}*`, phone, "", text.slice(0, 300), "", "Open the staff app, Chats, to reply."].join("\n")));
  return json({ id, token });
}
// A chat closes by itself after 5 minutes with no message from either side.
const CHAT_IDLE_MS = 5 * 60 * 1000;
const atMs = (t: unknown) => Date.parse(String(t ?? "").slice(0, 19) + "Z") || 0;
async function chatSend(body: any) {
  const c = await ownChat(body);
  if (!c || (c.data.status === "closed" && c.data.closed_by === "timeout")) return fail("This chat has ended. Please start a new one.", 404);
  const text = cleanText(body?.text);
  if (!text) return fail("Please type your message.");
  const { count } = await db.from("records").select("uid", { count: "exact", head: true }).eq("kind", "chat_msg").eq("data->>chat", c.id).gt("updated_at", since(10));
  if ((count ?? 0) >= 30) return fail("You're sending messages very fast. Please wait a moment.", 429);
  if (!await chatMsg(c.id, "customer", text)) return fail("Could not send. Try again.", 500);
  const at = nowUtc();
  await db.from("records").update({ updated_at: at, device: "website",
    data: { ...c.data, status: "open", last_at: at, last_from: "customer" } }).eq("kind", "chat").eq("uid", c.id);
  if (c.data.status === "closed") inBackground(notifyStaff([`*Website chat from ${c.data.name} reopened*`, text.slice(0, 300)].join("\n")));
  return json({ ok: true });
}
async function chatPoll(body: any) {
  const c = await ownChat(body);
  if (!c) return fail("This chat has ended. Please start a new one.", 404);
  const { data: rows } = await db.from("records").select("uid, data").eq("kind", "chat_msg").eq("data->>chat", c.id).order("updated_at").limit(200);
  const messages = (rows ?? []).map((r: any) => ({ id: r.uid, from: r.data.from === "staff" ? "staff" : "customer", name: r.data.from === "staff" ? cleanText(r.data.staff_name, 40) : "", text: r.data.text, at: r.data.at }));
  let status = c.data.status, closedBy = c.data.closed_by ?? "";
  const last = Math.max(atMs(messages.length ? messages[messages.length - 1].at : c.data.last_at), atMs(c.data.reopened_at));
  if (status !== "closed" && last && Date.now() - last > CHAT_IDLE_MS) {
    status = "closed"; closedBy = "timeout";
    const at = nowUtc();
    await db.from("records").update({ updated_at: at, device: "website", data: { ...c.data, status, closed_by: closedBy, closed_at: at } })
      .eq("kind", "chat").eq("uid", c.id);
  }
  return json({ status, closed_by: closedBy, handled_by: cleanText(c.data.handled_by, 40), messages });
}

/* Address suggestions (OpenStreetMap). NOT used by the website any more: Photon and Nominatim both answer
   403 Forbidden to requests from this server (cloud addresses are blocked), so the website asks them from
   the customer's browser instead. Kept so older cached pages don't break. */
const placeHits = new Map<string, number[]>();
const GH_BOX = "-3.26,4.74,1.2,11.17";
const UA = { "User-Agent": "LamatShop/1.0 (shop website address lookup)", "Accept-Language": "en" };
function photonLabel(p: any) {
  const q = p?.properties ?? {};
  const first = [q.name, [q.housenumber, q.street].filter(Boolean).join(" ")].filter(Boolean);
  return [...new Set([...first, q.district, q.locality, q.city || q.county, q.state].filter(Boolean))].join(", ");
}
async function places(body: any, ip = "") {
  const now = Date.now(), key = ip || "anon";
  const hits = (placeHits.get(key) ?? []).filter((t) => now - t < 600000);
  if (hits.length >= 150) return fail("Too many searches. Please wait a minute.", 429);
  hits.push(now); placeHits.set(key, hits);
  const lat = Number(body?.lat), lon = Number(body?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && body?.reverse) {
    try {
      const r = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=en`, { headers: UA, signal: AbortSignal.timeout(6000) });
      const f = ((await r.json()).features ?? [])[0];
      if (f) return json({ label: photonLabel(f) });
    } catch { /* try the next one */ }
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18`, { headers: UA, signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      return json({ label: String(j?.display_name ?? "").split(", ").slice(0, 5).join(", ") });
    } catch { return json({ label: "" }); }
  }
  const q = cleanText(body?.q, 120);
  if (q.length < 3) return json({ results: [] });
  let results: any[] = [];
  const trace: string[] = [];
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en&lat=5.6&lon=-0.19&bbox=${GH_BOX}`, { headers: UA, signal: AbortSignal.timeout(6000) });
    trace.push(`photon ${r.status}`);
    results = ((await r.json()).features ?? []).map((f: any) => ({ label: photonLabel(f), lat: f.geometry?.coordinates?.[1], lon: f.geometry?.coordinates?.[0] }));
  } catch (e) { trace.push(`photon error ${String(e).slice(0, 80)}`); }
  results = results.filter((x) => x.label && Number.isFinite(x.lat));
  if (!results.length) {
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=gh&limit=6&q=${encodeURIComponent(q)}`, { headers: UA, signal: AbortSignal.timeout(6000) });
      results = ((await r.json()) ?? []).map((x: any) => ({ label: String(x.display_name ?? "").split(", ").filter((p: string) => p !== "Ghana").slice(0, 5).join(", "), lat: Number(x.lat), lon: Number(x.lon) }))
        .filter((x: any) => x.label && Number.isFinite(x.lat));
      trace.push(`nominatim ${r.status}`);
    } catch (e) { trace.push(`nominatim error ${String(e).slice(0, 80)}`); }
  }
  console.log(`places q="${q.slice(0, 40)}" found=${results.length} ${trace.join(", ")}`);
  return json({ results: results.slice(0, 6) });
}

/* WhatsApp alerts to staff (CallMeBot), set up by the owner in the staff app. Never holds up the customer. */
function orderAlert(o: { reference: string; name: string; phone: string; items: any[]; total: string; delivery: any; pay: string; note?: string }) {
  const L = [`*New website order ${o.reference}*`, `${o.name} · ${o.phone}`, ""];
  for (const i of o.items) L.push(`${i.quantity} × ${i.name}  GHS ${i.line_total}`);
  L.push(`*Total GHS ${o.total}*`, "");
  L.push(o.delivery ? `Delivery: ${o.delivery.area ? o.delivery.area + ", " : ""}${o.delivery.address}${o.delivery.mode === "rider" ? " (agree the fee by phone)" : ""}` : "Pickup at the shop");
  L.push(o.pay);
  if (o.note) L.push(`Note: ${o.note}`);
  L.push("", "Open the staff app, Orders tab.");
  return L.join("\n");
}
async function notifyStaff(text: string) {
  const { data: people } = await db.from("notify_whatsapp").select("id, phone, apikey").eq("active", true);
  for (const p of people ?? []) {
    let err = "";
    try {
      const res = await fetch(`https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(p.phone)}&apikey=${encodeURIComponent(p.apikey)}&text=${encodeURIComponent(text)}`,
        { signal: AbortSignal.timeout(15000) });
      const body = (await res.text()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (!res.ok || (/error|invalid|not valid|wrong/i.test(body) && !/queued|sent/i.test(body))) err = body.slice(0, 200) || `HTTP ${res.status}`;
    } catch { err = "Could not reach the WhatsApp bot."; }
    await db.from("notify_whatsapp").update(err ? { last_error: err } : { last_error: "", last_sent_at: new Date().toISOString() }).eq("id", p.id);
  }
}
// MoMo payment screenshots: a data URL from the website (which shrinks the picture first). Returns null when none
// was sent, a message when it can't be used, or the file to keep.
const PROOFS = "momo-proofs";
const PROOF_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
function proofImage(v: unknown): { bytes: Uint8Array; type: string; ext: string; hash: string } | null | string {
  if (v === undefined || v === null || v === "") return null;
  const m = String(v).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return "Please add your screenshot as a picture (JPG or PNG).";
  if (m[2].length > 4_000_000) return "That screenshot is too big. Please try another picture.";
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)); } catch { return "That screenshot could not be read. Please try again."; }
  const sig = (a: number[]) => a.every((b, i) => bytes[i] === b);
  const real = sig([0xff, 0xd8, 0xff]) ? "image/jpeg" : sig([0x89, 0x50, 0x4e, 0x47]) ? "image/png"
    : sig([0x52, 0x49, 0x46, 0x46]) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP" ? "image/webp" : "";
  if (!real || bytes.length < 2000) return "That screenshot could not be read. Please try another picture.";
  return { bytes, type: real, ext: PROOF_TYPES[real], hash: "" };
}
const sha256Hex = async (b: Uint8Array | string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
  (typeof b === "string" ? new TextEncoder().encode(b) : b) as BufferSource)), (x) => x.toString(16).padStart(2, "0")).join("");
// Staff or owner: the device must be one of the shop's and the session a current sign-in on it.
async function staffOk(body: any) {
  if (!body?.device_key || !body?.session) return false;
  const { data: dev } = await db.from("devices").select("id, revoked_at").eq("key_hash", await sha256Hex(String(body.device_key))).maybeSingle();
  if (!dev || dev.revoked_at) return false;
  const { data: s } = await db.from("sessions").select("role, expires_at, device_id").eq("token_hash", await sha256Hex(String(body.session))).maybeSingle();
  return !!s && s.device_id === dev.id && (s.role === "owner" || s.role === "staff") && new Date(s.expires_at) > new Date();
}
async function proofLink(body: any) {
  if (!(await staffOk(body))) return fail("Sign in again with internet on to see the screenshot.", 403);
  const reference = String(body?.reference ?? "").trim().toUpperCase();
  if (!/^WEB[0-9A-F]{12}$/.test(reference)) return fail("Unknown order.", 404);
  const { data: o } = await db.from("web_orders").select("customer").eq("reference", reference).maybeSingle();
  const file = o?.customer?.momo?.proof;
  if (!file) return fail("This order has no screenshot.", 404);
  const { data, error } = await db.storage.from(PROOFS).createSignedUrl(file, 600);
  if (error || !data?.signedUrl) return fail("Could not open the screenshot. Try again.", 500);
  return json({ url: data.signedUrl });
}

/* ------------------------------------------------------------ Website visits, counted without personal details
   The website sends small "seen" events through the shop's own address (/api/v on the Worker, which adds the
   visitor's country and passes the event on here). Each event has a random tab code that the browser keeps only
   while that tab is open, so nobody can be followed from one day to the next. No IP address, cookie or name is
   kept. Only when a visitor sends an order, booking or chat themselves is that tab linked to it ("link"), so the
   staff can see what that customer looked at. Events older than 90 days are deleted. */
const VISIT_EVENTS = new Set(["view", "product", "builder", "cart", "checkout", "order", "book", "chat", "whatsapp"]);
const CONTACT_LINKED = new Set(["order", "book", "chat"]); // only counted with a real order, booking or chat
const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|curl|wget|python|monitor|phantom|selenium/i;
const visitText = (v: unknown, max: number) => String(v ?? "").replace(/[^\w\-./:@ ]/g, "").trim().slice(0, max);
function visitSource(ref: unknown, utm: unknown) {
  const u = visitText(utm, 30).toLowerCase();
  const r = String(ref ?? "").toLowerCase();
  const host = (() => { try { return new URL(r).hostname.replace(/^www\.|^m\.|^l\.|^lm\./, ""); } catch { return ""; } })();
  const named: [RegExp, string][] = [[/whatsapp|wa\.me/, "WhatsApp"], [/instagram/, "Instagram"], [/facebook|fb\.com|fb\.me/, "Facebook"],
    [/tiktok/, "TikTok"], [/google/, "Google"], [/bing|duckduckgo|yahoo/, "Other search"], [/snapchat/, "Snapchat"], [/twitter|t\.co$|x\.com/, "X"]];
  for (const [re, name] of named) if (re.test(u) || re.test(host)) return name;
  if (u) return u.slice(0, 30);
  if (!host || host.endsWith("lamatboxesanddecor.com")) return "Direct";
  return host.slice(0, 40);
}
async function visit(body: any, req: Request) {
  const ua = req.headers.get("x-visit-ua") ?? req.headers.get("user-agent") ?? "";
  const tab = String(body?.tab ?? "");
  const ev = String(body?.ev ?? "");
  if (!/^[0-9a-f]{16}$/.test(tab) || !VISIT_EVENTS.has(ev) || !ua || BOT_UA.test(ua)) return new Response(null, { status: 204, headers: CORS });
  const { count } = await db.from("site_visits").select("id", { count: "exact", head: true }).eq("tab", tab).gt("at", since(60));
  if ((count ?? 0) >= 120) return new Response(null, { status: 204, headers: CORS });
  const { count: all } = await db.from("site_visits").select("id", { count: "exact", head: true }).gt("at", since(60));
  if ((all ?? 0) >= 5000) return new Response(null, { status: 204, headers: CORS });
  // A link only to an order, booking or chat made in the last hour, so a tab can't be tied to someone else's.
  let link = "";
  const ref = String(body?.link ?? "").trim();
  if (ev === "order" && /^WEB[0-9A-F]{12}$/.test(ref)) {
    const { data } = await db.from("web_orders").select("reference").eq("reference", ref).gt("created_at", since(60)).maybeSingle();
    if (data) link = ref;
  } else if ((ev === "book" && /^BK[0-9A-F]{10}$/.test(ref)) || (ev === "chat" && /^ch[0-9a-f]{12}$/.test(ref))) {
    const { data } = await db.from("records").select("uid").eq("kind", ev === "book" ? "booking" : "chat").eq("uid", ref.toLowerCase()).gt("updated_at", since(60)).maybeSingle();
    if (data) link = ref.toUpperCase().startsWith("BK") ? ref.toUpperCase() : ref;
  }
  if (CONTACT_LINKED.has(ev) && !link) return new Response(null, { status: 204, headers: CORS });
  const ctry = (req.headers.get("x-visit-country") ?? "").toUpperCase();
  await db.from("site_visits").insert({
    tab, ev, link,
    path: visitText(body?.path, 120),
    item: visitText(body?.item, 60),
    src: ev === "view" ? visitSource(body?.ref, body?.utm) : "",
    ctry: /^[A-Z]{2}$/.test(ctry) && ctry !== "XX" && ctry !== "T1" ? ctry : "",
    dev: /mobi|android|iphone|ipad/i.test(ua) ? "phone" : "computer",
  });
  if (Math.random() < 0.01) await db.from("site_visits").delete().lt("at", since(90 * 24 * 60));
  return new Response(null, { status: 204, headers: CORS });
}

const STEPS = ["product", "builder", "cart", "checkout", "order"];
const CONTACT = new Set(["order", "book", "chat", "whatsapp"]);
const dayOf = (t: string) => String(t).slice(0, 10); // Ghana is on GMT all year
async function visitRows(fromIso: string) {
  const rows: any[] = [];
  for (let page = 0; page < 30; page++) {
    const { data, error } = await db.from("site_visits").select("at, tab, ev, item, src, ctry, dev, link")
      .gte("at", fromIso).order("id").range(page * 1000, page * 1000 + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return rows;
}
function tabSummary(rows: any[]) {
  const tabs = new Map<string, any>();
  for (const r of rows) {
    let t = tabs.get(r.tab);
    if (!t) tabs.set(r.tab, t = { first: r.at, day: dayOf(r.at), evs: new Set<string>(), items: [] as string[], src: "", ctry: "", dev: "" });
    t.evs.add(r.ev);
    if (r.ev === "product" && r.item && !t.items.includes(r.item)) t.items.push(r.item);
    if (r.src && !t.src) t.src = r.src;
    if (r.ctry && !t.ctry) t.ctry = r.ctry;
    if (r.dev && !t.dev) t.dev = r.dev;
  }
  return tabs;
}
const countBy = (vals: string[], top = 6) => {
  const m = new Map<string, number>();
  for (const v of vals) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([name, n]) => ({ name, n }));
};

/* Who to follow up: people who left their own name and phone (an order, booking or chat) and haven't finished,
   ranked by simple rules. Hot = worth a call today, Warm = this week, Cold = a gentle reminder. */
async function followUps(productName: (uid: string) => string) {
  const month = since(30 * 24 * 60);
  const leads: any[] = [];
  const now = Date.now();
  const ageDays = (t: unknown) => (now - (Date.parse(String(t ?? "").replace(" ", "T").slice(0, 19) + "Z") || now)) / 86400000;
  const niceDay = (t: unknown) => { const d = new Date(String(t ?? "").slice(0, 10) + "T12:00:00Z"); return isNaN(+d) ? String(t ?? "") : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }); };
  const itemsText = (items: any) => (Array.isArray(items) ? items : []).slice(0, 3).map((i: any) => String(i?.name ?? "")).filter(Boolean).join(", ");

  const { data: orders } = await db.from("web_orders").select("reference, status, created_at, customer, items, total").gte("created_at", month).order("created_at");
  const allOrders = orders ?? [];
  const { data: recs } = await db.from("records").select("kind, uid, data").in("kind", ["web_order", "booking", "chat"]).gte("updated_at", month);
  // The shop's own numbers (contact, MoMo, About) and numbers the staff cancelled 2 or more orders for (tests)
  // are never leads.
  const own = new Set<string>();
  const { data: sets } = await db.from("records").select("data").eq("kind", "setting").in("uid", ["contact", "momo", "about"]);
  for (const st of sets ?? []) for (const m of JSON.stringify(st.data ?? "").match(/\+?\d[\d\s-]{7,}\d/g) ?? []) if (lastDigits(m).length === 9) own.add(lastDigits(m));
  const cancelled = new Map<string, number>();
  for (const r of recs ?? []) if (r.kind === "web_order" && r.data?.status === "cancelled") {
    const ph = lastDigits(r.data?.customer?.phone);
    if (ph) cancelled.set(ph, (cancelled.get(ph) ?? 0) + 1);
  }
  for (const [ph, n] of cancelled) if (n >= 2) own.add(ph);
  const orderedAfter = (phone: string, at: string) => allOrders.some((o) => lastDigits(o.customer?.phone) === phone && o.created_at > at && ["placed", "paid"].includes(o.status));
  for (const o of allOrders) {
    if (!["pending", "failed"].includes(o.status) || ageDays(o.created_at) < 1 / 48) continue;
    const phone = lastDigits(o.customer?.phone);
    if (!phone || orderedAfter(phone, o.created_at)) continue;
    const age = ageDays(o.created_at);
    leads.push({ name: o.customer?.name ?? "", phone: o.customer?.phone ?? "", at: o.created_at, link: o.reference,
      level: age <= 2 ? "hot" : age <= 7 ? "warm" : "cold",
      reason: `${o.status === "failed" ? "Online payment failed" : "Started paying online but didn't finish"}: ${itemsText(o.items)} (GH₵ ${o.total})` });
  }

  for (const r of recs ?? []) {
    const d = r.data ?? {};
    if (d.test || d.status === "cancelled") continue;
    if (r.kind === "web_order" && d.status === "new" && !d.paid && ageDays(d.created_at) > 3) {
      leads.push({ name: d.customer?.name ?? "", phone: d.customer?.phone ?? "", at: d.created_at, link: d.reference,
        level: "warm", reason: `Ordered for pickup ${Math.floor(ageDays(d.created_at))} days ago and hasn't collected: ${itemsText(d.items)}` });
    } else if (r.kind === "booking" && d.status === "new" && String(d.date ?? "") >= new Date().toISOString().slice(0, 10)) {
      const until = (Date.parse(d.date + "T00:00:00Z") - now) / 86400000;
      leads.push({ name: d.customer?.name ?? "", phone: d.customer?.phone ?? "", at: d.created_at, link: d.reference,
        level: until <= 7 ? "hot" : "warm", reason: `Asked to book ${d.setup || "a setup"} for ${niceDay(d.date)}, not confirmed yet` });
    } else if (r.kind === "chat" && d.phone) {
      const phone = lastDigits(d.phone);
      const at = String(d.created_at ?? "");
      if (!phone || allOrders.some((o) => lastDigits(o.customer?.phone) === phone && o.created_at > at)) continue;
      const age = ageDays(at);
      leads.push({ name: d.name ?? "", phone: d.phone, at, link: r.uid,
        level: age <= 2 ? "hot" : age <= 7 ? "warm" : "cold",
        reason: `Chatted with the shop on ${niceDay(at)} and hasn't ordered since` });
    }
  }

  // One line per phone: keep the warmest, and add the others' reasons.
  const rank: Record<string, number> = { hot: 0, warm: 1, cold: 2 };
  const byPhone = new Map<string, any>();
  for (const l of leads.filter((x) => !own.has(lastDigits(x.phone))).sort((a, b) => rank[a.level] - rank[b.level] || String(b.at).localeCompare(String(a.at)))) {
    const key = lastDigits(l.phone) || l.link;
    const had = byPhone.get(key);
    if (had) { if (!had.reasons.includes(l.reason)) had.reasons.push(l.reason); had.links.push(l.link); continue; }
    byPhone.set(key, { name: l.name, phone: l.phone, level: l.level, at: l.at, reasons: [l.reason], links: [l.link] });
  }
  const list = [...byPhone.values()].slice(0, 40);

  // What each of them looked at on the website, when their visit was linked to their order, booking or chat.
  const links = list.flatMap((l) => l.links);
  if (links.length) {
    const { data: linked } = await db.from("site_visits").select("tab, link").in("link", links);
    const tabs = [...new Set((linked ?? []).map((v) => v.tab))];
    const { data: trail } = tabs.length ? await db.from("site_visits").select("at, tab, ev, item, src, ctry, dev").in("tab", tabs).order("id") : { data: [] };
    const sums = tabSummary(trail ?? []);
    for (const l of list) {
      const mine = (linked ?? []).filter((v) => l.links.includes(v.link)).map((v) => sums.get(v.tab)).filter(Boolean);
      if (!mine.length) continue;
      const items = [...new Set(mine.flatMap((t: any) => t.items))].map(productName).filter(Boolean).slice(0, 5);
      const t = mine[0];
      l.visit = { looked_at: items, from: t.src, device: t.dev, country: t.ctry, used_builder: mine.some((m: any) => m.evs.has("builder")) };
    }
  }
  return list.map(({ links: _l, ...rest }) => rest);
}

async function visitStats(body: any) {
  if (!(await staffOk(body))) return fail("Sign in again with internet on to see the website numbers.", 403);
  const today = new Date().toISOString().slice(0, 10);
  const rows = await visitRows(new Date(Date.parse(today + "T00:00:00Z") - 13 * 86400000).toISOString());
  const tabs = [...tabSummary(rows).values()];
  const { data: prods } = await db.from("records").select("uid, data").eq("kind", "product");
  const names = new Map<string, string>((prods ?? []).map((p: any) => [String(p.uid), String(p.data?.name ?? "")]));
  const productName = (uid: string): string => names.get(uid) ?? "";
  const weekStart = new Date(Date.parse(today + "T00:00:00Z") - 6 * 86400000).toISOString().slice(0, 10);
  const period = (from: string) => {
    const t = tabs.filter((x) => x.day >= from);
    return {
      visits: t.length,
      steps: Object.fromEntries(STEPS.map((s) => [s, t.filter((x) => x.evs.has(s)).length])),
      contacted: t.filter((x) => [...x.evs].some((e) => CONTACT.has(e))).length,
      left_with_cart: t.filter((x) => (x.evs.has("cart") || x.evs.has("checkout")) && ![...x.evs].some((e) => CONTACT.has(e))).length,
    };
  };
  const week = tabs.filter((x) => x.day >= weekStart);
  const days: { day: string; visits: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const day = new Date(Date.parse(today + "T00:00:00Z") - i * 86400000).toISOString().slice(0, 10);
    days.push({ day, visits: tabs.filter((x) => x.day === day).length });
  }
  return json({
    today: period(today), week: period(weekStart), days,
    top_products: countBy(week.flatMap((x) => x.items).map(productName)),
    sources: countBy(week.map((x) => x.src || "Direct")),
    countries: countBy(week.map((x) => x.ctry || "Unknown")),
    devices: countBy(week.map((x) => x.dev || "Unknown")),
    leads: await followUps(productName),
  });
}

function inBackground(task: Promise<unknown>) {
  const done = task.catch((e) => console.error("notify", e));
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(done);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return fail("Not found", 404);
  const path = new URL(req.url).pathname.split("/").pop();
  try {
    if (path === "webhook") return await webhook(req);
    const body = await req.json().catch(() => ({}));
    const ip = clientIp(req);
    if (path === "start") return await start(body, ip);
    if (path === "book") return await book(body, ip);
    if (path === "chat-start") return await chatStart(body, ip);
    if (path === "chat-send") return await chatSend(body);
    if (path === "chat-poll") return await chatPoll(body);
    if (path === "places") return await places(body, ip);
    if (path === "status") return await status(body);
    if (path === "prompt") return await promptCheck(body, ip);
    if (path === "track") return await track(body, ip);
    if (path === "proof") return await proofLink(body);
    if (path === "review") return await review(body, ip);
    if (path === "wa-intent") return await waIntent(body, ip);
    if (path === "visit") return await visit(body, req);
    if (path === "visits") return await visitStats(body);
    if (path === "info") { console.log(keyShape()); return json({ pay_online: secret().startsWith("sk_"), momo_prompt: secret().startsWith("sk_live_"), test_mode: secret().startsWith("sk_test_"), human_check: !!turnstileSecret() }); }
    return fail("Not found", 404);
  } catch (e) {
    console.error(e);
    return fail("Something went wrong. Please try again.", 500);
  }
});
