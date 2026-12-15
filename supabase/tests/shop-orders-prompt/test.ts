// Checks MoMo prompt payments in shop-orders against an in-memory fake database and a fake Paystack.
// Nothing real is touched. Run from this folder:
//   deno run --allow-env --allow-read --import-map=import_map.json test.ts
import { files, rpcs, tables } from "./mock_supabase.ts";
Deno.env.set("SUPABASE_URL", "http://x"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "k");
Deno.env.set("PAYSTACK_SECRET_KEY", "sk_test_" + "x".repeat(40));
let handler: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; };

// Fake Paystack: each test sets what the next calls answer.
const calls: { path: string; body: any }[] = [];
let chargeAnswer: any = null, otpAnswer: any = null, down = false;
const txs: Record<string, any> = {}; // what /transaction/verify says per reference
const alerts: string[] = [];
globalThis.fetch = (async (u: string, init?: any) => {
  const url = new URL(String(u));
  if (url.host === "api.callmebot.com") { alerts.push(url.searchParams.get("text") ?? ""); return new Response("Message queued"); }
  if (down) throw new Error("network down");
  const body = init?.body ? JSON.parse(init.body) : null;
  calls.push({ path: url.pathname, body });
  if (url.pathname === "/charge") return Response.json(chargeAnswer.json, { status: chargeAnswer.http ?? 200 });
  if (url.pathname === "/charge/submit_otp") return Response.json(otpAnswer, { status: 200 });
  if (url.pathname.startsWith("/transaction/verify/")) {
    const ref = decodeURIComponent(url.pathname.split("/").pop()!);
    return txs[ref] ? Response.json({ status: true, data: txs[ref] }) : Response.json({ status: false, message: "Transaction reference not found" }, { status: 400 });
  }
  if (url.pathname === "/transaction/initialize") return Response.json({ status: true, data: { authorization_url: "https://checkout.paystack.com/x" } });
  throw new Error("unexpected " + url);
}) as any;

rpcs.shop_catalog = {
  products: [{ uid: "p1", name: "Pillow Box", price: "5.00", category: "Boxes", sizes: [] }],
  extras: {}, delivery: { mode: "rider" }, tax_rate: "0", momo: { number: "0240000000", name: "Shop", network: "MTN" },
};
tables.web_orders = []; tables.records = []; tables.auth_failures = [];
tables.notify_whatsapp = [{ id: 1, phone: "+233", apikey: "k", active: true }];
await import("../../functions/shop-orders/index.ts");
const call = async (path: string, body: any) => {
  const r = await handler(new Request("http://x/shop-orders/" + path, { method: "POST", body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};
let pass = 0, failN = 0;
const t = (name: string, cond: boolean, extra?: unknown) => { if (cond) pass++; else { failN++; console.log("FAIL", name, JSON.stringify(extra)); } };
const order = (ref: string) => tables.web_orders.find((o) => o.reference === ref);
const rec = (kind: string, ref: string) => tables.records.find((r) => r.kind === kind && r.uid === ref.toLowerCase());
const base = { items: [{ uid: "p1", qty: 2 }], customer: { name: "Ama Mensah", phone: "0241234567" }, pay: "prompt" };
const paidTx = (ref: string, extra: any = {}) => ({ reference: ref, status: "success", amount: 1000, currency: "GHS", channel: "mobile_money", domain: "live", ...extra });

// info: prompts only with the live key
let r = await call("info", {});
t("info: test key -> no prompts", r.body.momo_prompt === false && r.body.test_mode === true && r.body.pay_online === true, r);

// bad input
r = await call("start", { ...base, prompt: { phone: "12345", network: "mtn" } });
t("short number refused", r.status === 400 && /10-digit/.test(r.body.error), r);
r = await call("start", { ...base, prompt: { phone: "0241234567", network: "glo" } });
t("unknown network refused", r.status === 400 && /network/.test(r.body.error), r);
t("nothing sent to Paystack for bad input", calls.length === 0, calls);

// 1. MTN: prompt sent, customer approves, the check marks it paid
chargeAnswer = { json: { status: true, message: "Charge attempted", data: { status: "pay_offline", display_text: "Please complete authorization process on your mobile phone" } } };
r = await call("start", { ...base, prompt: { phone: "+233 24 123 4567", network: "MTN" } });
const R1 = r.body.reference;
t("prompt: waiting", r.status === 200 && r.body.status === "waiting" && r.body.network === "MTN" && /authorization/.test(r.body.text), r);
const c1 = calls.find((c) => c.path === "/charge")!;
t("charge sent with number, network, amount in pesewas, GHS", c1.body.mobile_money.phone === "0241234567" && c1.body.mobile_money.provider === "mtn" && c1.body.amount === 1000 && c1.body.currency === "GHS" && c1.body.reference === R1, c1.body);
t("no email given -> one made from the MoMo number", c1.body.email === "momo0241234567@lamatboxesanddecor.com", c1.body.email);
t("order saved pending with the prompt details", order(R1).status === "pending" && order(R1).customer.prompt.network === "mtn", order(R1));
t("not yet in the staff's Orders tab", !rec("web_order", R1) && !rec("sale", R1));
r = await call("prompt", { reference: R1 });
t("check before approval: still waiting", r.body.status === "waiting", r);
txs[R1] = paidTx(R1);
r = await call("prompt", { reference: R1 });
t("check after approval: paid", r.body.status === "paid", r);
t("order paid", order(R1).status === "paid");
t("sale written as MoMo, not voided", rec("sale", R1)?.data.payment === "MoMo" && rec("sale", R1)?.data.voided === 0 && /MoMo prompt to 0241234567/.test(rec("sale", R1)?.data.reference), rec("sale", R1));
t("staff order: new, paid, paid_from", rec("web_order", R1)?.data.status === "new" && rec("web_order", R1)?.data.paid === true && rec("web_order", R1)?.data.paid_from === "0241234567 (MTN)", rec("web_order", R1));
await new Promise((ok) => setTimeout(ok, 20));
t("staff alert says paid by prompt", alerts.some((a) => a.includes(R1) && /PAID online by MoMo \(prompt to 0241234567\)/.test(a)), alerts);
r = await call("prompt", { reference: R1 });
const sales = tables.records.filter((x) => x.kind === "sale" && x.uid === R1.toLowerCase()).length;
t("checking again changes nothing", r.body.status === "paid" && sales === 1, { r, sales });
r = await call("status", { reference: R1 });
t("thank-you page sees paid", r.body.status === "paid", r);

// 2. Verify answering for another reference or wrong amount is never trusted
chargeAnswer = { json: { status: true, data: { status: "pay_offline" } } };
r = await call("start", { ...base, prompt: { phone: "0551234987", network: "mtn" } });
const R2 = r.body.reference;
txs[R2] = paidTx("WEB000000000000");
r = await call("prompt", { reference: R2 });
t("success for another reference ignored", r.body.status === "waiting" && order(R2).status === "pending", r);
txs[R2] = paidTx(R2, { amount: 100 });
r = await call("prompt", { reference: R2 });
t("wrong amount -> failed, not paid", r.body.status === "failed" && order(R2).status === "failed" && !rec("sale", R2), r);

// 3. Customer declines
chargeAnswer = { json: { status: true, data: { status: "pay_offline" } } };
r = await call("start", { ...base, prompt: { phone: "0201234567", network: "mtn" } });
const R3 = r.body.reference;
txs[R3] = { reference: R3, status: "failed", gateway_response: "Declined by customer", amount: 1000, currency: "GHS" };
r = await call("prompt", { reference: R3 });
t("declined -> failed with reason", r.body.status === "failed" && r.body.text === "Declined by customer" && order(R3).status === "failed", r);

// 4. Paystack refuses the number straight away
chargeAnswer = { http: 400, json: { status: false, message: "Invalid mobile money number" } };
r = await call("start", { ...base, prompt: { phone: "0501234567", network: "vod" } });
t("Paystack refusal -> failed with its message", r.body.status === "failed" && /Invalid mobile money number/.test(r.body.text) && order(r.body.reference).status === "failed", r);

// 5. Paystack out of reach when charging: not called failed, and a late success still counts
down = true;
r = await call("start", { ...base, prompt: { phone: "0261234567", network: "atl" } });
const R5 = r.body.reference;
t("Paystack unreachable -> waiting, order still pending", r.body.status === "waiting" && order(R5).status === "pending", r);
r = await call("prompt", { reference: R5 });
t("check while unreachable -> waiting", r.status === 200 && r.body.status === "waiting", r);
down = false;
order(R5).created_at = new Date(Date.now() - 5 * 60000).toISOString();
r = await call("prompt", { reference: R5 });
t("no charge after 4 minutes -> failed", r.body.status === "failed" && order(R5).status === "failed", r);
txs[R5] = paidTx(R5);
r = await call("prompt", { reference: R5 });
t("money arrived after all -> paid even though it was marked failed", r.body.status === "paid" && order(R5).status === "paid" && !!rec("sale", R5), r);

// 6. Telecel asks for a code
chargeAnswer = { json: { status: true, data: { status: "send_otp", display_text: "Please dial *110# to generate a voucher code. Then input the voucher" } } };
r = await call("start", { ...base, customer: { ...base.customer, email: "ama@example.com" }, prompt: { phone: "0201234568", network: "vod" } });
const R6 = r.body.reference;
t("Telecel: asks for the code, with Paystack's words", r.body.status === "otp" && /\*110#/.test(r.body.text), r);
t("customer's own email used when given", calls.filter((c) => c.path === "/charge").pop()!.body.email === "ama@example.com");
r = await call("prompt", { reference: R6, otp: "<b>" });
t("bad code refused before Paystack", r.status === 400, r);
otpAnswer = { status: true, data: { status: "pay_offline", display_text: "Approve on your phone" } };
r = await call("prompt", { reference: R6, otp: "123 456" });
const o6 = calls.filter((c) => c.path === "/charge/submit_otp").pop()!;
t("code sent to Paystack without spaces", o6.body.otp === "123456" && o6.body.reference === R6 && r.body.status === "waiting", { o6, r });
for (let i = 0; i < 5; i++) await call("prompt", { reference: R6, otp: "111111" });
r = await call("prompt", { reference: R6, otp: "222222" });
t("at most 5 codes per payment", r.status === 429, r);

// 7. Webhook settles a prompt payment too
const R7 = R6;
txs[R7] = paidTx(R7);
const raw = JSON.stringify({ event: "charge.success", data: { reference: R7 } });
const key = new TextEncoder().encode(Deno.env.get("PAYSTACK_SECRET_KEY")!);
const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(raw))), (b) => b.toString(16).padStart(2, "0")).join("");
const wh = await handler(new Request("http://x/shop-orders/webhook", { method: "POST", body: raw, headers: { "x-paystack-signature": sig } }));
t("webhook marks prompt order paid", wh.status === 200 && order(R7).status === "paid", order(R7)?.status);

// 8. A Paystack TEST payment never counts as money
chargeAnswer = { json: { status: true, data: { status: "success" } } };
r = await call("start", { ...base, prompt: { phone: "0551234987", network: "mtn" } });
const R8 = r.body.reference;
txs[R8] = paidTx(R8, { domain: "test" });
r = await call("prompt", { reference: R8 });
t("test payment: customer sees paid (so the flow can be tried)", r.body.status === "paid", r);
t("test payment: sale saved already voided", rec("sale", R8)?.data.voided === 1 && /TEST/.test(rec("sale", R8)?.data.void_reason) && /^TEST /.test(rec("sale", R8)?.data.reference), rec("sale", R8));
t("test payment: staff order cancelled with a warning", rec("web_order", R8)?.data.status === "cancelled" && rec("web_order", R8)?.data.test === true && /TEST payment/.test(rec("web_order", R8)?.data.customer.note), rec("web_order", R8));
await new Promise((ok) => setTimeout(ok, 20));
t("test payment: alert says no real money", alerts.some((a) => a.includes(R8) && /no real money/.test(a)), alerts.slice(-1));

// 9. Other ways to pay are unchanged
r = await call("start", { items: base.items, customer: { ...base.customer, email: "ama@example.com" }, pay: "online" });
t("Pay now (Paystack page) still works, MoMo and card", !!r.body.pay_url && JSON.stringify(calls.at(-1)!.body.channels) === '["mobile_money","card"]', r);
r = await call("start", { items: base.items, customer: { ...base.customer, email: "ama@example.com" }, pay: "online", card_only: true });
t("card only when asked", JSON.stringify(calls.at(-1)!.body.channels) === '["card"]', calls.at(-1));
r = await call("start", { items: base.items, customer: base.customer, pay: "momo", momo: { txid: "ABC12345" } });
t("manual MoMo transfer still works", r.body.status === "placed" && rec("web_order", r.body.reference)?.data.momo.txid === "ABC12345", r);
r = await call("start", { items: base.items, customer: base.customer, pay: "shop", pay_method: "Cash" });
t("pay at the shop still works", r.body.status === "placed", r);
r = await call("prompt", { reference: r.body.reference });
t("prompt check refuses orders that aren't prompt orders", r.status === 404, r);


// 10. MoMo send with a screenshot of the payment
const jpg = (seed: number) => { const b = new Uint8Array(3000); b.set([0xff, 0xd8, 0xff, 0xe0]); b[100] = seed; return "data:image/jpeg;base64," + btoa(String.fromCharCode(...b)); };
r = await call("start", { items: base.items, customer: base.customer, pay: "momo", momo: {} });
t("MoMo send needs a screenshot", r.status === 400 && /screenshot/.test(r.body.error), r);
r = await call("start", { items: base.items, customer: base.customer, pay: "momo", momo: { proof: "data:image/jpeg;base64,aGVsbG8=" } });
t("a broken picture is refused", r.status === 400, r);
r = await call("start", { items: base.items, customer: base.customer, pay: "momo", momo: { proof: "data:text/html;base64,aGVsbG8=" } });
t("something that isn't a picture is refused", r.status === 400, r);
r = await call("start", { items: base.items, customer: base.customer, pay: "momo", momo: { proof: jpg(1), sender: "0551112222" } });
const SR = r.body.reference;
t("screenshot order placed", r.body.status === "placed", r);
t("screenshot kept privately under the order number", !!files[`momo-proofs/${SR}.jpg`] && rec("web_order", SR)?.data.momo.proof === `${SR}.jpg`, rec("web_order", SR)?.data.momo);
t("order keeps the screenshot's fingerprint, no typed ID needed", /^[0-9a-f]{64}$/.test(order(SR).customer.momo.proof_hash) && !order(SR).customer.momo.txid, order(SR).customer.momo);
r = await call("start", { items: base.items, customer: { name: "Kofi", phone: "0201112233" }, pay: "momo", momo: { proof: jpg(1) } });
t("same screenshot can't pay for a second order", r.status === 400 && /already been used/.test(r.body.error), r);
r = await call("start", { items: base.items, customer: { name: "Esi", phone: "0261112233" }, pay: "momo", momo: { proof: jpg(2) } });
t("a different screenshot is fine", r.body.status === "placed", r);
await new Promise((ok) => setTimeout(ok, 20));
t("staff alert mentions the screenshot", alerts.some((a) => a.includes("screenshot in the app")), alerts.slice(-1));
// staff open the screenshot
const sha = async (x: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
tables.devices = [{ id: "d1", key_hash: await sha("devkey"), revoked_at: null }, { id: "d2", key_hash: await sha("gone"), revoked_at: "2026-01-01" }];
const later = new Date(Date.now() + 3600e3).toISOString();
tables.sessions = [{ token_hash: await sha("tok"), role: "staff", device_id: "d1", expires_at: later },
  { token_hash: await sha("old"), role: "staff", device_id: "d1", expires_at: "2026-01-01T00:00:00Z" }];
r = await call("proof", { reference: SR, device_key: "devkey", session: "tok" });
t("staff get a short-lived link to the screenshot", r.status === 200 && r.body.url.includes(`momo-proofs/${SR}.jpg`) && r.body.url.includes("s=600"), r);
r = await call("proof", { reference: SR });
t("no sign-in, no screenshot", r.status === 403, r);
r = await call("proof", { reference: SR, device_key: "devkey", session: "old" });
t("expired sign-in, no screenshot", r.status === 403, r);
r = await call("proof", { reference: SR, device_key: "gone", session: "tok" });
t("removed device, no screenshot", r.status === 403, r);
r = await call("proof", { reference: R8 ?? "WEB000000000000", device_key: "devkey", session: "tok" });
t("order without a screenshot says so", r.status === 404, r);

// live key: prompts on
Deno.env.set("PAYSTACK_SECRET_KEY", "sk_live_" + "y".repeat(40));
r = await call("info", {});
t("info: live key -> prompts on", r.body.momo_prompt === true && r.body.test_mode === false, r);

console.log(`${pass} passed, ${failN} failed`);
if (failN) Deno.exit(1);
