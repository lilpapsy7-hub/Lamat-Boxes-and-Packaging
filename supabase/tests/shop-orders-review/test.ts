// Checks the review part of shop-orders against an in-memory fake database. Nothing real is touched.
// Run from this folder:  deno run --allow-env --allow-read --import-map=import_map.json test.ts
import { tables } from "./mock_supabase.ts";
Deno.env.set("SUPABASE_URL", "http://x"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "k");
let handler: (r: Request) => Promise<Response>;
(Deno as any).serve = (h: any) => { handler = h; };
const sent: string[] = [];
globalThis.fetch = (async (u: string) => { sent.push(decodeURIComponent(new URL(String(u)).searchParams.get("text") ?? "")); return new Response("Message queued"); }) as any;
const REF = "WEB0123456789AB", REF2 = "WEB0123456789AC", REF3 = "WEB0123456789AD";
const items = [
  { product_uid: "p1", name: "Wine Box (large)", quantity: 1, line_total: "60.00" },
  { product_uid: "p2", name: "Pillow Box", quantity: 2, line_total: "10.00" },
  { product_uid: "p1", name: "Hamper 1 box: Wine Box", quantity: 1, line_total: "60.00" },
  { product_uid: "hamper-item", name: "Hamper 1: Red wine", quantity: 1, line_total: "150.00" },
  { product_uid: "delivery", name: "Delivery (Tema)", quantity: 1, line_total: "20.00" },
];
tables.web_orders = [
  { reference: REF, status: "placed", customer: { phone: "0241234567", name: "Ama Mensah" }, items, total: "300.00", created_at: "2026-12-10" },
  { reference: REF2, status: "placed", customer: { phone: "0241234567", name: "Ama" }, items: items.slice(0, 1), total: "60.00", created_at: "2026-12-11" },
  { reference: REF3, status: "placed", customer: { phone: "0241234567", name: "Ama" }, items: items.slice(0, 2), total: "70.00", created_at: "2026-12-12" },
];
tables.records = [
  { kind: "product", uid: "p1", data: { name: "Wine Box" } }, { kind: "product", uid: "p2", data: { name: "Pillow Box" } },
  { kind: "web_order", uid: REF.toLowerCase(), data: { status: "collected" } },
  { kind: "web_order", uid: REF2.toLowerCase(), data: { status: "preparing" } },
  { kind: "web_order", uid: REF3.toLowerCase(), data: { status: "collected" } },
];
tables.notify_whatsapp = [{ id: 1, phone: "+233", apikey: "k", active: true }];
tables.auth_failures = [];
await import("../../functions/shop-orders/index.ts");
const call = async (path: string, body: any) => { const r = await handler(new Request("http://x/shop-orders/" + path, { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
let pass = 0, failN = 0;
const t = (name: string, cond: boolean, extra?: unknown) => { if (cond) pass++; else { failN++; console.log("FAIL", name, JSON.stringify(extra)); } };
const A = { quality: 5, packaging: 5, on_time: 4, value: 4, recommend: 5 };
const reviews = () => tables.records.filter(r => r.kind === "review");

let r = await call("review", { reference: REF, phone: "0241234567", answers: { ...A, value: 0 } });
t("missing answer refused", r.status === 400 && /all 5/.test(r.body.error), r);
r = await call("review", { reference: REF, phone: "0241234567", answers: { quality: 5 } });
t("partial answers refused", r.status === 400, r);
r = await call("review", { reference: REF, phone: "0200000000", answers: A });
t("wrong phone refused", r.status === 404, r);
r = await call("review", { reference: REF2, phone: "0241234567", answers: A });
t("not collected refused", r.status === 400 && /received/.test(r.body.error), r);
r = await call("track", { refs: [REF, REF2] });
t("track: not reviewed yet", r.body.orders.find((o: any) => o.reference === REF).reviewed === false, r);
r = await call("review", { reference: REF, phone: "+233 24 123 4567", answers: A, text: "  Lovely boxes  ", name: "Ama Serwaa Mensah" });
t("order review saved", r.status === 200 && reviews().length === 1, r);
const d = reviews()[0]?.data ?? {};
t("overall = rounded average (4.6 -> 5)", d.rating === 5, d);
t("answers stored", JSON.stringify(d.answers) === JSON.stringify(A), d);
t("products: real products only, once each", JSON.stringify(d.product_uids) === '["p1","p2"]' && d.product_uid === "p1", d);
t("names", d.product_name === "Wine Box, Pillow Box", d);
t("pending + name shortened + text", d.status === "pending" && d.name === "Ama M." && d.text === "Lovely boxes" && d.order_ref === REF, d);
await new Promise(res => setTimeout(res, 20));
t("WhatsApp alert lists the 5 answers", sent.length === 1 && /Packaging and presentation: ★★★★★/.test(sent[0]) && /Value for money: ★★★★☆/.test(sent[0]), sent);
r = await call("review", { reference: REF, phone: "0241234567", answers: A });
t("second order review refused", r.status === 409, r);
r = await call("review", { reference: REF, phone: "0241234567", product_uid: "p2", rating: 4 });
t("old item review after the order review refused", r.status === 409 && reviews().length === 1, r);
r = await call("track", { refs: [REF, REF2] });
t("track: reviewed", r.body.orders.find((o: any) => o.reference === REF).reviewed === true && r.body.orders.find((o: any) => o.reference === REF2).reviewed === false, r);
// rounding down
r = await call("review", { reference: REF3, phone: "0241234567", answers: { quality: 2, packaging: 3, on_time: 3, value: 2, recommend: 2 } });
t("overall 2.4 -> 2", r.status === 200 && reviews().find(x => x.data.order_ref === REF3)?.data.rating === 2, r);
// old single-item form still works
tables.records.push({ kind: "web_order", uid: REF2.toLowerCase(), data: { status: "collected" } }); tables.records = tables.records.filter(x => !(x.uid === REF2.toLowerCase() && x.data.status === "preparing"));
r = await call("review", { reference: REF2, phone: "0241234567", product_uid: "p1", rating: 3, text: "ok" });
t("old one-item review works", r.status === 200 && reviews().find(x => x.data.order_ref === REF2)?.data.rating === 3, r);
r = await call("review", { reference: REF2, phone: "0241234567", product_uid: "p1", rating: 3 });
t("old one-item duplicate refused", r.status === 409, r);
console.log(`${pass} passed, ${failN} failed`);
if (failN) Deno.exit(1);
