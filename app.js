// iPhone home-screen app: lets style.css keep the page below the frosted band iOS draws at the top.
if (navigator.standalone === true) document.documentElement.classList.add("ios-app");
/* Customer shop website.
 * Reads the public price list from the shop's online database, keeps a basket on this device,
 * and opens Paystack's pop-up for customers to pay with MoMo or card. Staff data and sales are never read here.
 * Add ?demo to the address to try it with sample products. */
"use strict";

// A refresh opens the shop at the top, not where the customer had scrolled to (browsers restore that by default).
// A link to a section (#hash) still goes to that section.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
if (!location.hash) scrollTo(0, 0);

const ONLINE_URL = "https://dkcbbdrlytsevnvlabdp.supabase.co";
const ONLINE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";
const CURRENCY = "GHS";
// The main web address and the shop's address, used for Google when the staff app has none saved. Change SITE when the shop gets its own .com.
const SITE = "https://lamatboxesanddecor.com";
const SHOP_ADDRESS = "Tema Newtown, opposite Bella's Cafe and Lounge";
const SHOP_INSTAGRAM = "lamatboxes"; // instagram.com/lamatboxes, used when the staff app has no Instagram saved
// Online payment switches on by itself once the Paystack secret key is saved in Supabase.
// Customers can then choose to pay now (MoMo/card through Paystack) or pay when they collect.
let onlineAvailable = false;
let payChoice = "now";
let payMethod = "";        // paying later: how the customer will pay (Cash, MoMo or Card)
const PAY_METHODS = [["Cash", "Cash"], ["MoMo", "Mobile Money"], ["Card", "Card"]];
const PAY_ONLINE_NOW = () => onlineAvailable && payChoice === "now";
// MoMo prompt (like a delivery app): the customer picks their network and number, Paystack sends a payment request
// to that phone and they approve it with their MoMo PIN. Switched on by the shop's LIVE Paystack key. On the test key
// it shows only with ?momotest in the address, so it can be tried with Paystack's test number.
let promptOn = false, promptNet = "", promptPhone = "";
// While the shop's Paystack key is the TEST key, online payments don't reach the shop, so checkout starts on
// "Send MoMo" to the shop's number (customers can still pick another way). Once the live key is saved, MoMo prompts lead.
let testKey = false;
const PROMPT_NOW = () => promptOn && payChoice === "prompt";
const NETWORKS = [["mtn", "MTN"], ["vod", "Telecel"], ["atl", "AirtelTigo"]];
const netName = code => (NETWORKS.find(n => n[0] === code) || [, ""])[1];
// The network a Ghana number usually belongs to (numbers can move network, so the customer can change it).
const guessNet = n => { const d = String(n || "").replace(/\D/g, "").replace(/^233/, "0"), p = d.slice(0, 3);
  return ["024", "025", "053", "054", "055", "059"].includes(p) ? "mtn" : ["020", "050"].includes(p) ? "vod" : ["026", "027", "056", "057"].includes(p) ? "atl" : ""; };
const localMoMo = n => { const d = String(n || "").replace(/\D/g, ""); return d.length === 12 && d.startsWith("233") ? "0" + d.slice(3) : d.length === 9 ? "0" + d : d; };
// Manual MoMo: the owner sets the shop's MoMo number in the staff app; the customer sends the money
// and types the transaction ID, then staff confirm it once it shows on the shop's MoMo.
const momoSet = () => (catalog.momo && catalog.momo.number ? catalog.momo : null);
const PAY_MOMO_NOW = () => !!momoSet() && payChoice === "momo";
// The screenshot of the customer's MoMo payment (amount and transaction ID), shrunk on the phone before it is sent.
let momoShot = null; // {data: "data:image/jpeg;base64,...", name}
function shotFromFile(f) {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(f), img = new Image();
    img.onload = () => {
      const max = 1600, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); ok(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error("unreadable")); };
    img.src = url;
  });
}
const PAYING_LATER = () => !PAY_ONLINE_NOW() && !PAY_MOMO_NOW() && !PROMPT_NOW();
function payOptions() {
  const o = [];
  if (promptOn) o.push(["prompt", "MoMo", "Approve on your phone"]);
  // Until MoMo prompts are on (live Paystack key), sending MoMo to the shop's number leads the checkout.
  if (momoSet() && !promptOn) o.push(["momo", "Send MoMo", "Send to our MoMo number"]);
  const card = onlineAvailable ? ["now", promptOn ? "Card" : "Pay now", promptOn ? "Visa or Mastercard" : "MoMo or card"] : null;
  if (card && promptOn) o.push(card);
  o.push(["shop", delivering() ? "Pay on delivery" : "Pay when I collect", "Cash, MoMo or card"]);
  if (card && !promptOn) o.push(card);
  if (!o.some(x => x[0] === payChoice)) payChoice = o[0][0];
  return o;
}
// Delivery, set by the owner in the staff app: {mode: off|areas|flat|free|rider, flat_fee, areas:[{name, fee}]}
let fulfil = "pickup", deliveryArea = "";
const dset = () => catalog.delivery || { mode: "off" };
const deliveryOn = () => ["areas", "flat", "free", "rider"].includes(dset().mode);
const delivering = () => deliveryOn() && fulfil === "delivery";
// The short line under "Delivery" at checkout. It depends only on the shop's delivery setting, so it reads the same before and after it's tapped.
const deliveryTag = () => { const m = dset().mode; return m === "free" ? "Free" : m === "rider" ? "Fee confirmed by phone" : m === "flat" ? money(deliveryFee()) : m === "areas" ? "Fee by area" : ""; };
// Where customers collect pickup orders: the address saved in the staff app, or the shop's known address.
const shopAddress = () => (catalog.contact && catalog.contact.address) || SHOP_ADDRESS;
function deliveryFee() { // cents, or null when an area still has to be chosen
  const d = dset();
  if (d.mode === "areas") { const a = (d.areas || []).find(x => x.name === deliveryArea); return a ? toCents(a.fee) : null; }
  if (d.mode === "flat") return toCents(d.flat_fee) ?? 0n;
  return 0n;
}
const BASKET_KEY = "shopweb.basket.v1";
const DETAILS_KEY = "shopweb.details.v1";
const params = new URLSearchParams(location.search);
// Christmas (1 to 25 December, or ?xmas to preview): hampers lead the banner and the greeting bar.
const xmasOn = () => { const d = new Date(); return !params.has("offseason") && (params.has("xmas") || (d.getMonth() === 11 && d.getDate() <= 25)); };
const hamperCat = () => (typeof catalog !== "undefined" && catalog.products ? categories() : []).find(c => /hamper/i.test(c)) || "";
const heroLine = online => xmasOn()
  ? `Ready-made hampers, build-your-own hampers, gift boxes and party decor for everyone on your list. ${online ? "Pay securely online with <b>MoMo</b> or <b>card</b>, or pay when you collect." : "Pay with <b>MoMo</b>, <b>card</b> or <b>cash</b>."}`
  : `Custom paper bags, gift boxes, luxury hampers and decor setups for your brand and every celebration. ${online ? "Pay securely online with <b>MoMo</b> or <b>card</b>, or pay when you collect." : "Order online and pay with <b>MoMo</b>, <b>card</b> or <b>cash</b>."}`;
const DEMO = params.has("demo");

/* ------------------------------------------------------------ visit counting
   Counts what visitors look at, without cookies or personal details: a random code that lives only while this tab
   is open, the step (looked at a product, added to cart...), and on the first page where they came from. The
   shop's own address passes it on, adding only the country. Each step is sent once per tab. Not sent in the demo,
   by automated browsers, or from the shop staff's phones (the staff app switches it off there). Only an order,
   booking or chat the visitor sends themselves is linked to their visit, so staff see what that customer looked at. */
const visitTab = (() => {
  try {
    let t = sessionStorage.getItem("shopweb.tab");
    if (!/^[0-9a-f]{16}$/.test(t || "")) { t = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, "0")).join(""); sessionStorage.setItem("shopweb.tab", t); }
    return t;
  } catch { return ""; }
})();
const visitSent = new Set();
function visitSeen(ev, extra = {}) {
  try {
    if (DEMO || !visitTab || navigator.webdriver || localStorage.getItem("shopweb.noTrack") || location.hostname === "localhost") return;
    const key = ev + ":" + (extra.item || extra.link || "");
    if (visitSent.has(key)) return;
    visitSent.add(key);
    const body = JSON.stringify({ tab: visitTab, ev, path: location.pathname.slice(0, 120), ...extra });
    if (!(navigator.sendBeacon && navigator.sendBeacon("/api/v", new Blob([body], { type: "application/json" }))))
      fetch("/api/v", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body }).catch(() => {});
  } catch {}
}
visitSeen("view", { ref: document.referrer.slice(0, 200), utm: params.get("utm_source") || (params.has("fbclid") ? "facebook" : params.has("gclid") ? "google" : "") });

const LOGO = `<img class="mark" src="img/lamat-mark.webp" alt="" width="40" height="40">`;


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

const DEMO_CATALOG = {
  shop_name: "Lamat Boxes & Packaging", tax_rate: "0",
  delivery: { mode: "areas", flat_fee: "0", areas: [{ name: "Osu", fee: "20.00" }, { name: "East Legon", fee: "30.00" }, { name: "Tema", fee: "40.00" }] },
  momo: { number: "024 000 0000", name: "Lamat Boxes and Decor", network: "MTN" },
  about: { ceo_name: "Ama Mensah", ceo_title: "Founder & CEO", ceo_line: "Every box we make carries a little care for your business.", photo_url: "",
    social: { whatsapp: "024 000 0000", tiktok: "@lamatboxes", instagram: "@lamatboxes", facebook: "", snapchat: "", x: "" } },
  bookings: { intro: "", types: [{ name: "Romantic picnic for two", group: "Picnic", price: "650.00", from: false, desc: "Rug, cushions, low table, flowers, candles and a picnic basket.", photo_url: "" },
    { name: "Birthday room decor", group: "Decor", price: "800.00", from: true, desc: "Balloon garland, backdrop, neon sign and table styling in your colours.", photo_url: "" },
    { name: "Proposal setup", group: "Decor", price: "1500.00", from: true, desc: "Rose petals, candles, Marry Me sign and a photo corner.", photo_url: "" }] },
  extras: { gift: { on: true, wrap_fee: "10.00" }, bulk: { on: true, words: "bag, box", tiers: [{ min: 50, off: 5 }, { min: 100, off: 10 }, { min: 500, off: 15 }] },
    hamper: { on: true, fee: "20.00", box_words: "box", items: [{ name: "Ferrero Rocher (16 pcs)", price: "120.00" }, { name: "Red wine", price: "150.00" }, { name: "Scented candle", price: "60.00" },
      { name: "Mug", price: "45.00" }, { name: "Teddy bear", price: "80.00" }, { name: "Greeting card", price: "15.00" }] } },
  contact: { phone: "024 000 0000", whatsapp: "024 000 0000", thanks: "Thank you for choosing Lamat Boxes and Decor. Your order has been received and will be handled with care." },
  products: [
    ["Shipping box, small (20 pcs)", "85.00", "Boxes"], ["Shipping box, large (10 pcs)", "120.00", "Boxes"], ["Pizza box 12\" (50 pcs)", "150.00", "Boxes"], ["Cake box with window (10 pcs)", "60.00", "Boxes"],
    ["Paper bag, pink (50 pcs)", "95.00", "Paper bags"], ["Paper bag, blue (50 pcs)", "95.00", "Paper bags"], ["Gift bag with ribbon (12 pcs)", "48.00", "Paper bags"],
    ["Takeaway food pack (100 pcs)", "110.00", "Food packaging"], ["Paper cup with lid (50 pcs)", "55.00", "Food packaging"],
    ["Packing tape", "12.00", "Supplies"], ["Custom labels (100 pcs)", "40.00", "Supplies"], ["Wrapping paper roll", "18.00", "Supplies"],
  ].map(([name, price, category], i) => ({ uid: "demo" + i, name, price, category, image: "", sizes: [] })).concat([
    { uid: "demosz", name: "Kraft gift box", price: "5.00", category: "Boxes", image: "",
      sizes: [{ name: "Small", price: "5.00" }, { name: "Medium", price: "6.50" }, { name: "Large", price: "8.00" }] },
  ]),
};

/* ------------------------------------------------------------ helpers */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function toCents(text) {
  const m = String(text ?? "").trim().replace(/,/g, "").match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (m[1] === "" && !m[2])) return null;
  const frac = (m[2] || "").padEnd(3, "0");
  let c = BigInt(m[1] || "0") * 100n + BigInt(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) c += 1n;
  return c;
}
function money(c) {
  const w = (c / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${CURRENCY} ${w}.${String(c % 100n).padStart(2, "0")}`;
}
function taxCents(sub, rateText) {
  const [w, f = ""] = String(rateText).split(".");
  const scale = 10n ** BigInt(f.length);
  const rate = BigInt(w || "0") * scale + BigInt(f || "0");
  const den = 100n * scale;
  return (sub * rate * 2n + den) / (2n * den);
}
let toastTimer;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2200);
}
async function call(path, body) {
  let res;
  try {
    res = await fetch(`${ONLINE_URL}/${path}`, {
      method: "POST",
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
  } catch (e) { throw new Error("No internet connection. Please try again."); }
  const out = await res.json().catch(() => null);
  if (!res.ok) throw new Error((out && (out.error || out.message)) || `Something went wrong (${res.status}).`);
  return out;
}

/* ------------------------------------------------------------ visitor check (Cloudflare Turnstile)
   Orders, bookings and live chats carry a one-time token showing a person sent them, so a script can't flood the
   shop's Orders tab or the staff's WhatsApp. Most visitors never see anything; if Cloudflare wants a closer look,
   a small box appears at the bottom of the screen. A fresh token is fetched for every send, because each one
   works once. If the check can't load, the send goes ahead without a token and the server decides. */
const HUMAN_SITE_KEY = "0x4AAAAAAGsIZ7X1R_0dCT-z";
let humanScript = null, humanWidget = null;
function loadHuman() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!humanScript) humanScript = new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window.turnstile ? ok(window.turnstile) : no(new Error("no turnstile")));
    s.onerror = () => { humanScript = null; s.remove(); no(new Error("blocked")); };
    document.head.appendChild(s);
  });
  return humanScript;
}
async function humanToken() {
  if (DEMO) return "";
  let ts;
  try { ts = await Promise.race([loadHuman(), new Promise((_, no) => setTimeout(() => no(new Error("slow")), 10000))]); } catch (e) { return ""; }
  let host = document.getElementById("human");
  if (!host) {
    host = document.createElement("div"); host.id = "human"; host.className = "human"; host.hidden = true;
    host.innerHTML = `<p>Quick check that you're a person</p><div class="human-box"></div>`;
    document.body.appendChild(host);
  }
  if (humanWidget != null) { try { ts.remove(humanWidget); } catch (e) { /* already gone */ } humanWidget = null; }
  return new Promise(resolve => {
    let finished = false;
    const done = tok => {
      if (finished) return; finished = true; clearTimeout(timer); host.hidden = true;
      resolve(typeof tok === "string" ? tok : "");
    };
    const timer = setTimeout(() => done(""), 90000);
    try {
      humanWidget = ts.render(host.querySelector(".human-box"), {
        sitekey: HUMAN_SITE_KEY, appearance: "interaction-only", action: "send",
        callback: done, "error-callback": () => { done(""); return true; }, "unsupported-callback": () => done(""),
        "timeout-callback": () => done(""), "before-interactive-callback": () => { host.hidden = false; },
      });
    } catch (e) { done(""); }
  });
}

/* ------------------------------------------------------------ state */
let catalog = { shop_name: "", tax_rate: "0", products: [] };
let basket = JSON.parse(localStorage.getItem(BASKET_KEY) || "{}"); // "uid" or "uid::size" -> qty
let filter = { search: "", category: "" };
const chosenSize = {}; // uid -> last size picked on the card
const saveBasket = () => localStorage.setItem(BASKET_KEY, JSON.stringify(basket));
const product = uid => catalog.products.find(p => p.uid === uid);
const sizesOf = p => (Array.isArray(p.sizes) ? p.sizes : []).filter(s => s && s.name && toCents(s.price) !== null);
const keyOf = (uid, size) => size ? `${uid}::${size}` : uid;
/* Extras the owner sets in the staff app ("extras" setting), with suggested defaults until they do:
   gift: {on, wrap_fee}             gift wrap at checkout (a card message is always free)
   bulk: {on, words, tiers}         per-piece discount by how many of one product are bought, for categories containing one of the words
   hamper: {on, fee, box_words, items:[{name, price}]}   build-your-own hamper: a box from the shop plus the owner's list of fillers
   The server (shop-orders/start) works out the same prices, so what the customer sees is what they pay. */
const xset = () => catalog.extras || {};
const wordsOf = s => String(s || "").toLowerCase().split(",").map(w => w.trim().replace(/(es|s)$/, "")).filter(Boolean); // "bags" also matches "Paper bag"
const catHas = (p, words) => !words.length || words.some(w => String(p.category || "").toLowerCase().includes(w));
function bulkTiers(p) {
  const b = xset().bulk;
  if (!b || !b.on || !p || !catHas(p, wordsOf(b.words))) return [];
  return (Array.isArray(b.tiers) ? b.tiers : []).map(t => ({ min: Number(t.min), off: Number(t.off) }))
    .filter(t => Number.isInteger(t.min) && t.min > 1 && Number.isInteger(t.off) && t.off > 0 && t.off < 100).sort((a, b) => a.min - b.min);
}
const bulkOff = (p, n) => bulkTiers(p).reduce((o, t) => (n >= t.min ? t.off : o), 0);
const offPrice = (c, off) => (off ? (c * BigInt(100 - off) + 50n) / 100n : c);
const pieces = uid => Object.entries(basket).reduce((a, [k, q]) => a + (k === uid || k.startsWith(uid + "::") ? q : 0), 0);
// A ready-made hamper's contents, typed by the owner in the staff app: extras.inside = {product uid: ["item", ...]}.
const insideOf = p => { const l = p && (xset().inside || {})[p.uid]; return Array.isArray(l) ? l.map(x => String(x || "").trim()).filter(Boolean).slice(0, 40) : []; };
// Hampers and packages have options ("With towel set"), not sizes.
const optWord = p => p && (insideOf(p).length || /hamper|package/i.test(`${p.name} ${p.category || ""}`)) ? "option" : "size";
const pricesDiffer = sz => new Set(sz.map(s => String(toCents(s.price)))).size > 1;
const giftFee = () => { const g = xset().gift; return g && g.on ? toCents(g.wrap_fee) : null; };
let gift = { on: false, wrap: false, msg: "" };
// Hampers: basket key "hamper#<id>", contents kept here: {box: basket-style key of the box, items: {filler name: qty}}
const HAMPER_KEY = "shopweb.hampers.v1";
let hampers = JSON.parse(localStorage.getItem(HAMPER_KEY) || "{}");
const saveHampers = () => localStorage.setItem(HAMPER_KEY, JSON.stringify(hampers));
const hset = () => { const h = xset().hamper; return h && h.on ? h : null; };
const hamperBoxes = () => { const h = hset(); return h ? catalog.products.filter(p => catHas(p, wordsOf(h.box_words))) : []; };
// An item with no price yet (the owner leaves it blank) can still go in a hamper: its price is confirmed by phone.
const fillers = () => { const h = hset(); return h ? (Array.isArray(h.items) ? h.items : []).filter(i => i && i.name) : []; };
const fPrice = f => toCents(f.price) ?? 0n, askPrice = f => toCents(f.price) === null;
const ASK_WORDS = "price confirmed when we call";
const nameList = l => l.length > 1 ? `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}` : l.join("");
const hWord = () => hBaskets().length ? "basket" : wordsOf((hset() || {}).box_words)[0] || "box"; // "box" or "basket", from the owner's setting
// The owner's own hamper baskets (extras.hamper.baskets: [{name, image, sizes:[{name, price}]}]). When there are any,
// they replace the shop's boxes in the builder. A size left without a price is "Price on call", like a filler.
const hBaskets = () => { const h = hset(); return h && Array.isArray(h.baskets) ? h.baskets.filter(b => b && b.name && Array.isArray(b.sizes) && b.sizes.some(z => z && z.name)) : []; };
const basketP = b => ({ uid: "basket#" + b.name, name: b.name, image: b.image || "", category: "Baskets" });
function hContainers() {
  const bs = hBaskets();
  if (bs.length) return bs.flatMap(b => b.sizes.filter(z => z && z.name).map(z => ({ key: keyOf("basket#" + b.name, z.name), p: basketP(b), size: z.name, label: z.name, price: toCents(z.price) })));
  return hamperBoxes().flatMap(p => sizesOf(p).length ? sizesOf(p).map(z => ({ key: keyOf(p.uid, z.name), p, size: z.name, label: z.name, price: toCents(z.price) })) : [{ key: p.uid, p, size: "", label: "", price: toCents(p.price) }]);
}
const hamperOn = () => hset() && hContainers().length && fillers().length;
// A product at a size, without any bulk price.
function baseFor(uid, size) {
  const p = product(uid);
  if (!p) return null;
  const sizes = sizesOf(p);
  if (sizes.length) { const s = sizes.find(x => x.name === size); return s ? { p, size, label: sizeText(s.name) ? `${p.name} (${sizeText(s.name)})` : p.name, price: toCents(s.price) } : null; }
  return size ? null : { p, size: "", label: p.name, price: toCents(p.price) };
}
const splitKey = key => { const i = key.indexOf("::"); return i < 0 ? [key, ""] : [key.slice(0, i), key.slice(i + 2)]; };
// What one hamper is made of and costs, or null if it can no longer be made.
function hamperParts(h) {
  const x = hset();
  if (!x || !h) return null;
  const c = hContainers().find(b => b.key === h.box);
  if (!c) return null;
  const box = { p: c.p, size: c.size, label: c.label ? `${c.p.name} (${c.label})` : c.p.name, price: c.price ?? 0n, ask: c.price === null };
  const list = fillers(), items = [];
  for (const [name, q] of Object.entries(h.items || {})) { const f = list.find(i => i.name === name); if (f && q > 0) items.push({ name, qty: q, price: fPrice(f), ask: askPrice(f) }); }
  if (!items.length) return null;
  const fee = toCents(x.fee) ?? 0n;
  return { box, items, fee, ask: [...(box.ask ? [box.label] : []), ...items.filter(i => i.ask).map(i => i.name)], total: box.price + items.reduce((a, i) => a + i.price * BigInt(i.qty), 0n) + fee };
}
const hamperText = parts => parts.items.map(i => `${i.qty > 1 ? i.qty + " × " : ""}${i.name}`).join(", ");
// One basket line: the product, the chosen size (if it has sizes), the name to show and the price (after any bulk discount).
function lineFor(key, qty) {
  if (!(qty > 0)) return null;
  if (key.startsWith("hamper#")) {
    const parts = hamperParts(hampers[key]);
    return parts ? { key, p: parts.box.p, size: "", hamper: parts, label: `Custom hamper: ${parts.box.label} with ${hamperText(parts)}`, price: parts.total, base: parts.total, off: 0, qty } : null;
  }
  const [uid, size] = splitKey(key), b = baseFor(uid, size);
  if (!b) return null;
  const off = bulkOff(b.p, pieces(uid));
  return { key, ...b, base: b.price, price: offPrice(b.price, off), off, qty };
}
function lines() {
  return Object.entries(basket).map(([k, qty]) => lineFor(k, qty)).filter(Boolean);
}
// withDelivery: the checkout's totals, with delivery and any gift wrap.
function totals(withDelivery = false) {
  const ls = lines();
  const sub = ls.reduce((a, l) => a + l.price * BigInt(l.qty), 0n);
  const saved = ls.reduce((a, l) => a + (l.base - l.price) * BigInt(l.qty), 0n);
  const wrap = withDelivery && gift.on && gift.wrap && giftFee() !== null ? giftFee() : 0n;
  const tax = taxCents(sub + wrap, catalog.tax_rate || "0");
  const fee = withDelivery && delivering() ? (deliveryFee() ?? 0n) : 0n; // delivery isn't taxed
  return { sub, saved, wrap, tax, fee, total: sub + wrap + tax + fee };
}
function setQty(uid, qty) {
  if (qty > (basket[uid] || 0)) visitSeen("cart");
  if (qty <= 0) { delete basket[uid]; if (hampers[uid]) { delete hampers[uid]; saveHampers(); } } else basket[uid] = Math.min(qty, 999);
  saveBasket(); renderProducts(); renderCount();
  if (!$("#drawer").hidden && view === "basket") renderBasket();
  if (!$("#drawer").hidden && view === "product") renderProduct();
}

/* ------------------------------------------------------------ catalogue */
// The last price list is kept on this device, so a returning visitor sees the shop at once while the
// latest one loads. The page is only redrawn if something changed.
const CATALOG_KEY = "shopweb.catalog.v1";
// "LAMAT BOXES AND DECOR" -> "Lamat Boxes and Decor": capitals get cut off on phones and read as shouting.
const niceName = n => { n = String(n || "").trim(); if (!n || n !== n.toUpperCase() || !/[A-Z]/.test(n)) return n;
  return n.toLowerCase().replace(/\S+/g, (w, i) => i && /^(and|of|the|for|in|at)$/.test(w) ? w : w[0].toUpperCase() + w.slice(1)); };
// "Wine Paper bag" -> "Wine Paper Bag", and a bag named only by its paper size says what it is: "Customized A4 Paper Bag". Must match tidyName() in worker.js.
const tidyName = (n, cat) => { n = String(n || "").trim().replace(/\s+/g, " ").replace(/ ([a-z])(?=[a-z]*)/g, (m, c, i, s) => /^ (and|of|the|for|in|with|or|to)\b/.test(s.slice(i)) ? m : " " + c.toUpperCase());
  return /\bA\d$/.test(n) && /^paper bags?$/i.test(cat || "") ? n + " Paper Bag" : n; };
// Offline mode: sw.js keeps the shop's pages on the phone, and this saved price list lets customers browse with no
// internet. Saved prices are never shown as current without a note (netNote), and checkout re-checks them online first.
const CATALOG_AT_KEY = "shopweb.catalogAt.v1"; // when the saved price list was last fetched
let priceState = "loading"; // "fresh" once the latest list loaded, "stale" while only the saved copy could be shown
let priceVersion = 0;       // goes up each time newer prices replace the ones on screen
let lastCatalogText = null;
async function loadCatalog(again = false) {
  let cached = null;
  if (!DEMO) try { cached = localStorage.getItem(CATALOG_KEY); if (cached && !again) showCatalog(JSON.parse(cached), true); } catch (e) { cached = null; }
  if (!again) lastCatalogText = cached;
  let fresh;
  try { fresh = DEMO ? DEMO_CATALOG : await call("rest/v1/rpc/shop_catalog"); }
  catch (e) {
    if (lastCatalogText) { priceState = "stale"; netNote(); return false; } // keep showing the saved copy, with a note
    netNote();
    if (again) return false;
    const off = !navigator.onLine;
    $("#products").innerHTML = `<div class="empty"><h3>${off ? "You're offline" : "We couldn't load the products"}</h3><p class="muted">${off
      ? "Connect to the internet once to load the shop. After that it opens on this phone even without internet." : esc(e.message)}</p>
      <button class="btn" style="max-width:220px" onclick="location.reload()">Try again</button></div>`;
    return false;
  }
  priceState = "fresh";
  const text = JSON.stringify(fresh);
  if (!DEMO) try { localStorage.setItem(CATALOG_KEY, text); localStorage.setItem(CATALOG_AT_KEY, String(Date.now())); } catch (e) { /* storage full: fine */ }
  const changed = text !== lastCatalogText;
  lastCatalogText = text;
  if (changed) { priceVersion++; showCatalog(fresh, false); }
  netNote();
  return changed ? "changed" : true;
}
// "today at 09:40", "yesterday at 18:05" or "on 3 Dec": when the saved prices were last checked.
function savedWhen() {
  const at = Number(localStorage.getItem(CATALOG_AT_KEY) || 0);
  if (!at) return "";
  const d = new Date(at), day = x => new Date(x).toDateString(), time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (day(at) === day(Date.now())) return `today at ${time}`;
  if (day(at) === day(Date.now() - 864e5)) return `yesterday at ${time}`;
  return `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}
// The words for the offline note, or "" when the shop is online with the latest prices.
function netNoteText() {
  if (DEMO) return "";
  const off = !navigator.onLine, stale = priceState === "stale" || (off && priceState !== "fresh");
  if (!off && !stale) return "";
  const when = savedWhen();
  return `${off ? "You're offline." : "We couldn't reach the shop just now."} `
    + (stale || off ? `Prices were last checked ${when || "on your last visit"} and may have changed. ` : "")
    + (off ? "You can still browse and fill your cart, and place your order once you're back online." : "We'll check them again before you order.");
}
function netNote() {
  const text = netNoteText();
  let el = $("#netnote");
  if (!el && text) {
    el = document.createElement("div"); el.id = "netnote"; el.className = "netnote"; el.setAttribute("role", "status");
    $("header.top").append(el);
  }
  if (el) { el.hidden = !text; el.innerHTML = text ? `<div class="wrap">${esc(text)}</div>` : ""; }
  document.querySelectorAll("[data-netnote]").forEach(n => { n.hidden = !text; n.textContent = text; });
}
function showCatalog(data, fromCache) {
  try {
    catalog = data;
    catalog.shop_name = niceName(catalog.shop_name);
    catalog.products = (catalog.products || []).filter(p => toCents(p.price) !== null);
    // "boxes", "Boxes", "Paper bag" and "Paper Bags" are one category: show it once, in the plural, like "Paper bags"
    const catKey = c => String(c || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/(es|s)$/, "");
    const catName = {}, score = c => (/s$/i.test(c) ? 2 : 0) + (/^[A-Z]/.test(c) ? 1 : 0);
    for (const p of catalog.products) { const c = String(p.category || "").trim().replace(/\s+/g, " "), k = catKey(c); if (k && (!catName[k] || score(c) > score(catName[k]))) catName[k] = c; }
    const tidy = c => { c = c.replace(/^./, x => x.toUpperCase()); return c === c.toUpperCase() ? c : c[0] + c.slice(1).replace(/ [A-Z](?=[a-z])/g, x => x.toLowerCase()); };
    for (const p of catalog.products) { p.category = catName[catKey(p.category)] ? tidy(catName[catKey(p.category)]) : ""; p.name = tidyName(p.name, p.category); }
  } catch (e) { return; }
  if (!location.pathname.startsWith("/p/")) document.title = homeTitle(); // a product page keeps the title the server gave it
  $("#shop-name").textContent = catalog.shop_name;
  $("#foot-name").textContent = catalog.shop_name;
  if (!fromCache) { // only the latest list decides what is sold out or gone
    for (const k of Object.keys(basket)) if (!lineFor(k, 1)) delete basket[k];
    saveBasket();
  }
  renderHero(); renderPromos(); renderHamperCta(); renderWishCount(); renderBookings(); renderAbout(); renderChips(); renderDeals(); renderFooter(); renderProducts(); renderCount();
}
// In the Christmas weeks the hampers come first, everywhere the categories are listed.
const categories = () => { const l = [...new Set(catalog.products.map(p => p.category).filter(Boolean))]; return xmasOn() ? l.sort((a, b) => /hamper/i.test(b) - /hamper/i.test(a)) : l; };
// "1 box, small" -> "Small", "1 bag, A4 size" -> "A4 size", "1 hamper" -> "": what is worth showing beside a price.
const sizeText = s => { const t = String(s || "").replace(/^1\s+(box|bag|hamper|package)\b[\s,]*/i, "").trim(); return t && t[0].toUpperCase() + t.slice(1); };
function showCategory(c) {
  filter.category = c; renderChips(); renderProducts();
  const top = $("#products").getBoundingClientRect().top + scrollY - ($("header.top").offsetHeight + 12);
  window.scrollTo({ top, behavior: "smooth" });
}
function renderChips() {
  const cats = categories();
  $("#catnav").innerHTML = [["", "All products"], ...cats.map(c => [c, c])].map(([c, t]) =>
      `<button data-c="${esc(c)}" class="${c === filter.category ? "on" : ""}">${esc(t)}</button>`).join("")
    + (bookTypes().length ? `<a href="#bookings" class="nav-book">Decor &amp; picnics</a>` : "")
    + ((catalog.promos || []).length ? `<a href="#promos">Offers</a>` : "");
  $("#catnav").querySelectorAll("button").forEach(b => (b.onclick = () => showCategory(b.dataset.c)));
  // shop by category: one photo per category
  const tiles = cats.map(c => { const ps = catalog.products.filter(p => p.category === c); return { c, n: ps.length, p: ps.find(p => photoUrl(p.image)) || ps[0] }; });
  $("#cats").hidden = tiles.length < 2;
  $("#cats").innerHTML = `<h2 class="sec-title">Shop by category</h2><div class="cat-row">${tiles.map(t => `<button class="cat-tile${t.c === filter.category ? " on" : ""}" data-c="${esc(t.c)}">
      <span class="ct-ph">${photoUrl(t.p.image) ? `<img src="${esc(photoUrl(t.p.image))}" alt="" loading="lazy">` : iconFor(t.p.name, t.c)}</span><b>${esc(t.c)}</b><small>${t.n} item${t.n === 1 ? "" : "s"}</small></button>`).join("")}
    ${bookTypes().length ? `<a class="cat-tile" href="#bookings"><span class="ct-ph ct-book"><img src="${esc(setupImg(bookTypes().find(t => /decor/i.test(t.group || "")) || bookTypes()[0]))}" alt="" loading="lazy"></span><b>Decor &amp; picnics</b><small>${bookTypes().length} setups</small></a>` : ""}</div>`;
  $("#cats").querySelectorAll("button[data-c]").forEach(b => (b.onclick = () => showCategory(b.dataset.c)));
  // footer shop links
  $("#foot-shop").innerHTML = cats.map(c => `<li><button data-c="${esc(c)}">${esc(c)}</button></li>`).join("");
  $("#foot-shop").querySelectorAll("button").forEach(b => (b.onclick = () => showCategory(b.dataset.c)));
}
// Side tiles next to the main banner: a featured category and the bookings.
// The two side tiles take turns: "Featured" goes through the product categories that have photos, and "New"
// goes through the decor and picnic setups, changing every few seconds (paused while the mouse is over them).
let dealTimer = null, dealTurn = 0;
function renderDeals() {
  const cats = categories();
  const priceFrom = ps => money(ps.reduce((m, p) => minPrice(p) < m ? minPrice(p) : m, minPrice(ps[0])));
  const catTiles = cats.map(c => ({ c, ps: catalog.products.filter(p => p.category === c) })).filter(x => x.ps.some(p => photoUrl(p.image)))
    .map(x => { const withPh = x.ps.filter(p => photoUrl(p.image)); return { eyebrow: "Featured", title: x.c, sub: `From ${priceFrom(x.ps)}`, cta: "Shop now", imgs: withPh.map(p => photoUrl(p.image)), cat: x.c }; });
  const setupTiles = bookTypes().map((t, i) => ({ eyebrow: "New", title: t.name, sub: `${t.from ? "From " : ""}${money(toCents(t.price))}`, cta: "Book this setup", imgs: [setupImg(t)], book: i }));
  const slots = [];
  if (catTiles.length) slots.push({ tone: "gold", list: catTiles });
  if (setupTiles.length) slots.push({ tone: "pink", list: setupTiles });
  else if (catTiles.length > 1) slots.push({ tone: "pink", list: catTiles.slice(1).concat(catTiles.slice(0, 1)).map(t => ({ ...t, eyebrow: "Popular" })) });
  const side = $("#deal-side");
  const tileHtml = (t, tone, n) => { const img = t.imgs[n % t.imgs.length];
    return `<a class="tile ${tone} turn" href="${t.book != null ? "#bookings" : "#products"}" ${t.cat ? `data-c="${esc(t.cat)}"` : ""} ${t.book != null ? `data-b="${t.book}"` : ""}>
      <span class="tl-tx"><small>${esc(t.eyebrow)}</small><b>${esc(t.title)}</b><span>${esc(t.sub)}</span><i>${esc(t.cta)} →</i></span>
      <span class="tl-ph"><img src="${esc(img)}" alt="" loading="lazy"></span></a>`; };
  const start = Math.floor(Math.random() * 1000);
  const draw = () => {
    side.innerHTML = slots.map((sl, k) => { const n = start + dealTurn + k; return tileHtml(sl.list[n % sl.list.length], sl.tone, Math.floor(n / sl.list.length)); }).join("");
    side.querySelectorAll("[data-c]").forEach(a => (a.onclick = e => { e.preventDefault(); showCategory(a.dataset.c); }));
    side.querySelectorAll("[data-b]").forEach(a => (a.onclick = e => { e.preventDefault(); openBooking(Number(a.dataset.b)); }));
    // load the next pictures early so the change is smooth
    slots.forEach((sl, k) => { const n = start + dealTurn + k + 1, t = sl.list[n % sl.list.length]; new Image().src = t.imgs[Math.floor(n / sl.list.length) % t.imgs.length]; });
  };
  draw();
  side.hidden = !slots.length;
  document.querySelector(".deals").classList.toggle("solo", !slots.length);
  clearInterval(dealTimer);
  if (slots.some(sl => sl.list.length > 1)) dealTimer = setInterval(() => {
    if (document.hidden || side.matches(":hover")) return;
    side.classList.add("out");
    setTimeout(() => { dealTurn++; draw(); side.classList.remove("out"); }, 350);
  }, 6000);
  if (deliveryOn()) $("#trust-del").textContent = "Delivery available";
}
/* Footer picture: the shop's own gift box and hamper photos. Keeps the drawing when there are none. */
function renderFootArt() {
  const el = $("#foot-art"); if (!el) return;
  const rank = p => /hamper|gift|package|set/i.test(`${p.name} ${p.category}`) ? 0 : /box/i.test(`${p.name} ${p.category}`) ? 1 : 9;
  const ps = (catalog.products || []).filter(p => photoUrl(p.image) && rank(p) < 9 && !/shredded|filler/i.test(p.name))
    .sort((x, y) => rank(x) - rank(y)).slice(0, 3);
  if (!ps.length) return;
  const drawing = el.dataset.drawing || (el.dataset.drawing = el.innerHTML);
  el.classList.add("photos", `n${ps.length}`);
  el.innerHTML = ps.map((p, i) => `<button type="button" class="fa-ph fa-${i}" data-uid="${esc(p.uid)}" aria-label="${esc(p.name)}"><img src="${esc(photoUrl(p.image))}" alt="${esc(p.name)}" loading="lazy"><span>${esc(p.name)}</span></button>`).join("");
  el.querySelectorAll("button").forEach(b => (b.onclick = () => openProduct(b.dataset.uid)));
  el.querySelectorAll("img").forEach(i => (i.onerror = () => {   // a photo that won't load: drop it, and go back to the drawing if none are left
    i.closest("button").remove();
    if (!el.querySelector("img")) { el.className = "fb-art"; el.innerHTML = drawing; }
  }));
}
function renderFooter() {
  const c = contact(), map = safeLink(c.map);
  // Ways to reach the shop as a row of icons; each says what it is to screen readers and on long-press.
  const ico = (k, href, label, out) => `<a class="fc-ico fc-${k}" href="${esc(href)}" aria-label="${esc(label)}" title="${esc(label)}"${out ? ' target="_blank" rel="noopener"' : ""}>${FC_ICONS[k]}</a>`;
  const icons = [c.phone ? ico("call", `tel:${c.phone}`, `Call ${c.phone}`) : "",
    waNumber() ? ico("wa", `https://wa.me/${waNumber()}`, "WhatsApp us", true) : "",
    ico("mail", `mailto:${shopEmail()}`, `Email ${shopEmail()}`),
    map ? ico("pin", map, "Get directions to the shop", true) : ""].join("");
  $("#foot-contact").innerHTML = `<li class="fc-icons">${icons}</li>`
    + (c.address ? `<li class="fc-where"><b>Where to find us</b>${esc(c.address)}</li>` : "")
    + (c.hours ? `<li class="fc-where"><b>Opening hours</b>${esc(c.hours)}</li>` : "");
  renderFootArt();
  const tel = c.phone ? String(c.phone).replace(/[^\d+]/g, "") : "";
  document.querySelectorAll("[data-support]").forEach(el => {
    el.innerHTML = [tel ? `<a class="sup-call" href="tel:${esc(tel)}" aria-label="Call us"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 3.5h2.6l1.4 4-2 1.6a11 11 0 0 0 6.3 6.3l1.6-2 4 1.4v2.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2.1-2.2z" fill="currentColor"/></svg><span>Call us</span></a>` : "",
      waNumber() ? `<a class="sup-wa" href="https://wa.me/${waNumber()}" target="_blank" rel="noopener" aria-label="WhatsApp us"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3zm4.6 12.6c-.2.6-1.2 1.1-1.7 1.2-.4 0-1 .1-3.1-.8-2.6-1.1-4.2-3.8-4.3-4-.1-.2-1-1.4-1-2.6s.6-1.8.9-2.1c.2-.2.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 1.9c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1.1c.2-.3.4-.2.6-.1l1.8.9c.3.1.4.2.5.3.1.2.1.8-.1 1.4z" fill="currentColor"/></svg><span>WhatsApp us</span></a>` : ""].join("");
    el.hidden = !el.innerHTML;
  });
  shopData();
}
// Shop details for Google (name, logo, phone, address, hours, social pages), so search and Maps show the shop properly.
function shopData() {
  const c = contact(), soc = socials(), url = SITE + "/";
  const same = [soc.tiktok && `https://www.tiktok.com/@${String(soc.tiktok).replace(/^@/, "")}`, soc.instagram && socialUrl("instagram", soc.instagram),
    soc.facebook && socialUrl("facebook", soc.facebook)].filter(Boolean);
  const ld = { "@context": "https://schema.org", "@type": "Store", "@id": url + "#shop", name: catalog.shop_name || "Lamat Boxes and Decor", url,
    logo: url + "icon-192.png", image: url + "img/share.jpg", priceRange: "GHS", currenciesAccepted: "GHS", paymentAccepted: "Cash, Mobile Money, Card",
    description: "Gift boxes, paper bags, packaging, hampers and decor setups in Tema and Accra, with custom branded packaging for businesses.",
    ...(c.phone ? { telephone: "+" + intlPhone(c.phone) } : {}), ...(same.length ? { sameAs: same } : {}),
    address: { "@type": "PostalAddress", streetAddress: c.address || SHOP_ADDRESS, addressLocality: "Tema", addressRegion: "Greater Accra", addressCountry: "GH" },
    areaServed: [{ "@type": "City", name: "Tema" }, { "@type": "City", name: "Accra" }],
    ...(c.hours ? { openingHours: c.hours } : {}), ...(safeLink(c.map) ? { hasMap: safeLink(c.map) } : {}) };
  let el = document.getElementById("shop-ld");
  if (!el) { el = document.createElement("script"); el.type = "application/ld+json"; el.id = "shop-ld"; document.head.append(el); }
  el.textContent = JSON.stringify(ld).replace(/</g, "\\u003c");
}
/* ------------------------------------------------------------ promotions */
// Flyers and videos the owner adds in the staff app. Files must come from the shop's promos storage;
// videos can also be YouTube links.
const promoFile = u => typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "";
function youTubeId(u) {
  const m = String(u || "").match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}
const safeLink = u => /^https:\/\/[^\s"'<>]+$/i.test(String(u || "")) ? u : "";
const SOUND_IC = on => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/>${on ? `<path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>` : `<path d="M16 9.5l5 5M21 9.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`}</svg>`;
function promoMedia(p) {
  if (p.type === "image" && promoFile(p.url)) return `<a href="${esc(promoFile(p.url))}" target="_blank" rel="noopener"><img src="${esc(promoFile(p.url))}" alt="${esc(p.title || "Promotion")}" loading="lazy"></a>`;
  // Videos play by themselves, muted (phones and browsers only allow sound after a tap), and loop.
  if (p.type === "video" && promoFile(p.url)) return `<video data-src="${esc(promoFile(p.url))}" muted loop playsinline preload="none"></video>
    <button class="pm-sound" type="button" aria-label="Turn sound on">${SOUND_IC(false)}<span>Tap for sound</span></button>`;
  if (p.type === "youtube" && youTubeId(p.url)) { const id = youTubeId(p.url);
    return `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&loop=1&playlist=${id}&playsinline=1&rel=0&modestbranding=1" title="${esc(p.title || "Video")}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`; }
  return "";
}
const SOCIAL_ICONS = {"whatsapp": "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z", "tiktok": "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z", "instagram": "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077", "facebook": "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z", "snapchat": "M12.206.793c.99 0 4.347.276 5.93 3.821.529 1.193.403 3.219.299 4.847l-.003.06c-.012.18-.022.345-.03.51.075.045.203.09.401.09.3-.016.659-.12 1.033-.301.165-.088.344-.104.464-.104.182 0 .359.029.509.09.45.149.734.479.734.838.015.449-.39.839-1.213 1.168-.089.029-.209.075-.344.119-.45.135-1.139.36-1.333.81-.09.224-.061.524.12.868l.015.015c.06.136 1.526 3.475 4.791 4.014.255.044.435.27.42.509 0 .075-.015.149-.045.225-.24.569-1.273.988-3.146 1.271-.059.091-.12.375-.164.57-.029.179-.074.36-.134.553-.076.271-.27.405-.555.405h-.03c-.135 0-.313-.031-.538-.074-.36-.075-.765-.135-1.273-.135-.3 0-.599.015-.913.074-.6.104-1.123.464-1.723.884-.853.599-1.826 1.288-3.294 1.288-.06 0-.119-.015-.18-.015h-.149c-1.468 0-2.427-.675-3.279-1.288-.599-.42-1.107-.779-1.707-.884-.314-.045-.629-.074-.928-.074-.54 0-.958.089-1.272.149-.211.043-.391.074-.54.074-.374 0-.523-.224-.583-.42-.061-.192-.09-.389-.135-.567-.046-.181-.105-.494-.166-.57-1.918-.222-2.95-.642-3.189-1.226-.031-.063-.052-.15-.055-.225-.015-.243.165-.465.42-.509 3.264-.54 4.73-3.879 4.791-4.02l.016-.029c.18-.345.224-.645.119-.869-.195-.434-.884-.658-1.332-.809-.121-.029-.24-.074-.346-.119-1.107-.435-1.257-.93-1.197-1.273.09-.479.674-.793 1.168-.793.146 0 .27.029.383.074.42.194.789.3 1.104.3.234 0 .384-.06.465-.105l-.046-.569c-.098-1.626-.225-3.651.307-4.837C7.392 1.077 10.739.807 11.727.807l.419-.015h.06z", "x": "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"}; // Simple Icons, CC0
const SOCIAL_NAMES = { whatsapp: "WhatsApp", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", snapchat: "Snapchat", x: "X" };
// The owner types a handle (@lamat), a number (for WhatsApp) or a full link; turn each into the page's link.
function socialUrl(kind, v) {
  v = String(v || "").trim();
  if (!v) return "";
  if (/^https:\/\/\S+$/i.test(v)) return v;
  const h = encodeURIComponent(v.replace(/^@/, "").replace(/\s+/g, ""));
  if (!h) return "";
  return { whatsapp: `https://wa.me/${intlPhone(v)}`, tiktok: `https://www.tiktok.com/@${h}`, instagram: `https://www.instagram.com/${h}`,
    facebook: `https://www.facebook.com/${h}`, snapchat: `https://www.snapchat.com/add/${h}`, x: `https://x.com/${h}` }[kind] || "";
}
// The social pages saved in the staff app, with the shop's Instagram filled in if none is saved.
function socials() {
  const s = (catalog.about && catalog.about.social) || {};
  return { ...s, instagram: String(s.instagram || "").trim() || SHOP_INSTAGRAM };
}
function socialHtml() {
  const s = socials();
  return Object.keys(SOCIAL_NAMES).map(k => [k, socialUrl(k, s[k])]).filter(([, u]) => u)
    .map(([k, u]) => `<a class="soc soc-${k}" href="${esc(u)}" target="_blank" rel="noopener" aria-label="${SOCIAL_NAMES[k]}" title="${SOCIAL_NAMES[k]}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SOCIAL_ICONS[k]}"/></svg></a>`).join("");
}
function renderAbout() {
  const a = catalog.about || {}, social = socialHtml(), el = $("#about");
  $("#foot-social").innerHTML = social;
  const photo = typeof a.photo_url === "string" && (a.photo_url.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) || /^\/img\/[\w-]+\.(jpg|png|webp)$/.test(a.photo_url)) ? a.photo_url : "";
  const initials = String(a.ceo_name || "").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
  // Paragraphs of the founder's story, as typed in the staff app (a blank line starts a new one).
  const bio = String(a.ceo_bio || "").split(/\n\s*\n/).map(t => t.trim()).filter(Boolean).map(t => `<p class="ceo-bio">${esc(t)}</p>`).join("");
  // "Meet the founder" in the footer opens in place, in words, like "Why shop with us".
  const hasFounder = !!(a.ceo_name || a.ceo_line || bio);
  document.querySelectorAll("[data-aboutlink]").forEach(e => {
    e.closest("li").hidden = !hasFounder;
    const box = e.querySelector("[data-founder]");
    if (box) box.innerHTML = !hasFounder ? "" : `<div class="ff-who">${photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : initials ? `<span class="ff-mono" aria-hidden="true">${esc(initials)}</span>` : ""}
        <span>${a.ceo_name ? `<b>${esc(a.ceo_name)}</b>` : ""}${a.ceo_title ? `<small>${esc(a.ceo_title)}, ${esc(catalog.shop_name || "")}</small>` : ""}</span></div>
      ${a.ceo_line ? `<p class="ff-line">${esc(a.ceo_line)}</p>` : ""}${bio}`;
  });
  // The founder card and the "Follow us" links no longer sit on the home page: the footer has both
  // ("Meet the founder" and the social icons), so this section stays hidden.
  el.hidden = true; el.innerHTML = "";
}
function renderPromos() {
  const list = (catalog.promos || []).map(p => ({ p, media: promoMedia(p) })).filter(x => x.media);
  const el = $("#promos");
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ""; return; }
  const tag = p => p.type === "image" ? "Offer" : "Watch";
  const one = list.length === 1;
  el.innerHTML = `<div class="pr-head"><div><span class="pr-eyebrow">This season at Lamat</span><h2>Offers &amp; news</h2></div>
      ${one ? "" : `<span class="pr-ctl"><button class="row-nav" data-pdir="-1" aria-label="Previous">‹</button><button class="row-nav" data-pdir="1" aria-label="Next">›</button></span>`}</div>
    <div class="promo-row${one ? " one" : ""}">${list.map(({ p, media }) => { const img = p.type === "image" && promoFile(p.url); return `<article class="promo ${p.type === "image" ? "is-flyer" : "is-video"}">
      <div class="pm">${img ? `<span class="pm-bg" style="background-image:url('${esc(img)}')"></span>` : ""}${media}<span class="pr-tag">${tag(p)}</span></div>
      <div class="pb">${p.title ? `<h3>${esc(p.title)}</h3>` : `<h3>${p.type === "image" ? "Special offer" : "From our studio"}</h3>`}${p.text ? `<p>${esc(p.text)}</p>` : ""}
        <div class="pr-act">${safeLink(p.link) ? `<a class="pr-cta" href="${esc(safeLink(p.link))}" target="_blank" rel="noopener">Learn more →</a>` : `<a class="pr-cta" href="#products">Shop now →</a>`}
        ${waNumber() ? `<a class="pr-ask" href="${esc(waLink(`Hello, I'd like to know more about your offer${p.title ? `: ${p.title}` : ""}.`))}" target="_blank" rel="noopener">${WA_ICON()}Ask about this</a>` : ""}</div></div></article>`; }).join("")}</div>`;
  el.querySelectorAll("[data-pdir]").forEach(b => (b.onclick = () => { const r = el.querySelector(".promo-row"); r.scrollBy({ left: Number(b.dataset.pdir) * r.clientWidth * .8, behavior: "smooth" }); }));
  // Play each video while it is on screen and pause it when it scrolls away; a tap turns the sound on or off.
  const vids = [...el.querySelectorAll("video")];
  // Videos are a few MB each, so one is only fetched once a visitor scrolls near it.
  const fetchVid = v => { if (!v.getAttribute("src")) { v.src = v.dataset.src; v.preload = "metadata"; } };
  vids.forEach(v => (v.muted = true));
  if ("IntersectionObserver" in window) {
    const near = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { fetchVid(e.target); near.unobserve(e.target); } }), { rootMargin: "300px 0px" });
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { fetchVid(e.target); e.target.play().catch(() => {}); } else e.target.pause(); }), { threshold: .35 });
    vids.forEach(v => { near.observe(v); io.observe(v); });
  } else vids.forEach(v => { fetchVid(v); v.play().catch(() => {}); });
  el.querySelectorAll(".pm-sound").forEach(b => (b.onclick = e => {
    e.preventDefault();
    const v = b.parentNode.querySelector("video"); if (!v) return;
    v.muted = !v.muted; if (!v.muted) { vids.forEach(o => { if (o !== v) o.muted = true; }); v.play().catch(() => {}); }
    el.querySelectorAll(".pm-sound").forEach(x => { const m = x.parentNode.querySelector("video").muted; x.innerHTML = `${SOUND_IC(!m)}<span>${m ? "Tap for sound" : "Sound on"}</span>`; x.classList.toggle("on", !m); });
  }));
  el.querySelectorAll("video").forEach(v => (v.onclick = () => v.parentNode.querySelector(".pm-sound")?.click()));
}

// Product photos come from the shop's own storage; anything else is ignored.
// A product photo: one the staff app uploaded, or one kept with the website itself under /img/products/.
const SITE_PHOTO = /^https:\/\/lamatboxesanddecor\.com\/img\/products\/[\w-]+\.(jpg|webp)$/;
function photoUrl(u) {
  return typeof u === "string" && (u.startsWith(`${ONLINE_URL}/storage/v1/object/public/product-images/`) || SITE_PHOTO.test(u)) ? u : "";
}
// Hamper baskets and items may also use a photo the owner uploaded in the staff app (the shop's promos storage).
const hPhoto = u => photoUrl(u) || (typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "");
function card(p) {
  const qty = basket[p.uid] || 0;
  const sizes = sizesOf(p);
  const sizedQty = sizes.reduce((a, s) => a + (basket[keyOf(p.uid, s.name)] || 0), 0);
  const tone = [...new Set(catalog.products.map(x => x.category || ""))].indexOf(p.category || "") % 2 ? "p" : "b";
  const img = photoUrl(p.image), inBasket = sizes.length ? sizedQty : qty;
  const plus = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;
  const tiers = bulkTiers(p);
  return `<div class="card${inBasket ? " picked" : ""}" data-uid="${esc(p.uid)}">${wishBtn(p)}<a class="thumb ${tone}${img ? " has-photo" : ""}" href="${productPath(p)}" data-open="${esc(p.uid)}" aria-label="${esc(p.name)}">${img ? `<img src="${esc(img)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="300" height="300" onerror="this.parentNode.classList.remove('has-photo');this.remove()">` : ""}${iconFor(p.name, p.category)}
      ${sizes.length > 1 ? `<span class="badge">${sizes.length} ${optWord(p)}s</span>` : ""}${inBasket ? `<span class="badge in">${inBasket} in cart</span>` : ""}</a>
    <div class="cbody"><a class="name" href="${productPath(p)}" data-open="${esc(p.uid)}">${esc(p.name)}</a>${rateLine(p.uid, true)}${insideOf(p).length ? `<a class="inside-hint" href="${productPath(p)}" data-open="${esc(p.uid)}">${insideOf(p).length} items inside · see list</a>` : ""}${tiers.length ? `<div class="bulk-hint">Buy ${tiers[0].min}+, save ${tiers[0].off}%</div>` : ""}
    ${sizes.length ? `<div class="price">${pricesDiffer(sizes) ? "<small>from</small> " : ""}${money(sizes.reduce((m, s) => toCents(s.price) < m ? toCents(s.price) : m, toCents(sizes[0].price)))}</div>
      ${sizes.length > 1 ? `<select class="size" data-size="${esc(p.uid)}" aria-label="${optWord(p) === "option" ? "Option" : "Size"} for ${esc(p.name)}">${sizes.map(s => `<option value="${esc(s.name)}">${esc(s.name)}${pricesDiffer(sizes) ? ` · ${money(toCents(s.price))}` : ""}</option>`).join("")}</select>`
        : `<select class="size" data-size="${esc(p.uid)}" hidden aria-hidden="true"><option value="${esc(sizes[0].name)}">${esc(sizes[0].name)}</option></select>${sizeText(sizes[0].name) ? `<div class="one-size">${esc(sizeText(sizes[0].name))}</div>` : ""}`}
      <button class="add" data-add="${esc(p.uid)}">${plus}Add to cart</button>`
    : `<div class="price">${money(toCents(p.price))}</div>
    ${qty ? `<div class="stepper"><button data-m="${esc(p.uid)}" aria-label="One less">−</button><span>${qty}</span><button data-p="${esc(p.uid)}" aria-label="One more">+</button></div>`
          : `<button class="add" data-p="${esc(p.uid)}">${plus}Add to cart</button>`}`}</div></div>`;
}
// A short row on a computer ends with an invitation to have the boxes or bags branded, instead of empty space.
const brandCard = g => `<a class="row-brand" href="#quote" data-quote><span class="qc-kick">For businesses &amp; events</span><b>Your logo on our ${esc(g.toLowerCase())}</b><span>Tell us how many and by when. We'll send a price and a mock-up.</span><i>Get a quote →</i></a>`;
function renderProducts() {
  const q = filter.search.toLowerCase();
  const list = catalog.products.filter(p => (!filter.category || p.category === filter.category) && productMatches(p, filter.search));
  if (!catalog.products.length) {
    $("#products").innerHTML = `<div class="empty"><h3>No products yet</h3><p class="muted">Please check back soon.</p></div>`; return;
  }
  if (!list.length) { $("#products").innerHTML = `<div class="empty"><p class="muted">Nothing matches “${esc(filter.search)}”.</p></div>`; return; }
  const groups = {};
  for (const p of list) (groups[p.category || "Other"] ||= []).push(p);
  const order = categories(), names = Object.keys(groups).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const rows = !filter.category && !filter.search.trim() && names.length > 1;
  const keep = {}; // keep each row's scroll position when the page redraws
  $("#products").querySelectorAll(".row-scroll").forEach(r => (keep[r.dataset.row] = r.scrollLeft));
  const n = k => `${k} ${k === 1 ? "item" : "items"}`;
  $("#products").innerHTML = rows
    ? names.map(g => `<section class="prow"><div class="row-head"><h2 class="cat-title">${esc(g)}<small>${n(groups[g].length)}</small></h2>
        <span class="row-ctl"><button class="row-nav" data-dir="-1" aria-label="Scroll left">‹</button><button class="row-nav" data-dir="1" aria-label="Scroll right">›</button><button class="see-all" data-see="${esc(g)}">See all</button></span></div>
        <div class="row-scroll" data-row="${esc(g)}"><div class="grid rowgrid" style="--n:${groups[g].length}">${groups[g].map(card).join("")}${groups[g].length < 5 && /box|bag/i.test(g) ? brandCard(g) : ""}</div></div></section>`).join("")
    : `<div class="row-head list-head"><h2 class="cat-title">${filter.search.trim() ? `Results for “${esc(filter.search.trim())}”` : esc(filter.category || "All products")}<small>${n(list.length)}</small></h2>
        ${filter.category || filter.search.trim() ? `<button class="see-all" id="all-back">‹ All products</button>` : ""}</div><div class="grid">${list.map(card).join("")}</div>`;
  $("#products").querySelectorAll(".row-scroll").forEach(r => { if (keep[r.dataset.row]) r.scrollLeft = keep[r.dataset.row]; });
  $("#products").querySelectorAll("[data-see]").forEach(b => (b.onclick = () => showCategory(b.dataset.see)));
  $("#products").querySelectorAll(".prow").forEach(r => { const s = r.querySelector(".row-scroll"); if (s.scrollWidth <= s.clientWidth + 8) r.querySelectorAll(".row-nav").forEach(b => b.remove()); }); // no arrows on a row that already fits
  wireOpen($("#products")); wireWish($("#products"));
  $("#products").querySelectorAll(".row-nav").forEach(b => (b.onclick = () => { const r = b.closest(".prow").querySelector(".row-scroll"); r.scrollBy({ left: Number(b.dataset.dir) * r.clientWidth * .85, behavior: "smooth" }); }));
  if ($("#all-back")) $("#all-back").onclick = () => { if (filter.search) { $("#search").value = ""; filter.search = ""; } showCategory(""); };
  $("#products").querySelectorAll("[data-p]").forEach(b => (b.onclick = () => {
    const first = !basket[b.dataset.p];
    setQty(b.dataset.p, (basket[b.dataset.p] || 0) + 1);
    if (first) { toast("Added to your cart"); bump(); }
  }));
  $("#products").querySelectorAll("[data-m]").forEach(b => (b.onclick = () => setQty(b.dataset.m, (basket[b.dataset.m] || 0) - 1)));
  $("#products").querySelectorAll("[data-size]").forEach(sel => { if (chosenSize[sel.dataset.size]) sel.value = chosenSize[sel.dataset.size]; sel.onchange = () => (chosenSize[sel.dataset.size] = sel.value); });
  $("#products").querySelectorAll("[data-add]").forEach(b => (b.onclick = () => {
    const uid = b.dataset.add, size = b.parentNode.querySelector("[data-size]").value;
    chosenSize[uid] = size;
    const k = keyOf(uid, size);
    setQty(k, (basket[k] || 0) + 1);
    toast(`${(product(uid) || {}).name || "Item"} added to your cart`); bump();
  }));
}
function renderCount() {
  const n = lines().reduce((a, l) => a + l.qty, 0);
  $("#count").textContent = n;
  $("#cart-sum").textContent = money(totals().total);
  $("#open-basket").classList.toggle("has", n > 0);
  $("#open-basket").setAttribute("aria-label", n ? `Open cart, ${n} item${n === 1 ? "" : "s"}, ${money(totals().total)}` : "Open cart, empty");
}
function bump() { const b = $("#open-basket"); b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump"); }

/* ------------------------------------------------------------ basket & checkout */
let view = "basket";
function openPanel(v) { if (v === "checkout") visitSeen("checkout"); view = v; $(".panel").classList.toggle("wide", v === "checkout"); $("#drawer").classList.toggle("page", v === "checkout"); $("#drawer").hidden = false; document.body.style.overflow = "hidden"; ({ basket: renderBasket, checkout: renderCheckout }[v] || (() => {}))(); }
function closePanel() {
  $("#drawer").hidden = true; document.body.style.overflow = "";
  if (location.pathname.startsWith("/p/")) {
    if (history.state && history.state.product) return history.back();
    history.replaceState(null, "", "/" + (DEMO ? "?demo" : "")); document.title = homeTitle();
  }
  if (params.has("order")) history.replaceState(null, "", location.pathname + (DEMO ? "?demo" : ""));
}
function totalsHtml(withDelivery = false) {
  const t = totals(withDelivery), rate = catalog.tax_rate || "0";
  const showDel = withDelivery && delivering() && dset().mode !== "rider";
  const delRow = showDel ? `<div><span>Delivery${deliveryArea && dset().mode === "areas" ? ` (${esc(deliveryArea)})` : ""}</span><span>${dset().mode === "areas" && deliveryFee() === null ? "Choose your area" : t.fee > 0n ? money(t.fee) : "Free"}</span></div>` : "";
  const fromRow = !withDelivery && dset().mode === "areas" && (dset().areas || []).length
    ? `<div class="del-from"><span>Delivery</span><span>from ${money((dset().areas || []).reduce((m, a) => { const c = toCents(a.fee); return c !== null && (m === null || c < m) ? c : m; }, null) ?? 0n)} by area, chosen at checkout</span></div>` : "";
  return `<div class="totals">${t.tax > 0n || showDel || t.wrap > 0n ? `<div><span>Subtotal</span><span>${money(t.sub)}</span></div>` : ""}${t.wrap > 0n ? `<div><span>Gift wrap</span><span>${money(t.wrap)}</span></div>` : ""}${t.tax > 0n ? `<div><span>Tax (${esc(rate)}%)</span><span>${money(t.tax)}</span></div>` : ""}${delRow}${fromRow}
    ${t.saved > 0n ? `<div class="saved"><span>Bulk savings (already taken off)</span><span>−${money(t.saved)}</span></div>` : ""}
    <div class="grand"><span>Total</span><span>${money(t.total)}</span></div>${askNote()}</div>`;
}
// Hamper items without a price yet: named under the total, paid when the customer collects or receives the order.
function askNote() {
  const names = [...new Set(lines().flatMap(l => (l.hamper && l.hamper.ask) || []))];
  return names.length ? `<p class="ask-note">Plus ${esc(nameList(names))} in your hamper: ${ASK_WORDS}, and you pay it when you collect or receive your order.</p>` : "";
}
const TROLLEY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 4h2.3l2.4 11.1c.15.7.77 1.2 1.48 1.2h8.9c.7 0 1.3-.47 1.47-1.15L21 8H6.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9.3" cy="19.6" r="1.5" fill="currentColor"/><circle cx="17" cy="19.6" r="1.5" fill="currentColor"/></svg>`;
function renderBasket() {
  const ls = lines(), n = ls.reduce((a, l) => a + l.qty, 0);
  $("#panel-title").textContent = n ? `Your cart (${n})` : "Your cart";
  if (!ls.length) {
    $("#panel-body").innerHTML = `<div class="empty cart-empty"><span class="ce-ic">${TROLLEY}</span><h3>Your cart is empty</h3><p class="muted">Add boxes, bags, hampers or supplies and they'll wait here.</p><button class="btn" data-close>Start shopping</button></div>`;
  } else {
    const bin = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12.2a1 1 0 0 0 1 .8h6a1 1 0 0 0 1-.8L17 7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    $("#panel-body").innerHTML = `<div class="cart-top"><span>${n} item${n === 1 ? "" : "s"}</span><button type="button" class="cart-clear" id="cart-clear">${bin}Clear cart</button></div>`
      + ls.map(l => { const img = photoUrl(l.p.image), nx = l.hamper ? null : bulkTiers(l.p).find(t => t.min > pieces(l.p.uid)); return `<div class="cline${l.hamper ? " hamper" : ""}">
        <span class="cl-ph">${l.hamper ? iconFor("hamper", "gift") : img ? `<img src="${esc(img)}" alt="" loading="lazy">` : iconFor(l.p.name, l.p.category)}</span>
        <div class="cl-tx"><b>${esc(l.hamper ? "Custom hamper" : l.p.name)}</b>${l.hamper ? `<small>${esc(l.hamper.box.label)}, with ${esc(hamperText(l.hamper))}${l.hamper.fee > 0n ? `, packed for ${money(l.hamper.fee)}` : ""}</small>${l.hamper.ask.length ? `<small class="ask-note">${esc(nameList(l.hamper.ask))}: ${ASK_WORDS}</small>` : ""}` : ""}${l.size && l.p && sizesOf(l.p).length > 1 ? `<small>${optWord(l.p) === "option" ? "Option" : "Size"}: ${esc(l.size)}</small>` : ""}<small>${money(l.price)} each${l.off ? ` <s>${money(l.base)}</s> <em class="bulk-on">Bulk ${l.off}% off</em>` : ""}</small>
          ${nx && pieces(l.p.uid) >= nx.min / 5 ? `<small class="bulk-nudge">Add ${nx.min - pieces(l.p.uid)} more to save ${nx.off}% on every piece</small>` : ""}
          <div class="cl-row"><div class="stepper"><button data-m="${esc(l.key)}" aria-label="One less">−</button><span>${l.qty}</span><button data-p="${esc(l.key)}" aria-label="One more">+</button></div>
          <button type="button" class="cl-rm" data-rm="${esc(l.key)}">Remove</button></div></div>
        <b class="cl-tot">${money(l.price * BigInt(l.qty))}</b></div>`; }).join("")
      + `<p class="net-inline" data-netnote${netNoteText() ? "" : " hidden"}>${esc(netNoteText())}</p>`
      + totalsHtml() + `<button class="btn" id="to-checkout">Checkout · ${money(totals().total)}</button>${waNumber() ? `<a class="btn wa" id="cart-wa" href="${esc(basketWhatsApp())}" target="_blank" rel="noopener">${WA_ICON()}Order on WhatsApp</a>` : ""}<button class="btn ghost" data-close>Keep shopping</button>`;
    $("#to-checkout").onclick = () => openPanel("checkout");
    if ($("#cart-wa")) $("#cart-wa").onclick = () => tellStaff({ kind: "cart", items: orderItems() });
    const clr = $("#cart-clear");
    clr.onclick = () => {
      if (!clr.classList.contains("sure")) { clr.classList.add("sure"); clr.innerHTML = `${bin}Tap again to empty the cart`; setTimeout(() => { if (clr.isConnected) { clr.classList.remove("sure"); clr.innerHTML = `${bin}Clear cart`; } }, 4000); return; }
      basket = {}; hampers = {}; saveBasket(); saveHampers(); renderProducts(); renderCount(); renderBasket(); toast("Your cart is empty");
    };
  }
  wirePanel();
  $("#panel-body").querySelectorAll("[data-p]").forEach(b => (b.onclick = () => setQty(b.dataset.p, basket[b.dataset.p] + 1)));
  $("#panel-body").querySelectorAll("[data-m]").forEach(b => (b.onclick = () => setQty(b.dataset.m, basket[b.dataset.m] - 1)));
  $("#panel-body").querySelectorAll("[data-rm]").forEach(b => (b.onclick = () => setQty(b.dataset.rm, 0)));
}
function renderCheckout() {
  if (!lines().length) return openPanel("basket");
  $("#panel-title").innerHTML = `<svg class="lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>Secure checkout`;
  payOptions(); // settle which payment choice applies before drawing
  const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  const ls = lines(), count = ls.reduce((n, l) => n + l.qty, 0), opts = payOptions();
  const rider = delivering() && dset().mode === "rider";
  const wideOpen = matchMedia("(min-width: 901px)").matches || ($("#co .co-sum") || {}).open;
  $("#panel-body").innerHTML = `<form id="co" class="co" novalidate><div class="co-main">
    <ol class="co-steps" aria-label="Checkout progress"><li class="ok">Cart</li><li class="on">Details</li><li>Confirmation</li></ol>


    <section class="co-sec"><h3><i>1</i>${deliveryOn() ? "Delivery or pickup" : "Pickup"}</h3>
      ${deliveryOn() ? `<div class="choice co-choice">
        <label><input type="radio" name="ff" value="pickup" ${fulfil === "pickup" ? "checked" : ""}><span><b>Pick up</b><small>Collect at the shop</small></span></label>
        <label><input type="radio" name="ff" value="delivery" ${fulfil === "delivery" ? "checked" : ""}><span><b>Delivery</b><small>${deliveryTag()}</small></span></label></div>` : ""}
      <p class="co-hint">${delivering() ? "We'll call you, then bring your order to you." : `Collect at <b>${esc(shopAddress())}</b>. We'll call you when your order is ready.${/^https:\/\//.test(contact().map || "") ? ` <a href="${esc(contact().map)}" target="_blank" rel="noopener">Get directions</a>` : ""}`}${rider ? " The delivery fee depends on where you are: we'll tell you when we call, and you pay it on delivery." : ""}</p>
      ${delivering() ? `${dset().mode === "areas" ? `<label for="ar">Delivery area</label><select id="ar" class="area"><option value="">Choose your area</option>${(dset().areas || []).map(a => `<option value="${esc(a.name)}" ${a.name === deliveryArea ? "selected" : ""}>${esc(a.name)} · ${money(toCents(a.fee))}</option>`).join("")}</select>` : ""}
      <label for="ad">Delivery address</label><textarea id="ad" maxlength="220" placeholder="Start typing your area or street">${esc(d.address)}</textarea>
      <label for="lm">Nearest landmark</label><input id="lm" maxlength="80" placeholder="e.g. Opposite the Shell filling station" value="${esc(d.landmark)}">` : ""}
    </section>

    <section class="co-sec"><h3><i>2</i>Your details</h3>
      <div class="co-two"><div><label for="nm">Full name</label><input id="nm" autocomplete="name" value="${esc(d.name)}"></div>
      <div><label for="ph">Phone number</label><input id="ph" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 000 0000" value="${esc(d.phone)}"></div></div>
      <label for="em">Email <small>${PAY_ONLINE_NOW() ? "(for your receipt)" : "(optional)"}</small></label><input id="em" type="email" autocomplete="email" value="${esc(d.email)}">
      <label for="nt">Note for the shop <small>(optional)</small></label><textarea id="nt" maxlength="300" placeholder="${delivering() ? "e.g. Call when you're outside" : "e.g. I'll pick up after 5pm"}"></textarea>
      <label class="gift-tg"><input type="checkbox" id="gf" ${gift.on ? "checked" : ""}><span class="gift-ic">${iconFor("gift", "gift")}</span><span><b>This is a gift</b><small>Add a message card${giftFee() !== null ? ` and gift wrap for ${money(giftFee())}` : ", free"}</small></span></label>
      ${gift.on ? `<div class="gift-box"><label for="gm">Message for the card <small>(free, up to 200 letters)</small></label><textarea id="gm" maxlength="200" placeholder="e.g. Happy birthday Ama! Love, Kofi">${esc(gift.msg)}</textarea>
        ${giftFee() !== null ? `<label class="gift-wrap"><input type="checkbox" id="gw" ${gift.wrap ? "checked" : ""}><span>Gift wrap it <b>+${money(giftFee())}</b><small>Wrapped in paper and ribbon, ready to give</small></span></label>` : ""}</div>` : ""}
    </section>

    <section class="co-sec"><h3><i>3</i>Payment</h3>
      ${opts.length > 1 ? `<div class="choice co-choice co-pay">${opts.map(([v, t, sm]) =>
        `<label><input type="radio" name="pc" value="${v}" ${payChoice === v ? "checked" : ""}><span><b>${t}</b><small>${sm}</small></span></label>`).join("")}</div>` : ""}
      ${PAY_MOMO_NOW() ? `<div class="momobox"><div>Send <b>${money(totals(true).total)}</b> by MoMo to</div>
        <div class="momonum">${esc(momoSet().number)}</div>
        <div>${esc(momoSet().name)}${momoSet().network ? ` · ${esc(momoSet().network)}` : ""}</div>
        <small>Use your name as the reference. Then take a screenshot of your MoMo confirmation message, showing the amount and the transaction ID, and add it below.${rider ? " The delivery fee is paid separately, on delivery." : ""}</small></div>
        <span class="shot-l">Screenshot of your MoMo payment</span>
        <label class="shot${momoShot ? " on" : ""}" for="shot">${momoShot ? `<img src="${momoShot.data}" alt="Your MoMo screenshot"><span><b>Screenshot added</b><small>Tap to change it</small></span>`
          : `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10.5" r="1.8" fill="currentColor"/><path d="M5 17l5-4.5 3 2.5 2.5-2 3.5 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><span><b>Add screenshot</b><small>It must show the amount and the transaction ID</small></span>`}</label>
        <input id="shot" type="file" accept="image/*" class="shot-in">
        <label for="sn">MoMo number you sent from <small>(if different from your phone)</small></label><input id="sn" type="tel" inputmode="tel">` : ""}
      ${PAYING_LATER() ? `<div class="howpay"><span>How will you pay${delivering() ? " on delivery" : " when you collect"}?</span><div class="choice three">${PAY_METHODS.map(([v, t]) =>
        `<label><input type="radio" name="pm" value="${v}" ${payMethod === v ? "checked" : ""}><span><b>${t}</b></span></label>`).join("")}</div></div>` : ""}
      ${PROMPT_NOW() ? `<div class="mprompt"><span class="mp-l">Your MoMo network</span><div class="choice three mnet">${NETWORKS.map(([v, t]) =>
        `<label><input type="radio" name="mn" value="${v}" ${promptNet === v ? "checked" : ""}><span><b>${t}</b></span></label>`).join("")}</div>
        <label for="mp">MoMo number <small>(the phone that gets the request)</small></label><input id="mp" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 000 0000" value="${esc(promptPhone || d.momo || d.phone || "")}">
        <p class="co-hint">We'll send a request for <b>${money(totals(true).total)}</b> to this phone. Approve it with your MoMo PIN and your order is paid.${rider ? " The delivery fee is paid separately, on delivery." : ""}</p></div>` : ""}
      ${PAY_ONLINE_NOW() ? `<p class="co-hint">${promptOn ? "Paystack's secure card form opens here on this page. We never see or keep your card details." : "Paystack's secure form opens here on this page, to pay with MoMo (MTN, Telecel, AirtelTigo) or card."}</p>` : ""}
    </section>

    <button class="btn ghost" type="button" id="back">‹ Back to cart</button></div>
    <aside class="co-side">    <details class="co-sum" ${wideOpen ? "open" : ""}><summary><span>Order summary <small>${count} item${count === 1 ? "" : "s"}</small></span><b>${money(totals(true).total)}</b></summary>
      <div class="co-items">${ls.map(l => `<div class="co-item"><span class="co-ic">${photoUrl(l.p.image) ? `<img src="${esc(photoUrl(l.p.image))}" alt="">` : iconFor(l.p.name, l.p.category)}<i>${l.qty}</i></span><span class="nm">${esc(l.label)}<small>${money(l.price)} each</small></span><b>${money(l.price * BigInt(l.qty))}</b></div>`).join("")}</div></details>
    <section class="co-sec co-totals">${totalsHtml(true)}</section>
    <div class="co-bar">
      <p class="net-inline" data-netnote${netNoteText() ? "" : " hidden"}>${esc(netNoteText())}</p>
      <div class="err" id="err"></div>
      <button class="btn" id="pay" type="submit">${payLabel()}</button>
      <div class="pay-note"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>${PAY_ONLINE_NOW() || PROMPT_NOW() ? "Secure payment through Paystack" : "Your details are only used for this order"}</div>
      <ul class="co-trust"><li>Packed with care in Ghana</li><li>We call to confirm every order</li><li>${deliveryOn() ? "Pickup or delivery" : "Pickup at the shop"}</li></ul>
      </div></aside></form>`;
  const shownPrices = priceVersion;
  if (PAY_ONLINE_NOW() && !DEMO) loadPaystack().catch(() => {}); // ready by the time they tap Pay
  $("#back").onclick = () => openPanel("basket");
  addressAssist($("#ad"));
  const rerender = change => {
    const keep = {}, pin = $("#ad") ? { pin: $("#ad").dataset.pin, pinFor: $("#ad").dataset.pinFor } : null;
    for (const k of ["nm", "ph", "em", "nt", "ad", "lm", "sn", "mp"]) if ($("#" + k)) keep[k] = $("#" + k).value;
    change(); renderCheckout();
    for (const [k, v] of Object.entries(keep)) if ($("#" + k)) $("#" + k).value = v;
    if (pin && pin.pin && $("#ad") && $("#ad").value === pin.pinFor) { Object.assign($("#ad").dataset, pin); $("#ad").dispatchEvent(new Event("pinrefresh")); }
  };
  $("#panel-body").querySelectorAll('input[name="pc"]').forEach(r => (r.onchange = () => rerender(() => (payChoice = r.value))));
  $("#panel-body").querySelectorAll('input[name="pm"]').forEach(r => (r.onchange = () => (payMethod = r.value)));
  if ($("#shot")) $("#shot").onchange = async () => {
    const f = $("#shot").files[0];
    if (!f) return;
    const err = $("#err");
    if (!/^image\//.test(f.type || "image/")) { err.textContent = "Please choose a picture: the screenshot of your MoMo message."; return; }
    try { const data = await shotFromFile(f); rerender(() => (momoShot = { data, name: f.name })); }
    catch (e) { err.textContent = "We couldn't open that picture. Please take a screenshot of your MoMo message and add it again."; }
  };
  $("#panel-body").querySelectorAll('input[name="mn"]').forEach(r => (r.onchange = () => (promptNet = r.value)));
  if ($("#mp")) { // pick the network from the number, unless the customer chose one themselves
    let chose = false;
    const pick = () => { if (chose) return; const g = guessNet($("#mp").value); if (g) { promptNet = g; const r = $(`input[name="mn"][value="${g}"]`); if (r) r.checked = true; } };
    $("#panel-body").querySelectorAll('input[name="mn"]').forEach(r => r.addEventListener("change", () => (chose = true)));
    $("#mp").oninput = () => { promptPhone = $("#mp").value; pick(); };
    if (!promptNet) pick();
  }
  $("#panel-body").querySelectorAll('input[name="ff"]').forEach(r => (r.onchange = () => rerender(() => (fulfil = r.value))));
  if ($("#ar")) $("#ar").onchange = () => rerender(() => (deliveryArea = $("#ar").value));
  $("#gf").onchange = () => rerender(() => (gift.on = $("#gf").checked));
  if ($("#gm")) $("#gm").oninput = () => (gift.msg = $("#gm").value);
  if ($("#gw")) $("#gw").onchange = () => rerender(() => (gift.wrap = $("#gw").checked));
  $("#co").onsubmit = async e => {
    e.preventDefault();
    const customer = { name: $("#nm").value.trim(), phone: $("#ph").value.trim(), email: $("#em").value.trim(), note: $("#nt").value.trim() };
    const err = $("#err"); err.textContent = "";
    if (!customer.name) return (err.textContent = "Please type your name.");
    if (customer.phone.replace(/\D/g, "").length < 9) return (err.textContent = "Please type a phone number we can call.");
    if ((PAY_ONLINE_NOW() || customer.email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email))
      return (err.textContent = PAY_ONLINE_NOW() ? "Please type an email address for your receipt." : "That email address doesn't look right.");
    let momo = null;
    if (PAY_MOMO_NOW()) {
      if (!momoShot) return (err.textContent = "Please add a screenshot of your MoMo payment, showing the amount and the transaction ID.");
      momo = { proof: momoShot.data, sender: $("#sn").value.trim() };
    }
    let prompt = null;
    if (PROMPT_NOW()) {
      const mp = localMoMo($("#mp").value);
      if (!/^0[235]\d{8}$/.test(mp)) return (err.textContent = "Please type your 10-digit MoMo number, for example 024 123 4567.");
      if (!promptNet) return (err.textContent = "Please choose your MoMo network: MTN, Telecel or AirtelTigo.");
      prompt = { phone: mp, network: promptNet };
    }
    if (PAYING_LATER() && !payMethod) return (err.textContent = "Please choose how you will pay: cash, MoMo or card.");
    let delivery = null;
    if (delivering()) {
      if (dset().mode === "areas" && deliveryFee() === null) return (err.textContent = "Please choose your delivery area.");
      const landmark = $("#lm").value.trim();
      if ($("#ad").value.trim().length >= 5 && landmark.length < 3) return (err.textContent = "Please add a landmark near you, so the rider can find you.");
      const address = withPin($("#ad"), 300, landmark);
      if ($("#ad").value.trim().length < 5) return (err.textContent = "Please type the delivery address, with a landmark.");
      delivery = { area: dset().mode === "areas" ? deliveryArea : "", address };
    }
    const saved = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
    localStorage.setItem(DETAILS_KEY, JSON.stringify({ name: customer.name, phone: customer.phone, email: customer.email, address: delivery ? $("#ad").value.trim() : saved.address || "", landmark: delivery ? $("#lm").value.trim() : saved.landmark || "", momo: prompt ? prompt.phone : saved.momo || "" }));
    if (DEMO) return (err.textContent = "This is the demo shop, so no order is sent.");
    // Offline: the order is not queued, because prices, stock and payment must be checked while the customer is here.
    if (!navigator.onLine) return (err.textContent = "You're offline. Your cart and details are saved on this phone, so you can place your order once you're back online.");
    const btn = $("#pay");
    if (priceState !== "fresh") { // saved prices: check the latest ones before anything is sent
      btn.disabled = true; btn.textContent = "Checking the latest prices…";
      const ok = await loadCatalog(true);
      btn.disabled = false; btn.textContent = payLabel();
      if (ok === false) return (err.textContent = "We couldn't check the latest prices. Please check your internet connection and try again.");
    }
    if (shownPrices !== priceVersion) { // prices changed since this form was drawn: show the new total first
      if (!lines().length) return openPanel("basket");
      rerender(() => {});
      if ($("#err")) $("#err").textContent = "Prices have been updated since you last went online. Please check your total, then place your order.";
      return;
    }
    btn.disabled = true; btn.textContent = PAY_ONLINE_NOW() ? "Opening secure payment…" : PROMPT_NOW() ? "Sending the request to your phone…" : "Sending your order…";
    try {
      const order = {
        items: lines().map(l => l.hamper ? { hamper: { box: { uid: l.hamper.box.p.uid, size: l.hamper.box.size }, items: l.hamper.items.map(i => ({ name: i.name, qty: i.qty })) }, qty: l.qty } : { uid: l.p.uid, size: l.size, qty: l.qty }),
        customer, ...(delivery ? { delivery } : {}), ...(gift.on ? { gift: { message: gift.msg.trim().slice(0, 200), wrap: gift.wrap && giftFee() !== null } } : {}),
        pay: PAY_ONLINE_NOW() ? "online" : PROMPT_NOW() ? "prompt" : PAY_MOMO_NOW() ? "momo" : "shop", ...(momo ? { momo } : prompt ? { prompt } : PAYING_LATER() ? { pay_method: payMethod } : {}),
        ...(PAY_ONLINE_NOW() && promptOn ? { card_only: true } : {}), return_url: location.href,
      };
      // The same order again after closing the card form: carry on with that payment, so it can't be ordered or paid twice.
      const same = PAY_ONLINE_NOW() ? JSON.stringify([order, String(totals(true).total)]) : "";
      if (same && cardOrder && cardOrder.same === same && Date.now() - cardOrder.at < CARD_REUSE_MS) return cardPay(cardOrder.out, btn, err);
      const out = await call("functions/v1/shop-orders/start", { human: await humanToken(), ...order });
      if (prompt && out.status === "failed") { err.textContent = out.text || "The MoMo payment didn't go through. No money was taken."; btn.disabled = false; btn.textContent = payLabel(); return; }
      localStorage.setItem("shopweb.lastOrder", out.reference); rememberOrder(out.reference); visitSeen("order", { link: out.reference });
      if (prompt) promptWait({ ...out, phone: prompt.phone, network: out.network || netName(prompt.network), code: prompt.network });
      else if (out.pay_url) { cardOrder = { same, out, at: Date.now() }; cardPay(out, btn, err); }
      else placed(out, customer.name, delivery, momo);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false; btn.textContent = payLabel();
    }
  };
}
/* ------------------------------------------------------------ card payment pop-up
   Paystack's own form opens over the shop, so card details go only to Paystack. Only the shop's server, after asking
   Paystack, marks an order paid. If the form can't open here, the customer goes to Paystack's page as before. */
const CARD_REUSE_MS = 20 * 60 * 1000, CARD_OPEN_MS = 30 * 1000;
let cardOrder = null; // the last online order started here: {same, out, at}
let paystackJs = null;
function loadPaystack() {
  return paystackJs || (paystackJs = new Promise((ok, no) => {
    const s = document.createElement("script"), bad = () => { clearTimeout(late); paystackJs = null; s.remove(); no(new Error("Paystack didn't load")); };
    const late = setTimeout(bad, 10000);
    s.src = "https://js.paystack.co/v2/inline.js";
    s.onload = () => { if (!window.PaystackPop) return bad(); clearTimeout(late); ok(window.PaystackPop); };
    s.onerror = bad;
    document.head.append(s);
  }));
}
async function cardPay(out, btn, err) {
  const code = (String(out.pay_url).match(/^https:\/\/checkout\.paystack\.com\/([\w-]+)\/?$/) || [])[1];
  const toPage = () => { location.href = out.pay_url; };
  const isPaid = () => call("functions/v1/shop-orders/status", { reference: out.reference }).then(o => o.status === "paid").catch(() => null); // null: couldn't check
  let done = false, late = 0;
  const once = f => async () => { if (done) return; done = true; clearTimeout(late); await f(); }; // Paystack may report the end more than once
  const paid = () => { cardOrder = null; return showOrder(out.reference); };
  const failed = once(async () => { if (await isPaid()) paid(); else toPage(); });
  if (!code) return toPage();
  btn.disabled = true; btn.textContent = "Opening secure payment…";
  try {
    const pop = new (await loadPaystack())();
    late = setTimeout(() => { failed(); pop.cancelTransaction(); }, CARD_OPEN_MS);
    pop.resumeTransaction(code, {
      onLoad: () => { if (done) return; clearTimeout(late); btn.textContent = "Waiting for your payment…"; },
      onSuccess: once(paid),
      onCancel: once(async () => { // closed: they may still have paid just before closing
        btn.textContent = "Checking your payment…";
        const was = await isPaid();
        if (was) return paid();
        err.textContent = was === null ? "We couldn't check whether your payment went through. Please check your internet connection, then look in My orders before paying again." : "You closed the payment form before paying. Your cart is saved, so you can try again or choose another way to pay.";
        btn.disabled = false; btn.textContent = payLabel();
      }),
      onError: failed,
    });
  } catch (e) { failed(); }
}
function payLabel() { return PAY_ONLINE_NOW() ? `Pay ${money(totals(true).total)}` : PROMPT_NOW() ? `Pay ${money(totals(true).total)} by MoMo` : `Place order · ${money(totals(true).total)}`; }
/* ------------------------------------------------------------ waiting for the customer to approve a MoMo prompt
   The page asks the shop every few seconds; the shop asks Paystack. Only Paystack's answer marks the order paid. */
const PHONE_IC = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 18.5h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
const PROMPT_POLL_MS = 4000, PROMPT_GIVE_UP_MS = 5 * 60 * 1000;
let promptRun = 0;
function promptWait(o) {
  const run = ++promptRun, started = Date.now(), nice = o.phone.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1 $2 $3");
  view = "prompt"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#panel-title").textContent = "Approve on your phone";
  const alive = () => run === promptRun && view === "prompt" && !$("#drawer").hidden;
  const draw = (state, text = "") => {
    if (state === "paid") { // the order is paid: clear the cart and show the receipt page
      promptRun++; basket = {}; hampers = {}; gift = { on: false, wrap: false, msg: "" }; saveBasket(); saveHampers(); renderProducts(); renderCount();
      return showOrder(o.reference);
    }
    if (state === "failed") {
      promptRun++;
      $("#panel-body").innerHTML = `<div class="done"><div class="tick bad">!</div><h3>Payment didn't go through</h3>
        <p class="muted">${esc(text || "No money was taken.")} Your cart is still saved, so you can try again.</p></div>
        <button class="btn" id="pw-again">Try again</button><button class="btn ghost" data-close>Back to the shop</button>`;
      $("#pw-again").onclick = () => openPanel("checkout"); wirePanel(); return;
    }
    const otp = state === "otp", late = state === "late";
    $("#panel-body").innerHTML = `<div class="pwait"><div class="pw-ic${late ? "" : " on"}">${PHONE_IC}</div>
      <h3>${otp ? "One more step" : late ? "Still waiting for your approval" : "Check your phone"}</h3>
      <p>We sent a request for <b>${CURRENCY} ${esc(o.total)}</b> to <b>${esc(nice)}</b>${o.network ? ` (${esc(o.network)})` : ""}.${otp ? "" : " Enter your MoMo PIN to approve it."}</p>
      ${otp ? `<p class="pw-say">${esc(text || "Type the code you were given on your phone.")}</p><label for="pw-otp">Code</label><input id="pw-otp" inputmode="numeric" autocomplete="one-time-code" maxlength="12"><div class="err" id="pw-err"></div><button class="btn" id="pw-send">Send code</button>`
        : `<p class="pw-st" aria-live="polite">${late ? "We haven't heard from MoMo yet. If you approved it, tap Check again." : "Waiting for you to approve…"}</p>`}
      ${o.code === "mtn" && !otp ? `<p class="pw-tip">No request on your phone? Dial <b>*170#</b>, choose <b>My Wallet</b>, then <b>My Approvals</b>.</p>` : ""}
      ${late ? `<button class="btn" id="pw-check">Check again</button>` : ""}
      <button class="btn ghost" id="pw-other">Pay another way</button>
      <p class="pw-ref">Order ${esc(o.reference)}</p></div>`;
    $("#pw-other").onclick = () => { promptRun++; openPanel("checkout"); };
    if ($("#pw-check")) $("#pw-check").onclick = () => { $("#pw-check").disabled = true; check(true); };
    if ($("#pw-send")) $("#pw-send").onclick = async () => {
      const code = $("#pw-otp").value.trim(), e = $("#pw-err"); e.textContent = "";
      if (!/^[A-Za-z0-9 ]{3,12}$/.test(code)) return (e.textContent = "Please type the code from your phone.");
      $("#pw-send").disabled = true; $("#pw-send").textContent = "Sending…";
      try { const r = await call("functions/v1/shop-orders/prompt", { reference: o.reference, otp: code }); show(r); schedule(); }
      catch (ex) { e.textContent = ex.message; $("#pw-send").disabled = false; $("#pw-send").textContent = "Send code"; }
    };
    wirePanel();
  };
  let last = "";
  const show = r => { if (r.status !== last || r.status === "paid" || r.status === "failed") { last = r.status; draw(r.status, r.text); } };
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => check(false), PROMPT_POLL_MS); };
  async function check(byHand) {
    if (!alive() && !byHand) return;
    let r = null;
    try { r = await call("functions/v1/shop-orders/prompt", { reference: o.reference }); } catch (e) { /* a lost connection: try again next time */ }
    if (run !== promptRun) return;
    if (r && (r.status === "paid" || r.status === "failed")) return show(r);
    if (Date.now() - started > PROMPT_GIVE_UP_MS) { if (last !== "late" || byHand) { last = "late"; draw("late"); } return; }
    if (r && r.status === "otp" && last !== "otp") show(r);
    schedule();
  }
  show({ status: o.status === "otp" ? "otp" : o.status === "paid" ? "paid" : "waiting", text: o.text });
  if (o.status !== "paid") schedule();
}
const payWords = () => ({ Cash: "cash", MoMo: "Mobile Money", Card: "card" })[payMethod] || "cash, MoMo or card";
/* ------------------------------------------------------------ thank-you message */
// The owner sets the shop's phone, WhatsApp and a short thank-you note in the staff app ("contact" setting).
const contact = () => catalog.contact || {};
// The shop's email: the one saved in the shop settings, or the address the owner gave (13 Dec 2026).
const shopEmail = () => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact().email || "") ? contact().email : "lamatluxe29@gmail.com");
const intlPhone = n => { const d = String(n || "").replace(/\D/g, ""); return d.startsWith("0") ? "233" + d.slice(1) : d; };
function thanksHtml({ name, reference, total, items, mode, delivery, momo, method }) {
  const c = contact(), where = delivery ? "delivery" : "pickup", rider = delivery && dset().mode === "rider";
  const steps = mode === "paid" ? [["Payment received", `Your payment of ${CURRENCY} ${esc(total)} has been received.`], ["We prepare your order", "Our team will carefully prepare your items."],
      ["We call you", "We will call you when your order is ready for collection, or to arrange delivery."]]
    : mode === "momo" ? [["We check your MoMo", "We check your screenshot against our MoMo and confirm your payment."], ["We prepare your order", "Once your payment is confirmed, our team will prepare your items."],
      [delivery ? "We deliver to you" : "Collect at the shop", delivery ? `We will call you, then deliver to <b>${esc(delivery.address)}</b>.${rider ? " The delivery fee is paid on delivery." : ""}` : "We will call you when it is ready. Please show your order number."]]
    : [["We prepare your order", "Our team will carefully prepare your items."], ["We call you", delivery ? "We will call you to confirm and arrange delivery." : "We will call you when it is ready for collection."],
      [delivery ? "Pay on delivery" : "Pay when you collect", `Pay <b>${CURRENCY} ${esc(total)}</b> by ${esc(method || "cash, MoMo or card")}${rider ? ", plus the delivery fee confirmed when we call" : ""}.${delivery ? ` Delivery address: <b>${esc(delivery.address)}</b>.` : " Please show your order number."}`]];
  return `<div class="thanks">
    <div class="tk-top"><div class="tick">✓</div><h3>Thank you, ${esc(name)}</h3>
      <p>${esc(c.thanks || "Your order has been received. We appreciate your business and will be in touch shortly.")}</p>
      <div class="tk-ref"><small>Your order number</small><b>${esc(reference)}</b><small>Please keep this for your reference.</small></div></div>
    <h4>What happens next</h4>
    <ol class="tk-steps">${steps.map(([t, d], i) => `<li class="${mode === "paid" && i === 0 ? "on" : ""}"><b>${t}</b><span>${d}</span></li>`).join("")}</ol>
    <h4>Your order</h4>${items}<div class="line tk-total"><b>Total</b><b>${CURRENCY} ${esc(total)}</b></div>
    <div id="tkhelp">${helpHtml(reference)}</div>${tkAppHtml()}
    <button class="btn" data-close style="margin-top:16px">Back to the shop</button><p class="tk-copy">© ${new Date().getFullYear()} Lamat Boxes and Decor. All rights reserved.</p></div>`;
}
function helpHtml(reference) {
  const c = contact();
  const wa = c.whatsapp ? `https://wa.me/${intlPhone(c.whatsapp)}?text=${encodeURIComponent(`Hello ${catalog.shop_name || ""}, I just placed order ${reference}.`)}` : "";
  return c.phone || wa ? `<div class="tk-help"><span>If you have any questions about your order, please contact us.</span><div class="row">${c.phone ? `<a class="btn ghost" href="tel:${esc(c.phone)}">Call us</a>` : ""}${wa ? `<a class="btn wa" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp us</a>` : ""}</div></div>` : "";
}
// The page may have been open a while: fetch the shop's latest contact details for the thank-you page.
function refreshHelp(reference) {
  if (DEMO) return;
  call("rest/v1/rpc/shop_catalog").then(c => {
    catalog.contact = c.contact || {};
    if ($("#tkhelp")) $("#tkhelp").innerHTML = helpHtml(reference);
  }).catch(() => {});
}
function placed(o, name, delivery, momo) {
  const { fee, wrap } = totals(true), card = gift.on && gift.msg.trim();
  const waText = waReceipt({ title: "ORDER RECEIPT", sub: "Placed on the website", ref: o.reference,
    sections: [[...lines().map(l => [`${l.qty} x ${l.label}`, money(l.price * BigInt(l.qty))]), ...(wrap > 0n ? [["Gift wrap", money(wrap)]] : []),
      ...(delivery && fee > 0n ? [[`Delivery${delivery.area ? " (" + delivery.area + ")" : ""}`, money(fee)]] : [])],
      [["Name", name], ["Get it by", delivery ? "Delivery" : "Pickup at the shop"], ["Payment", momo ? "MoMo sent, screenshot added" : payMethod ? `${payMethod}, on ${delivery ? "delivery" : "collection"}` : ""]]],
    total: `${CURRENCY} ${o.total}`, notes: [delivery ? `Deliver to ${delivery.address}` : "", card ? `Card message: "${card}"` : ""].filter(Boolean).join(". "),
    foot: "Sent from the website so your team sees it straight away." });
  const items = lines().map(l => `<div class="line"><div class="nm">${esc(l.label)}<small>${l.qty} × ${money(l.price)}</small></div><b>${money(l.price * BigInt(l.qty))}</b></div>`).join("")
    + (wrap > 0n ? `<div class="line"><div class="nm">Gift wrap</div><b>${money(wrap)}</b></div>` : "")
    + (card ? `<div class="line"><div class="nm">Card message<small>${esc(card)}</small></div><b></b></div>` : "")
    + (delivery && fee > 0n ? `<div class="line"><div class="nm">Delivery${delivery.area ? ` (${esc(delivery.area)})` : ""}</div><b>${money(fee)}</b></div>` : "");
  basket = {}; hampers = {}; gift = { on: false, wrap: false, msg: "" }; momoShot = null; saveBasket(); saveHampers(); renderProducts(); renderCount();
  view = "order"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#panel-title").textContent = "Order received";
  $("#panel-body").innerHTML = thanksHtml({ name, reference: o.reference, total: o.total, items, mode: momo ? "momo" : "later", delivery, momo,
    method: ({ Cash: "cash", MoMo: "Mobile Money", Card: "card" })[payMethod] });
  if (waNumber()) $("#panel-body .tk-top").insertAdjacentHTML("afterend", `<a class="tk-wa" href="${esc(waLink(waText))}" target="_blank" rel="noopener">${WA_ICON()}<span><b>Send your order to us on WhatsApp</b><small>Tap to send a copy, so our team sees it straight away</small></span></a>`);
  $("#panel-body").scrollTop = 0;
  refreshHelp(o.reference);
  wirePanel();
}
async function showOrder(reference, tries = 0) {
  rememberOrder(reference);
  view = "order"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; $("#panel-title").textContent = "Your order";
  if (!tries) $("#panel-body").innerHTML = `<div class="done"><div class="tick wait">…</div><h3>Checking your payment</h3></div>`;
  let o;
  try { o = await call("functions/v1/shop-orders/status", { reference }); }
  catch (e) { $("#panel-body").innerHTML = `<div class="done"><div class="tick bad">!</div><h3>We couldn't check this order</h3><p class="muted">${esc(e.message)}</p></div>`; return; }
  if (o.status === "pending" && tries < 6) return setTimeout(() => showOrder(reference, tries + 1), 2500);
  const items = (o.items || []).map(i => { const ask = i.product_uid === "hamper-item" && toCents(i.price) === 0n; // priced by phone
    return `<div class="line"><div class="nm">${esc(i.name)}<small>${i.quantity} × ${ask ? "price confirmed by phone" : `${CURRENCY} ${esc(i.price)}`}</small></div><b>${ask ? "On call" : `${CURRENCY} ${esc(i.line_total)}`}</b></div>`; }).join("");
  if (o.status === "placed") {
    $("#panel-body").innerHTML = thanksHtml({ name: o.name, reference: o.reference, total: o.total, items, mode: "later" }); refreshHelp(o.reference);
  } else if (o.status === "paid") {
    basket = {}; hampers = {}; gift = { on: false, wrap: false, msg: "" }; saveBasket(); saveHampers(); renderProducts(); renderCount();
    $("#panel-title").textContent = "Order confirmed";
    $("#panel-body").innerHTML = thanksHtml({ name: o.name, reference: o.reference, total: o.total, items, mode: "paid" }); refreshHelp(o.reference);
  } else if (o.status === "pending") {
    $("#panel-body").innerHTML = `<div class="done"><div class="tick wait">…</div><h3>Payment not confirmed yet</h3>
      <p class="muted">If you have just paid, give it a minute. Your cart is still saved.</p><div class="ref">${esc(o.reference)}</div></div>
      <button class="btn" id="again">Check again</button><button class="btn ghost" data-close>Back to shop</button>`;
    $("#again").onclick = () => showOrder(reference);
  } else {
    $("#panel-body").innerHTML = `<div class="done"><div class="tick bad">!</div><h3>Payment didn't go through</h3>
      <p class="muted">No money was taken for this order. Your cart is still saved, so you can try again.</p></div>
      <button class="btn" id="retry">Try again</button>`;
    $("#retry").onclick = () => openPanel("checkout");
  }
  wirePanel();
}
function wirePanel() { $("#drawer").querySelectorAll("[data-close]").forEach(b => (b.onclick = closePanel)); }

/* ------------------------------------------------------------ order on WhatsApp */
// Sends the basket (or a booking) to the shop's WhatsApp with everything filled in. Uses the "contact" WhatsApp number.
const waNumber = () => { const n = intlPhone(contact().whatsapp || ((catalog.about || {}).social || {}).whatsapp || ""); return n.length >= 11 ? n : ""; };
const waLink = text => `https://wa.me/${waNumber()}?text=${encodeURIComponent(text)}`;
// Icons for the footer's Contact us row, so each way to reach the shop is easy to spot.
const FC_ICONS = {
  call: `<svg viewBox="0 0 24 24"><path d="M6.6 3.5h2.6l1.4 4-2 1.6a11 11 0 0 0 6.3 6.3l1.6-2 4 1.4v2.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.5 5.7a2 2 0 0 1 2.1-2.2z" fill="currentColor"/></svg>`,
  get wa() { return `<svg viewBox="0 0 24 24"><path d="${SOCIAL_ICONS.whatsapp}" fill="currentColor"/></svg>`; },
  mail: `<svg viewBox="0 0 24 24"><rect x="3" y="5.5" width="18" height="13" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M3.8 7l8.2 6 8.2-6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>`,
  pin: `<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6.1-6.5-11A6.5 6.5 0 0 1 18.5 10c0 4.9-6.5 11-6.5 11z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.4" fill="currentColor"/></svg>`,
};
const WA_ICON = () => `<svg class="wa-i" viewBox="0 0 24 24" aria-hidden="true"><path d="${SOCIAL_ICONS.whatsapp}"/></svg>`;
// Lines as the order server takes them.
const orderItems = () => lines().map(l => l.hamper ? { hamper: { box: { uid: l.hamper.box.p.uid, size: l.hamper.box.size }, items: l.hamper.items.map(i => ({ name: i.name, qty: i.qty })) }, qty: l.qty } : { uid: l.p.uid, size: l.size, qty: l.qty });
/* When a customer goes to WhatsApp to order or ask for a quote, the staff also get a WhatsApp alert, so a
   sale isn't lost if the customer never presses send. The same request isn't sent twice within 10 minutes. */
function tellStaff(body) {
  if (DEMO) return;
  visitSeen("whatsapp");
  let d = {}; try { d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}"); } catch {}
  body = { customer: { name: d.name || "", phone: d.phone || "" }, ...body };
  const sig = JSON.stringify(body);
  let last = {}; try { last = JSON.parse(sessionStorage.getItem("shopweb.waTold") || "{}"); } catch {}
  if (last.sig === sig && Date.now() - last.at < 600000) return;
  try { sessionStorage.setItem("shopweb.waTold", JSON.stringify({ sig, at: Date.now() })); } catch {}
  try {
    fetch(`${ONLINE_URL}/functions/v1/shop-orders/wa-intent`, { method: "POST", keepalive: true,
      headers: { apikey: ONLINE_KEY, Authorization: `Bearer ${ONLINE_KEY}`, "Content-Type": "application/json" }, body: sig }).catch(() => {});
  } catch {}
}
function basketWhatsApp() {
  const t = totals();
  return waLink(waReceipt({ title: "ORDER REQUEST", sections: [lines().map(l => [`${l.qty} x ${l.label}`, money(l.price * BigInt(l.qty))]),
      t.tax > 0n ? [["Subtotal", money(t.sub)], ["Tax", money(t.tax)]] : []], total: money(t.total),
    foot: "Please let me know how to pay and when I can collect. Thank you." }));
}

/* ------------------------------------------------------------ reviews
   Customers who received an order rate it (5 quick questions) from "My orders" or the prompt. The owner approves each review in the
   staff app before it shows here (catalog.reviews holds only approved ones). */
const reviewsFor = uid => (catalog.reviews || []).filter(r => r.product_uid === uid && r.rating >= 1 && r.rating <= 5);
function ratingOf(uid) { const rs = reviewsFor(uid); return { count: rs.length, avg: rs.length ? rs.reduce((a, r) => a + r.rating, 0) / rs.length : 0 }; }
const starsHtml = (n, cls = "") => `<span class="stars ${cls}" style="--r:${Number(n).toFixed(2)}" role="img" aria-label="${Number(n).toFixed(1)} out of 5 stars"></span>`;
function rateLine(uid, small = false) {
  const r = ratingOf(uid); if (!r.count) return "";
  return small ? `<div class="crate">${starsHtml(r.avg)}<small>${r.avg.toFixed(1)} (${r.count})</small></div>`
    : `<a class="pp-rate" href="#pp-revs" data-revs>${starsHtml(r.avg)}<b>${r.avg.toFixed(1)}</b><span>${r.count} review${r.count === 1 ? "" : "s"}</span></a>`;
}
function reviewsHtml(p) {
  const rs = reviewsFor(p.uid), r = ratingOf(p.uid);
  const bars = [5, 4, 3, 2, 1].map(n => { const k = rs.filter(x => x.rating === n).length; return `<div class="rv-bar"><span>${n}★</span><i><b style="width:${rs.length ? k / rs.length * 100 : 0}%"></b></i><small>${k}</small></div>`; }).join("");
  return `<section class="pp-revs" id="pp-revs"><h2>Customer reviews</h2>
    ${rs.length ? `<div class="rv-sum"><div class="rv-big"><b>${r.avg.toFixed(1)}</b>${starsHtml(r.avg, "lg")}<span>${r.count} review${r.count === 1 ? "" : "s"} from customers who bought this</span></div><div class="rv-bars">${bars}</div></div>
      <div class="rv-list">${rs.slice(0, 30).map(x => `<article class="rv"><div class="rv-top">${starsHtml(x.rating)}<b>${esc(x.name || "Customer")}</b><span class="rv-ok">${BX_IC.check}Verified order</span></div>
        <small>${esc(new Date(String(x.created_at).slice(0, 10)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}</small>
        ${x.text ? `<p>${esc(x.text)}</p>` : ""}${x.reply ? `<div class="rv-reply"><b>Reply from ${esc(catalog.shop_name || "Lamat")}</b>${esc(x.reply)}</div>` : ""}</article>`).join("")}</div>`
    : `<p class="muted">No reviews yet.</p>`}
    <p class="rv-how">Bought this? Once your order is collected or delivered, rate it from <button type="button" class="linkish" data-myorders>My orders</button>.</p></section>`;
}
/* A review covers the whole order: 5 quick questions (one tap each) and an optional comment. The overall stars
   shown on the products come from the average of the 5 answers (worked out by the server). */
const REVIEW_QS = [
  ["quality", "How happy are you with the quality?"],
  ["packaging", "How did the packaging and presentation look?"],
  ["on_time", "Was your order ready or delivered on time?"],
  ["value", "Was it good value for money?"],
  ["recommend", "How likely are you to recommend us to a friend?"],
];
const RV_WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];
let reviewing = null; // { o: order }
const backToOrders = () => { view = "orders"; $("#panel-title").textContent = "My orders"; renderOrders(); };
function openReview(o) {
  reviewing = { o }; view = "review";
  $("#drawer").classList.add("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  renderReviewForm(); $("#panel-body").scrollTop = 0;
}
function renderReviewForm(err = "") {
  const { o } = reviewing, d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  const prods = (o.items || []).filter(i => i.product_uid && product(i.product_uid) && !/^Hamper \d/.test(i.name));
  const hampers = (o.items || []).some(i => /^Hamper \d box/.test(i.name));
  const pics = prods.slice(0, 3).map(i => { const p = product(i.product_uid), img = p && photoUrl(p.image); return `<span class="pp-mi">${img ? `<img src="${esc(img)}" alt="">` : iconFor(i.name, p ? p.category : "")}</span>`; }).join("");
  const names = [...new Set(prods.map(i => String(i.name).replace(/\s*\([^)]*\)\s*$/, "")))];
  const what = names.length ? (names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ")) + (hampers ? ", plus your hamper" : "") : hampers ? "Your custom hamper" : "Your order";
  const name = d.name || o.name || "", phone = d.phone || "", known = !!(name && phone.replace(/\D/g, "").length >= 9);
  $("#panel-title").textContent = "Rate your order";
  $("#panel-body").innerHTML = `<form class="mos rvf" id="rvf" novalidate>
    <button type="button" class="linkish rvf-back" id="rvf-back">‹ Back to My orders</button>
    <div class="rvf-item"><span class="rvf-pics">${pics || `<span class="pp-mi">${iconFor("box", "")}</span>`}</span><div><b>${esc(what)}</b><small>Order ${esc(o.reference)} · 5 quick questions</small></div></div>
    <ol class="rvq">${REVIEW_QS.map(([k, q], n) => `<li data-q="${k}"><span class="rvq-t"><i>${n + 1}</i>${esc(q)}</span>
      <span class="rvf-stars" role="radiogroup" aria-label="${esc(q)}">${[1, 2, 3, 4, 5].map(v => `<button type="button" role="radio" aria-checked="false" data-v="${v}" aria-label="${v} star${v > 1 ? "s" : ""}">★</button>`).join("")}</span>
      <small class="rvq-w"></small></li>`).join("")}</ol>
    <label for="rvf-t">Anything else to tell us? <small>(optional)</small></label>
    <textarea id="rvf-t" rows="3" maxlength="500" placeholder="What you liked, or what we could do better"></textarea>
    ${known ? `<p class="rvf-as">Reviewing as <b>${esc(name)}</b> <button type="button" class="linkish" id="rvf-who">Change</button></p>` : ""}
    <div class="bx-two" id="rvf-whof" ${known ? "hidden" : ""}><div><label for="rvf-n">Your name</label><input id="rvf-n" maxlength="60" value="${esc(name)}" autocomplete="name"></div>
      <div><label for="rvf-ph">Phone you ordered with</label><input id="rvf-ph" type="tel" inputmode="tel" value="${esc(phone)}"></div></div>
    <p class="muted rvf-note">We show your first name and initial only. Your review appears once our team has checked it.</p>
    <div class="err" id="rvf-err">${esc(err)}</div>
    <button class="btn" type="submit">Send review</button></form>`;
  const ans = {};
  $("#panel-body").querySelectorAll(".rvq li").forEach(li => li.querySelectorAll("[data-v]").forEach(b => (b.onclick = () => {
    const v = Number(b.dataset.v); ans[li.dataset.q] = v; li.classList.add("done"); li.querySelector(".rvq-w").textContent = RV_WORDS[v];
    li.querySelectorAll("[data-v]").forEach(x => { x.classList.toggle("on", Number(x.dataset.v) <= v); x.setAttribute("aria-checked", String(Number(x.dataset.v) === v)); });
    $("#rvf-err").textContent = "";
  })));
  const who = $("#rvf-who"); if (who) who.onclick = () => { $("#rvf-whof").hidden = false; who.parentElement.hidden = true; };
  $("#rvf-back").onclick = backToOrders;
  $("#rvf").onsubmit = async e => {
    e.preventDefault();
    const left = REVIEW_QS.filter(([k]) => !ans[k]);
    if (left.length) {
      const li = $(`#rvf li[data-q="${left[0][0]}"]`); li.classList.add("miss"); setTimeout(() => li.classList.remove("miss"), 1200);
      li.scrollIntoView({ block: "center", behavior: "smooth" });
      return ($("#rvf-err").textContent = left.length === 1 ? "Please answer question " + (REVIEW_QS.indexOf(left[0]) + 1) + "." : `Please answer all 5 questions (${left.length} to go).`);
    }
    const phone = $("#rvf-ph").value.trim();
    if (phone.replace(/\D/g, "").length < 9) { $("#rvf-whof").hidden = false; return ($("#rvf-err").textContent = "Type the phone number you ordered with."); }
    const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = "Sending…";
    try {
      if (!DEMO) await call("functions/v1/shop-orders/review", { reference: o.reference, phone, answers: ans, text: $("#rvf-t").value.trim(), name: $("#rvf-n").value.trim() });
      markReviewed(o.reference); backToOrders(); toast("Thank you! Your review will show once our team has checked it.");
    } catch (ex) {
      if (/already reviewed/i.test(ex.message)) { markReviewed(o.reference); backToOrders(); return toast(ex.message); }
      $("#rvf-err").textContent = ex.message; btn.disabled = false; btn.textContent = "Send review";
    }
  };
}
const REVIEWED_KEY = "shopweb.reviewed";
const reviewedSet = () => { try { return new Set(JSON.parse(localStorage.getItem(REVIEWED_KEY) || "[]")); } catch { return new Set(); } };
function markReviewed(ref) {
  const s = reviewedSet(); s.add(`${ref}:order`); localStorage.setItem(REVIEWED_KEY, JSON.stringify([...s].slice(-200)));
  const o = (myOrders || []).find(x => x.reference === ref); if (o) o.reviewed = true;
  hideReviewAsk();
}
// Reviewed on this device (either way: the whole order, or an item on an older version of the page), or on another one.
const isReviewed = o => !!o.reviewed || [...reviewedSet()].some(k => k.startsWith(o.reference + ":"));
const canReview = o => (o.stage === "collected" || o.stage === "delivered") && !isReviewed(o);

/* The prompt: when someone comes back after an order is collected or delivered, a small card asks for a review.
   "Not now" hides it until the next visit; after the second "Not now" (or once reviewed) it never shows for that order. */
const RV_ASK_KEY = "shopweb.rvask";
const askCounts = () => { try { return JSON.parse(localStorage.getItem(RV_ASK_KEY) || "{}"); } catch { return {}; } };
let reviewAskShown = false;
function hideReviewAsk() { const el = $("#rv-ask"); if (el) el.remove(); }
async function maybeAskReview() {
  if (reviewAskShown || !myRefs().length) return;
  if (myOrders === null) await loadMyOrders();
  const counts = askCounts();
  const o = (myOrders || []).find(x => canReview(x) && (counts[x.reference] || 0) < 2);
  if (!o || reviewAskShown || !$("#drawer").hidden) return;
  reviewAskShown = true;
  const p = (o.items || []).map(i => i.product_uid && product(i.product_uid)).find(Boolean), img = p && photoUrl(p.image);
  const el = document.createElement("div");
  el.id = "rv-ask"; el.className = "rv-ask"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", "Rate your order");
  el.innerHTML = `<button type="button" class="ab-x" data-later aria-label="Not now">×</button>
    <span class="pp-mi">${img ? `<img src="${esc(img)}" alt="">` : iconFor(p ? p.name : "box", p ? p.category : "")}</span>
    <div><b>How was your order?</b><small>Your order ${esc(o.reference)} was ${o.stage === "delivered" ? "delivered" : "collected"}. Tell us in 5 quick taps.</small>
      <span class="rv-ask-acts"><button type="button" class="btn" data-go>Rate it</button><button type="button" class="linkish" data-later>Not now</button></span></div>`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add("in"));
  el.querySelector("[data-go]").onclick = () => { hideReviewAsk(); openReview(o); };
  el.querySelectorAll("[data-later]").forEach(b => (b.onclick = () => {
    const c = askCounts(); c[o.reference] = (c[o.reference] || 0) + 1; localStorage.setItem(RV_ASK_KEY, JSON.stringify(c)); hideReviewAsk();
  }));
}

/* ------------------------------------------------------------ product pages
   Every product has its own address, /p/<name>-<first 8 of its id>, so it can be shared and found on Google.
   The server (worker.js) fills in the page title, description, photo and price for search engines and link
   previews; this draws the page itself. */
// Same wording as <title> in index.html: what people type into Google, and where the shop is.
function homeTitle() { return `Gift Boxes, Paper Bags & Packaging in Tema, Accra · ${catalog.shop_name || "Lamat Boxes and Decor"}`; }
const slugify = t => String(t || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
const productPath = p => `/p/${slugify(p.name)}-${String(p.uid).slice(0, 8)}${DEMO ? "?demo" : ""}`;
const productFromPath = () => { const m = location.pathname.match(/^\/p\/(?:.*-)?([A-Za-z0-9]{1,8})\/?$/); return m ? catalog.products.find(p => String(p.uid).slice(0, 8) === m[1]) : null; };
function productBlurb(p) {
  const sz = sizesOf(p), shop = catalog.shop_name || "Lamat Boxes and Decor";
  return `${p.name} from ${shop}${p.category ? `, part of our ${p.category.toLowerCase()} range` : ""}. `
    + (insideOf(p).length ? `Inside: ${insideOf(p).join(", ")}. ` : "")
    + (sz.length > 1 ? `Available in ${sz.length} ${optWord(p)}s: ${sz.map(s => s.name).join(", ")}. ` : sz.length && optWord(p) === "size" && sizeText(sz[0].name) ? `Size: ${sizeText(sz[0].name)}. ` : "")
    + "Custom branding with your logo or message is available on request. Order online and pay with MoMo, card or cash, then collect at the shop or have it delivered.";
}
let productUid = "", ppSize = {}, ppQty = 1;
function wireOpen(root) {
  root.querySelectorAll("[data-open]").forEach(a => (a.onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; // let people open it in a new tab
    e.preventDefault(); openProduct(a.dataset.open);
  }));
}
function openProduct(uid, push = true) {
  const p = catalog.products.find(x => x.uid === uid); if (!p) return;
  if (productUid !== uid) ppQty = 1;
  productUid = uid; view = "product"; visitSeen("product", { item: uid });
  $("#drawer").classList.add("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  const path = productPath(p);
  if (push && location.pathname + location.search !== path) {
    if (location.pathname.startsWith("/p/")) history.replaceState(history.state, "", path);
    else history.pushState({ product: uid }, "", path);
  }
  document.title = `${p.name} · ${catalog.shop_name || "Lamat Boxes and Decor"}`;
  renderProduct(); $("#panel-body").scrollTop = 0;
}
const SHARE_IC = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 12v6.5A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
function renderProduct() {
  const p = catalog.products.find(x => x.uid === productUid);
  if (!p) return closePanel();
  const sz = sizesOf(p), img = photoUrl(p.image_full) || photoUrl(p.image);
  const size = sz.length ? (sz.find(s => s.name === (ppSize[p.uid] || chosenSize[p.uid])) || sz[0]) : null;
  const unit = size ? toCents(size.price) : toCents(p.price);
  const key = keyOf(p.uid, size ? size.name : ""), inCart = basket[key] || 0;
  const more = catalog.products.filter(x => x.uid !== p.uid).sort((a, b) => (b.category === p.category) - (a.category === p.category)).slice(0, 8);
  $("#panel-title").textContent = p.category || "Product";
  $("#panel-body").innerHTML = `<div class="pp">
    <nav class="pp-crumbs" aria-label="Breadcrumb"><a href="/${DEMO ? "?demo" : ""}" data-home>Home</a><span>›</span>${p.category ? `<a href="/${DEMO ? "?demo" : ""}#products" data-cat="${esc(p.category)}">${esc(p.category)}</a><span>›</span>` : ""}<b>${esc(p.name)}</b></nav>
    <div class="pp-grid">
      <figure class="pp-ph${img ? "" : " none"}">${img ? `<img src="${esc(img)}" alt="${esc(p.name)}" width="900" height="900">` : iconFor(p.name, p.category)}</figure>
      <div class="pp-info">
        ${p.category ? `<span class="pp-kick">${esc(p.category)}</span>` : ""}
        <h1>${esc(p.name)}</h1>${rateLine(p.uid)}
        <div class="pp-price">${money(unit)}${size && sizeText(size.name) ? `<small>${esc(sizeText(size.name))}</small>` : ""}</div>
        ${bulkTiers(p).length ? `<div class="pp-bulk"><b>Bulk prices${size ? ` for ${esc(size.name)}` : ""}</b><ul>${bulkTiers(p).map(t => `<li><span>${t.min}+ pieces</span><b>${money(offPrice(unit, t.off))} each</b><small>save ${t.off}%</small></li>`).join("")}</ul><small>Count all sizes of this item together.</small></div>` : ""}
        ${sz.length > 1 ? `<div class="pp-lbl">${optWord(p) === "option" ? "Choose one" : "Size"}</div><div class="pp-sizes">${sz.map(s => `<button type="button" class="${s === size ? "on" : ""}" data-sz="${esc(s.name)}"><b>${esc(s.name)}</b><span>${money(toCents(s.price))}</span></button>`).join("")}</div>` : ""}
        <div class="pp-lbl">Quantity</div>
        <div class="pp-buy"><div class="stepper pp-qty"><button type="button" id="pp-m" aria-label="One less">−</button><span>${ppQty}</span><button type="button" id="pp-p" aria-label="One more">+</button></div>
          <button class="btn pp-add" id="pp-add">${TROLLEY}<span>Add to cart</span><span class="pp-amt">${money(offPrice(unit, bulkOff(p, pieces(p.uid) + ppQty)) * BigInt(ppQty))}</span></button></div>
        <button class="btn ghost pp-now" id="pp-now">Buy now</button>
        ${inCart ? `<p class="pp-in">${BX_IC.check}${inCart} already in your cart. <button type="button" class="linkish" id="pp-cart">View cart</button></p>` : ""}
        ${insideOf(p).length ? `<section class="pp-inside"><h2>What's inside</h2><ul>${insideOf(p).map(i => `<li>${esc(i)}</li>`).join("")}</ul></section>` : ""}
        <ul class="pp-trust"><li>${BX_IC.van}<span><b>Collect or delivery</b>Pick up at the shop or have it delivered</span></li>
          <li>${BX_IC.check}<span><b>Pay your way</b>MoMo, card or cash</span></li>
          <li>${BX_IC.palette}<span><b>Make it yours</b>Ask us about printing your logo or message</span></li></ul>
        <div class="pp-acts"><button type="button" class="pp-share pp-wish${wished(p.uid) ? " on" : ""}" id="pp-wish" aria-pressed="${wished(p.uid)}">${HEART(wished(p.uid))}${wished(p.uid) ? "Saved" : "Save"}</button><button type="button" class="pp-share" id="pp-share">${SHARE_IC}Share</button>
          <a class="pp-share" href="${esc(`https://wa.me/?text=${encodeURIComponent(`${p.name} from ${catalog.shop_name && catalog.shop_name !== catalog.shop_name.toUpperCase() ? catalog.shop_name : "Lamat Boxes and Decor"}: ${location.origin}${productPath(p).replace("?demo", "")}`)}`)}" target="_blank" rel="noopener">${WA_ICON()}Send on WhatsApp</a>
          ${waNumber() ? `<a class="pp-share" href="${esc(waLink(`Hello, I have a question about ${p.name}: ${location.origin}${productPath(p).replace("?demo", "")}`))}" target="_blank" rel="noopener">${WA_ICON()}Ask on WhatsApp</a>` : ""}</div>
        <section class="pp-about"><h2>About this product</h2><p>${esc(productBlurb(p))}</p></section>
      </div>
    </div>
    ${reviewsHtml(p)}
    ${more.length ? `<section class="pp-more"><h2>You may also like</h2><div class="pp-row">${more.map(x => `<a class="pp-mc" href="${productPath(x)}" data-open="${esc(x.uid)}"><span class="pp-mi">${photoUrl(x.image) ? `<img src="${esc(photoUrl(x.image))}" alt="" loading="lazy">` : iconFor(x.name, x.category)}</span><b>${esc(x.name)}</b><span>${pricesDiffer(sizesOf(x)) ? "from " : ""}${money(minPrice(x))}</span></a>`).join("")}</div></section>` : ""}
  </div>`;
  const body = $("#panel-body");
  wireOpen(body);
  const mo = body.querySelector("[data-myorders]"); if (mo) mo.onclick = openOrders;
  const jump = body.querySelector("[data-revs]");
  if (jump) jump.onclick = e => { e.preventDefault(); $("#pp-revs").scrollIntoView({ behavior: "smooth", block: "start" }); };
  body.querySelectorAll("[data-sz]").forEach(b => (b.onclick = () => { ppSize[p.uid] = chosenSize[p.uid] = b.dataset.sz; renderProduct(); }));
  $("#pp-m").onclick = () => { ppQty = Math.max(1, ppQty - 1); renderProduct(); };
  $("#pp-p").onclick = () => { ppQty = Math.min(999, ppQty + 1); renderProduct(); };
  const add = () => { setQty(key, (basket[key] || 0) + ppQty); bump(); };
  $("#pp-add").onclick = () => { add(); toast(`${ppQty > 1 ? `${ppQty} × ` : ""}${p.name} added to your cart`); ppQty = 1; renderProduct(); };
  $("#pp-now").onclick = () => { add(); ppQty = 1; openPanel("checkout"); };
  if ($("#pp-cart")) $("#pp-cart").onclick = () => openPanel("basket");
  body.querySelector("[data-home]").onclick = e => { e.preventDefault(); closePanel(); };
  const cat = body.querySelector("[data-cat]");
  if (cat) cat.onclick = e => { e.preventDefault(); closePanel(); setTimeout(() => showCategory(cat.dataset.cat), 50); };
  $("#pp-wish").onclick = () => { toggleWish(p.uid); renderProduct(); };
  $("#pp-share").onclick = async () => {
    const url = location.origin + productPath(p).replace("?demo", "");
    try { if (navigator.share) await navigator.share({ title: p.name, text: `${p.name} · ${money(unit)}`, url }); else { await navigator.clipboard.writeText(url); toast("Link copied"); } } catch {}
  };
}
addEventListener("popstate", () => {
  const p = catalog.products.length && productFromPath();
  if (p) openProduct(p.uid, false);
  else if (!$("#drawer").hidden && view === "product") { $("#drawer").hidden = true; document.body.style.overflow = ""; document.title = homeTitle(); }
});

/* ------------------------------------------------------------ wishlist
   Hearts on products: saved on this device only, no account needed. */
const WISH_KEY = "shopweb.wish.v1";
let wish = (() => { try { const a = JSON.parse(localStorage.getItem(WISH_KEY) || "[]"); return Array.isArray(a) ? a.filter(x => typeof x === "string") : []; } catch { return []; } })();
const wished = uid => wish.includes(uid);
const HEART = on => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.6-4.6-9.2-9.4C1.7 7.5 3.8 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.3 0 5.4 3.1 4.3 6.5-1.6 4.8-9.2 9.4-9.2 9.4z" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
const wishBtn = p => `<button type="button" class="wish${wished(p.uid) ? " on" : ""}" data-wish="${esc(p.uid)}" aria-pressed="${wished(p.uid)}" aria-label="${wished(p.uid) ? "Remove from" : "Save to"} wishlist: ${esc(p.name)}">${HEART(wished(p.uid))}</button>`;
function toggleWish(uid) {
  wish = wished(uid) ? wish.filter(x => x !== uid) : [uid, ...wish].slice(0, 200);
  try { localStorage.setItem(WISH_KEY, JSON.stringify(wish)); } catch {}
  renderWishCount();
  toast(wished(uid) ? "Saved to your wishlist" : "Removed from your wishlist");
}
function wireWish(root) {
  root.querySelectorAll("[data-wish]").forEach(b => (b.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    toggleWish(b.dataset.wish);
    const p = product(b.dataset.wish); if (p) b.outerHTML = wishBtn(p);
    wireWish(root);
  }));
}
function renderWishCount() {
  const n = wish.filter(product).length, el = $("#wish-n");
  if (!el) return;
  el.textContent = n; el.hidden = !n;
  $("#open-wish").setAttribute("aria-label", n ? `Saved items, ${n}` : "Saved items");
}
function openWish() {
  view = "wish"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  renderWish();
}
function renderWish() {
  const list = wish.map(product).filter(Boolean);
  $("#panel-title").textContent = list.length ? `Saved items (${list.length})` : "Saved items";
  $("#panel-body").innerHTML = !list.length
    ? `<div class="empty cart-empty"><span class="ce-ic wl-ic">${HEART(false)}</span><h3>No saved items yet</h3><p class="muted">Tap the heart on any product to keep it here for later.</p><button class="btn" data-close>Browse products</button></div>`
    : `<p class="muted wl-note">Saved on this device. Add them to your cart when you're ready.</p>` + list.map(p => {
      const img = photoUrl(p.image), sz = sizesOf(p);
      return `<div class="cline wl"><a class="cl-ph" href="${productPath(p)}" data-open="${esc(p.uid)}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : iconFor(p.name, p.category)}</a>
        <div class="cl-tx"><a class="wl-name" href="${productPath(p)}" data-open="${esc(p.uid)}">${esc(p.name)}</a><small>${pricesDiffer(sz) ? "from " : ""}${money(minPrice(p))}${p.category ? ` · ${esc(p.category)}` : ""}</small>
          <div class="cl-row">${sz.length > 1 ? `<a class="btn sm" href="${productPath(p)}" data-open="${esc(p.uid)}">Choose size</a>` : `<button type="button" class="btn sm" data-wadd="${esc(p.uid)}">${TROLLEY}Add to cart</button>`}
          <button type="button" class="cl-rm" data-wrm="${esc(p.uid)}">Remove</button></div></div></div>`;
    }).join("") + `<button class="btn ghost" data-close>Keep shopping</button>`;
  wirePanel(); wireOpen($("#panel-body"));
  $("#panel-body").querySelectorAll("[data-wrm]").forEach(b => (b.onclick = () => { toggleWish(b.dataset.wrm); renderWish(); renderProducts(); }));
  $("#panel-body").querySelectorAll("[data-wadd]").forEach(b => (b.onclick = () => {
    const p = product(b.dataset.wadd), sz = sizesOf(p), k = keyOf(p.uid, sz.length ? sz[0].name : "");
    setQty(k, (basket[k] || 0) + 1); bump(); toast("Added to your cart");
  }));
}
$("#open-wish").onclick = openWish;

/* ------------------------------------------------------------ build your own hamper
   The customer picks one of the shop's boxes and fills it from the owner's list (extras.hamper.items), then
   adds it to the cart as one line. The owner's packing fee is added once per hamper. */
let hb = { box: "", items: {}, qty: 1 };
let hbIO = null;
function renderHamperCta() {
  const el = $("#hamper-cta");
  if (!el) return;
  el.hidden = !hamperOn();
  if (el.hidden) return;
  const from = fillers().filter(f => !askPrice(f)).reduce((m, f) => { const c = toCents(f.price); return m === null || c < m ? c : m; }, null);
  const boxFrom = hContainers().filter(b => b.price !== null).reduce((m, b) => m === null || b.price < m ? b.price : m, null);
  el.innerHTML = `<div class="hc-art" aria-hidden="true">${iconFor("gift", "gift")}</div>
    <div><span class="qc-kick">New · Build your own</span><h2>Make your own hamper</h2>
      <p>Pick a ${esc(hWord())}, fill it with treats and gifts, and we'll pack it beautifully for you. You see the price as you go${boxFrom !== null && from !== null ? `, from ${money(boxFrom + from + (toCents(hset().fee) ?? 0n))}` : ""}.</p></div>
    <button class="cta" type="button" id="hc-go">Start building</button>`;
  $("#hc-go").onclick = openHamper;
}
function openHamper() {
  visitSeen("builder");
  view = "hamper"; $("#drawer").classList.add("page"); $(".panel").classList.add("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  renderHamper();
}
function renderHamper() {
  if (!hamperOn()) return closePanel();
  const x = hset(), fee = toCents(x.fee) ?? 0n;
  const boxes = hContainers();
  if (!boxes.some(b => b.key === hb.box)) hb.box = "";
  const parts = hb.box ? hamperParts({ box: hb.box, items: hb.items }) : null;
  const box = boxes.find(b => b.key === hb.box);
  const picked = Object.values(hb.items).reduce((a, q) => a + q, 0);
  const asked = [...(box && box.price === null ? [box.label ? `${box.p.name} (${box.label})` : box.p.name] : []), ...fillers().filter(f => askPrice(f) && hb.items[f.name]).map(f => f.name)];
  const total = (box ? box.price ?? 0n : 0n) + fillers().reduce((a, f) => a + fPrice(f) * BigInt(hb.items[f.name] || 0), 0n) + (box || picked ? fee : 0n);
  $("#panel-title").textContent = "Build your hamper";
  $("#panel-body").innerHTML = `<div class="hb">
    <div class="hb-main">
      <section class="co-sec"><h3><i>1</i>Choose your ${esc(hWord())}</h3><div class="hb-boxes">${boxes.map(b => `<button type="button" class="hb-box${b.key === hb.box ? " on" : ""}" data-box="${esc(b.key)}" aria-pressed="${b.key === hb.box}">
        <span class="hb-ph${b.p.category === "Baskets" ? " fit" : ""}">${hPhoto(b.p.image) ? `<img src="${esc(hPhoto(b.p.image))}" alt="" loading="lazy">` : iconFor(b.p.name, b.p.category)}</span><b>${esc(b.p.name)}</b>${b.label ? `<small>${esc(b.label)}</small>` : ""}<span class="hb-pr">${b.price === null ? "Price on call" : money(b.price)}</span></button>`).join("")}</div></section>
      <section class="co-sec"><h3><i>2</i>Fill it</h3><p class="co-hint">Add as many of each as you like.</p><div class="hb-items">${fillers().map(f => { const q = hb.items[f.name] || 0; return `<div class="hb-it${q ? " on" : ""}${hPhoto(f.image) ? " ph" : ""}">${hPhoto(f.image) ? `<img class="hb-ith" src="${esc(hPhoto(f.image))}" alt="" loading="lazy">` : ""}<span><b>${esc(f.name)}</b><small>${askPrice(f) ? "Price on call" : money(fPrice(f))}</small></span>
        ${q ? `<div class="stepper"><button type="button" data-fm="${esc(f.name)}" aria-label="One less ${esc(f.name)}">−</button><span>${q}</span><button type="button" data-fp="${esc(f.name)}" aria-label="One more ${esc(f.name)}">+</button></div>` : `<button type="button" class="btn sm ghost" data-fp="${esc(f.name)}">Add</button>`}</div>`; }).join("")}</div></section>
    </div>
    <aside class="hb-side co-sec"><h3>Your hamper</h3>
      <div class="hb-sum">${box ? `<div><span>${esc(box.p.name)}${box.label ? ` (${esc(box.label)})` : ""}</span><span>${box.price === null ? "On call" : money(box.price)}</span></div>` : `<div class="muted"><span>No ${esc(hWord())} chosen yet</span></div>`}
        ${fillers().filter(f => hb.items[f.name]).map(f => `<div><span>${hb.items[f.name]} × ${esc(f.name)}</span><span>${askPrice(f) ? "On call" : money(fPrice(f) * BigInt(hb.items[f.name]))}</span></div>`).join("")}
        ${fee > 0n ? `<div><span>Packing and ribbon</span><span>${money(fee)}</span></div>` : ""}</div>
      <div class="totals"><div class="grand"><span>Hamper price${asked.length ? " so far" : ""}</span><span>${money(total)}</span></div>${asked.length ? `<p class="ask-note">Plus ${esc(nameList(asked))}: ${ASK_WORDS}.</p>` : ""}</div>
      <div class="hb-qty"><span>How many hampers like this?</span><div class="stepper"><button type="button" id="hq-m" aria-label="One less">−</button><span>${hb.qty}</span><button type="button" id="hq-p" aria-label="One more">+</button></div></div>
      <p class="err" id="hb-err"></p>
      <button class="btn" id="hb-add" type="button">${TROLLEY}Add to cart · ${money(total * BigInt(hb.qty))}</button>
      <button class="btn ghost" data-close type="button">Cancel</button></aside>
    <div class="hb-bar" id="hb-bar"><span><small>${box ? `${esc(box.p.name)}${picked ? ` + ${picked} ${picked === 1 ? "item" : "items"}` : ""}` : `Choose a ${esc(hWord())} to start`}</small><b>${money(total * BigInt(hb.qty))}${asked.length ? " +" : ""}</b><em id="hb-err2"></em></span>
      <button class="btn" id="hb-add2" type="button">${TROLLEY}Add to cart</button></div></div>`;
  wirePanel();
  const body = $("#panel-body");
  body.querySelectorAll("[data-box]").forEach(b => (b.onclick = () => { hb.box = b.dataset.box; renderHamper(); }));
  body.querySelectorAll("[data-fp]").forEach(b => (b.onclick = () => { hb.items[b.dataset.fp] = Math.min(20, (hb.items[b.dataset.fp] || 0) + 1); renderHamper(); }));
  body.querySelectorAll("[data-fm]").forEach(b => (b.onclick = () => { const n = (hb.items[b.dataset.fm] || 0) - 1; if (n > 0) hb.items[b.dataset.fm] = n; else delete hb.items[b.dataset.fm]; renderHamper(); }));
  $("#hq-m").onclick = () => { hb.qty = Math.max(1, hb.qty - 1); renderHamper(); };
  $("#hq-p").onclick = () => { hb.qty = Math.min(50, hb.qty + 1); renderHamper(); };
  const add = errEl => {
    if (!box) return (errEl.textContent = `Please choose a ${hWord()} first.`);
    if (!parts) return (errEl.textContent = "Please add at least one item to fill your hamper.");
    const id = "hamper#" + Date.now().toString(36);
    hampers[id] = { box: hb.box, items: { ...hb.items } }; saveHampers();
    basket[id] = hb.qty; saveBasket(); visitSeen("cart");
    hb = { box: "", items: {}, qty: 1 };
    renderCount(); bump(); toast("Your hamper is in the cart"); openPanel("basket");
  };
  $("#hb-add").onclick = () => add($("#hb-err"));
  $("#hb-add2").onclick = () => add($("#hb-err2"));
  // The bar at the bottom steps aside once the full summary and its own Add to cart button are on screen.
  if ("IntersectionObserver" in window) {
    const bar = $("#hb-bar");
    if (hbIO) hbIO.disconnect();
    hbIO = new IntersectionObserver(([e]) => bar.classList.toggle("off", e.isIntersecting), { root: body });
    hbIO.observe($("#hb-add"));
  }
}

/* ------------------------------------------------------------ My orders
   No passwords: every order placed on this phone or laptop is remembered here, with its progress (received,
   being prepared, collected or delivered). An order placed somewhere else can be added with its order number
   and the phone number it was placed with. "Forget me" clears the saved details and orders from this device. */
const ORDERS_KEY = "shopweb.orders";
const myRefs = () => {
  let r = []; try { r = JSON.parse(localStorage.getItem(ORDERS_KEY) || "[]"); } catch {}
  const last = localStorage.getItem("shopweb.lastOrder");
  if (last && !r.includes(last)) r.unshift(last);
  if (DEMO && !r.length) r = ["WEB000000DE0001", "WEB000000DE0002"]; // sample orders on the ?demo page
  return r.filter(x => /^WEB[0-9A-F]{12}$/.test(x)).slice(0, 30);
};
function rememberOrder(ref) {
  if (!/^WEB[0-9A-F]{12}$/.test(ref || "")) return;
  localStorage.setItem(ORDERS_KEY, JSON.stringify([ref, ...myRefs().filter(x => x !== ref)].slice(0, 30)));
}
const STAGES = [["received", "Order received"], ["paid", "Payment"], ["preparing", "Being prepared"], ["done", "Collected"]];
const STAGE_TEXT = {
  awaiting_payment: ["Waiting for payment", "wait"], failed: ["Payment didn't go through", "bad"], received: ["Order received", "new"],
  preparing: ["Being prepared", "new"], collected: ["Collected", "ok"], delivered: ["Delivered", "ok"], cancelled: ["Cancelled", "bad"],
};
let myOrders = null, ordersErr = "";
function openOrders() {
  hideReviewAsk(); view = "orders"; $("#drawer").classList.add("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  $("#panel-title").textContent = "My orders";
  renderOrders(); loadMyOrders();
}
async function loadMyOrders() {
  const refs = myRefs();
  if (!refs.length) { myOrders = []; return view === "orders" && renderOrders(); }
  if (DEMO) { myOrders = DEMO_ORDERS(refs); return view === "orders" && renderOrders(); }
  try { myOrders = (await call("functions/v1/shop-orders/track", { refs })).orders || []; ordersErr = ""; }
  catch (e) { ordersErr = e.message; myOrders = myOrders || []; }
  if (view === "orders" && !$("#drawer").hidden) renderOrders();
}
const DEMO_ORDERS = refs => refs.map((reference, i) => ({ reference, created_at: new Date(Date.now() - i * 864e5 * 3).toISOString(), total: i ? "85.00" : "145.00",
  items: [{ name: "Shipping box, small (20 pcs)", price: "85.00", quantity: 1, line_total: "85.00", product_uid: "demo0" }], stage: ["preparing", "collected", "delivered"][i % 3], paid: true, delivery: i % 3 === 2, pay_method: "MoMo", done_at: null }));
function orderCard(o) {
  const [label, tone] = STAGE_TEXT[o.stage] || ["In progress", "new"];
  const steps = o.stage === "cancelled" || o.stage === "failed" ? null : [
    ["Order received", true],
    [o.paid ? "Paid" : o.stage === "awaiting_payment" ? "Waiting for payment" : `Pay ${o.delivery ? "on delivery" : "when you collect"}`, o.paid],
    ["Being prepared", ["preparing", "collected", "delivered"].includes(o.stage)],
    [o.delivery ? "Delivered" : "Collected", ["collected", "delivered"].includes(o.stage)],
  ];
  const when = new Date(o.created_at);
  const items = (o.items || []).filter(i => i.product_uid && product(i.product_uid) && !/^Hamper \d/.test(i.name));
  const canRate = o.stage === "collected" || o.stage === "delivered";
  return `<article class="mo">
    <header class="mo-top"><div><b>${esc(o.reference)}</b><small>${isNaN(when) ? "" : when.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} · ${CURRENCY} ${esc(o.total)}</small></div><span class="mo-pill ${tone}">${label}</span></header>
    ${steps ? `<ol class="mo-steps">${steps.map(([t, on], i) => `<li class="${on ? "on" : ""}${on && !(steps[i + 1] || [])[1] ? " now" : ""}"><i></i><span>${esc(t)}</span></li>`).join("")}</ol>` : ""}
    <ul class="mo-items">${(o.items || []).map(i => `<li><span>${i.quantity} × ${esc(i.name)}</span><b>${CURRENCY} ${esc(i.line_total)}</b></li>`).join("")}</ul>
    ${canRate ? (isReviewed(o) ? `<p class="mo-rated">${BX_IC.check}Thank you for your review</p>`
      : `<div class="mo-rv"><span><b>How was it?</b><small>5 quick questions, about a minute</small></span><button type="button" class="btn" data-rate="${esc(o.reference)}">★ Rate this order</button></div>`) : ""}
    <div class="mo-acts">${items.length ? `<button type="button" class="btn ghost" data-again="${esc(o.reference)}">Order again</button>` : ""}
      ${waNumber() ? `<a class="btn ghost" href="${esc(waLink(`Hello, I'm asking about my order ${o.reference}.`))}" target="_blank" rel="noopener">${WA_ICON()} Ask about it</a>` : ""}</div>
  </article>`;
}
function renderOrders(err = "") {
  const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  const list = myOrders;
  $("#panel-body").innerHTML = `<div class="mos">
    <section class="mo-me"><span class="mo-av">${esc((d.name || "?").trim().charAt(0).toUpperCase() || "?")}</span>
      <div>${d.name ? `<b>${esc(d.name)}</b><small>${esc(d.phone || "")}${d.address ? ` · ${esc(d.address)}` : ""}</small>` : `<b>Your orders on this device</b><small>No sign-up needed. Orders you place here show up below.</small>`}</div>
      ${d.name || myRefs().length ? `<button type="button" class="linkish" id="mo-forget">Forget me on this device</button>` : ""}</section>
    <h2 class="mo-h">Your orders</h2>
    ${list === null ? `<div class="mo-load">Loading your orders…</div>`
      : list.length ? list.map(orderCard).join("")
      : `<div class="cart-empty"><span class="ce-ic">${TROLLEY}</span><h3>No orders yet</h3><p class="muted">When you order on this device, you can follow it here.</p><button class="btn" data-close>Start shopping</button></div>`}
    ${ordersErr ? `<p class="err">${esc(ordersErr)}</p>` : ""}
    <form class="mo-find" id="mo-find" novalidate><h2 class="mo-h">Track another order</h2>
      <p class="muted">Ordered on another phone? Type the order number from your receipt and the phone number you ordered with.</p>
      <div class="bx-two"><div><label for="mo-ref">Order number</label><input id="mo-ref" autocapitalize="characters" autocomplete="off" maxlength="20"></div>
      <div><label for="mo-ph">Phone</label><input id="mo-ph" type="tel" inputmode="tel" autocomplete="tel" value="${esc(d.phone || "")}"></div></div>
      <div class="err" id="mo-err">${esc(err)}</div><button class="btn" type="submit">Track order</button></form>
  </div>`;
  wirePanel();
  $("#panel-body").querySelectorAll("[data-rate]").forEach(b => (b.onclick = () => {
    const o = (myOrders || []).find(x => x.reference === b.dataset.rate);
    if (o) openReview(o);
  }));
  $("#panel-body").querySelectorAll("[data-again]").forEach(b => (b.onclick = () => {
    const o = (myOrders || []).find(x => x.reference === b.dataset.again); let n = 0;
    for (const i of (o.items || [])) {
      const p = catalog.products.find(x => x.uid === i.product_uid); if (!p || /^Hamper \d/.test(i.name)) continue;
      const sz = sizesOf(p), m = String(i.name).match(/\(([^)]+)\)\s*$/);
      const size = sz.length ? (sz.find(s => m && s.name === m[1]) || null) : null;
      if (sz.length && !size) continue;
      const k = keyOf(p.uid, size ? size.name : ""); basket[k] = Math.min(999, (basket[k] || 0) + Number(i.quantity || 1)); n++; visitSeen("cart");
    }
    saveBasket(); renderProducts(); renderCount();
    if (n) { toast("Added to your cart"); openPanel("basket"); } else toast("These items are no longer in the shop.");
  }));
  const f = $("#mo-forget");
  if (f) f.onclick = () => {
    if (f.dataset.sure !== "1") { f.dataset.sure = "1"; f.textContent = "Tap again to forget your details and orders here"; return; }
    localStorage.removeItem(DETAILS_KEY); localStorage.removeItem(ORDERS_KEY); localStorage.removeItem("shopweb.lastOrder");
    myOrders = []; renderOrders(); toast("Done. Your details were removed from this device.");
  };
  $("#mo-find").onsubmit = async e => {
    e.preventDefault();
    const ref = $("#mo-ref").value.trim().toUpperCase().replace(/\s+/g, ""), phone = $("#mo-ph").value.trim();
    if (!/^WEB[0-9A-F]{12}$/.test(ref)) return ($("#mo-err").textContent = "The order number starts with WEB and has 15 letters and numbers.");
    if (phone.replace(/\D/g, "").length < 9) return ($("#mo-err").textContent = "Type the phone number you ordered with.");
    const btn = e.target.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = "Looking…";
    try {
      const out = DEMO ? { orders: DEMO_ORDERS([ref]) } : await call("functions/v1/shop-orders/track", { reference: ref, phone });
      rememberOrder(ref);
      myOrders = [...(out.orders || []), ...(myOrders || []).filter(o => o.reference !== ref)];
      renderOrders(); toast("Order added to My orders");
    } catch (ex) { renderOrders(ex.message); }
  };
}

/* ------------------------------------------------------------ bookings: decor and picnic setups */
// The owner lists setups and prices in the staff app ("bookings" setting). Customers pick one, a date and a time,
// and the booking is sent to the shop on WhatsApp, where staff confirm availability.
const bookTypes = () => ((catalog.bookings || {}).types || []).filter(t => t && t.name && toCents(t.price) !== null);
const setupPhoto = u => typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/promos/`) ? u : "";
// Until the owner adds their own photo in the staff app, each setup shows a matching licensed Adobe Stock photo.
function stockSetup(t) {
  const n = `${t.name} ${t.group || ""}`.toLowerCase(), has = (...w) => w.some(x => n.includes(x));
  if (has("picnic")) return `/img/setups/picnic-${has("propos") ? "proposal" : has("birthday") ? "birthday" : has("friend", "hangout", "group", "party") ? "friends" : "romantic"}.webp`;
  if (has("propos", "marry", "engage")) return "/img/setups/decor-proposal.webp";
  if (has("baby", "gender", "shower", "reveal")) return "/img/setups/decor-baby.webp";
  if (has("arch", "backdrop", "event", "balloon")) return "/img/setups/decor-arch.webp";
  if (has("birthday")) return "/img/setups/decor-birthday.webp";
  return "/img/setups/decor-surprise.webp";
}
const setupImg = t => (t && (setupPhoto(t.photo_url) || stockSetup(t))) || "";
const depOf = t => { const c = toCents(t.deposit); return c && c > 0n ? c : null; };
const setupPrice = t => `${t.from ? "<small>from</small> " : ""}${money(toCents(t.price))}`;
/* ------------------------------------------------------------ illustrations for setups that have no photo yet */
// Drawn in the shop's colours: a picnic, a balloon decor backdrop and a proposal, chosen from the setup's name.
function balloonCluster(cx, cy, r, seed) {
  const cols = ["#D6085E", "#F45C9A", "#F6A814", "#FFFFFF", "#7A1FA8", "#FFD27A", "#F7C6DA"];
  let s = seed, out = "";
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < 46; i++) {
    const a = Math.PI * (1.05 + rnd() * .9), d = r * (.96 + rnd() * .2), b = 9 + rnd() * 16;
    const x = cx + Math.cos(a) * d * 1.18, y = cy + Math.sin(a) * d;
    const c = cols[Math.floor(rnd() * cols.length)];
    out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${b.toFixed(1)}" fill="${c}"/><circle cx="${(x - b * .35).toFixed(1)}" cy="${(y - b * .38).toFixed(1)}" r="${(b * .22).toFixed(1)}" fill="#fff" opacity=".45"/>`;
  }
  return out;
}
function setupArt(t, i = 0) {
  const n = `${t.name || ""} ${t.group || ""} ${t.desc || ""}`.toLowerCase();
  const kind = /propos|marry|romantic|anniversar|valentine/.test(n) && !/picnic/.test(n) ? "love" : /picnic/.test(n) ? "picnic" : "decor";
  const id = `g${i}${kind}`;
  if (kind === "picnic") return `<svg class="art" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Picnic setup illustration"><defs>
      <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFE3C2"/><stop offset="1" stop-color="#FBD0DF"/></linearGradient>
      <pattern id="${id}c" width="24" height="24" patternUnits="userSpaceOnUse"><rect width="24" height="24" fill="#fff"/><rect width="12" height="12" fill="#F45C9A"/><rect x="12" y="12" width="12" height="12" fill="#F45C9A"/></pattern></defs>
    <rect width="400" height="300" fill="url(#${id}s)"/><circle cx="320" cy="70" r="34" fill="#FFD27A" opacity=".9"/>
    <path d="M0 190 Q100 160 200 180 T400 175 V300 H0z" fill="#9FCB7C"/><path d="M0 215 Q120 195 230 210 T400 205 V300 H0z" fill="#86BB63"/>
    <path d="M40 20 Q120 60 200 22 Q280 60 360 20" fill="none" stroke="#7A1FA8" stroke-width="2"/>
    ${[60, 100, 140, 180, 220, 260, 300, 340].map((x, k) => `<path d="M${x - 9} ${32 + Math.abs(200 - x) / -10 + 14} l9 18 l9 -18z" fill="${["#D6085E", "#F6A814", "#7A1FA8", "#fff"][k % 4]}"/>`).join("")}
    <polygon points="70,280 330,280 300,205 100,205" fill="url(#${id}c)" opacity=".95"/>
    <rect x="135" y="212" width="130" height="10" rx="3" fill="#8A5A3C"/><rect x="145" y="222" width="8" height="26" fill="#6E4630"/><rect x="247" y="222" width="8" height="26" fill="#6E4630"/>
    <path d="M160 212 q-4 -22 18 -22 h18 q22 0 18 22z" fill="#C98B4E"/><path d="M168 190 q20 -26 40 0" fill="none" stroke="#8A5A3C" stroke-width="4"/>
    <circle cx="230" cy="204" r="8" fill="#D6085E"/><circle cx="242" cy="206" r="6" fill="#F6A814"/><rect x="214" y="196" width="6" height="16" rx="2" fill="#fff"/>
    <ellipse cx="95" cy="262" rx="26" ry="14" fill="#7A1FA8"/><ellipse cx="305" cy="262" rx="26" ry="14" fill="#F6A814"/><ellipse cx="200" cy="270" rx="22" ry="11" fill="#fff"/>
    <g opacity=".9">${balloonCluster(345, 150, 30, 7 + i).replace(/r="([\d.]+)"/g, (m, r) => `r="${(r * .55).toFixed(1)}"`)}</g></svg>`;
  if (kind === "love") return `<svg class="art" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Proposal setup illustration"><defs>
      <radialGradient id="${id}b" cx=".5" cy=".4" r=".8"><stop offset="0" stop-color="#5A0884"/><stop offset="1" stop-color="#2A0440"/></radialGradient></defs>
    <rect width="400" height="300" fill="url(#${id}b)"/>
    ${Array.from({ length: 22 }, (_, k) => `<circle cx="${(k * 53) % 400}" cy="${(k * 37) % 150 + 10}" r="${k % 3 ? 1.4 : 2.2}" fill="#FFD27A" opacity=".8"/>`).join("")}
    <circle cx="200" cy="150" r="104" fill="none" stroke="#FFD27A" stroke-width="5"/>
    <text x="200" y="140" text-anchor="middle" font-family="libre-bodoni, Georgia, serif" font-style="italic" font-size="40" fill="#fff" style="filter:drop-shadow(0 0 6px #F45C9A)">Marry me?</text>
    ${[[110, 70], [290, 70], [86, 130], [314, 130]].map(([x, y], k) => `<path transform="translate(${x} ${y}) scale(${k < 2 ? 1.3 : 1})" d="M0 8 C-14 -6 -6 -18 0 -10 C6 -18 14 -6 0 8z" fill="${k % 2 ? "#F45C9A" : "#D6085E"}"/><path d="M${x} ${y + 10} q4 30 0 60" stroke="#fff" stroke-width=".8" fill="none" opacity=".6"/>`).join("")}
    <path d="M0 250 H400 V300 H0z" fill="#3B0659"/>
    ${[70, 120, 280, 330].map((x, k) => `<rect x="${x - 7}" y="${222 - (k % 2) * 14}" width="14" height="${30 + (k % 2) * 14}" rx="2" fill="#FFF3DC"/><path d="M${x} ${214 - (k % 2) * 14} q5 -8 0 -14 q-5 6 0 14z" fill="#F6A814"/>`).join("")}
    ${Array.from({ length: 26 }, (_, k) => `<ellipse cx="${60 + (k * 41) % 290}" cy="${262 + (k * 13) % 30}" rx="5" ry="3" fill="${k % 2 ? "#D6085E" : "#F45C9A"}" transform="rotate(${k * 25} ${60 + (k * 41) % 290} ${262 + (k * 13) % 30})"/>`).join("")}</svg>`;
  return `<svg class="art" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Balloon decor illustration"><defs>
      <linearGradient id="${id}w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF4F7"/><stop offset="1" stop-color="#F7DCE8"/></linearGradient></defs>
    <rect width="400" height="300" fill="url(#${id}w)"/><rect y="236" width="400" height="64" fill="#EBC9D8"/>
    <path d="M110 238 V120 a90 90 0 0 1 180 0 V238z" fill="#fff" stroke="#F3D9E5" stroke-width="2"/>
    <text x="200" y="138" text-anchor="middle" font-family="libre-bodoni, Georgia, serif" font-style="italic" font-size="25" fill="#D6085E">Happy Birthday</text>
    ${balloonCluster(200, 160, 118, 3 + i)}
    <rect x="60" y="196" width="46" height="42" rx="4" fill="#fff" stroke="#F3D9E5" stroke-width="2"/><rect x="292" y="180" width="54" height="58" rx="4" fill="#FFD27A"/>
    <rect x="170" y="196" width="60" height="42" rx="5" fill="#fff" stroke="#F3D9E5" stroke-width="2"/>
    <rect x="182" y="174" width="36" height="22" rx="4" fill="#F45C9A"/><rect x="188" y="160" width="24" height="14" rx="3" fill="#fff"/><rect x="198" y="148" width="3" height="12" fill="#F6A814"/>
    <path d="M70 196 q10 -18 24 -4 q8 -14 18 4z" fill="#D6085E" opacity=".8"/></svg>`;
}

function renderBookings() {
  const list = bookTypes(), el = $("#bookings");
  document.querySelectorAll("[data-booklink]").forEach(e => (e.hidden = !list.length));
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ""; return; }
  const groups = {};
  list.forEach((t, i) => (groups[t.group || "Setups"] ||= []).push([t, i]));
  const many = Object.keys(groups).length > 1;
  el.innerHTML = `<div class="wrap"><div class="bk-head"><span class="eyebrow">Decor &amp; picnics</span><h2>Book a setup</h2>
      <p>${esc((catalog.bookings || {}).intro || "Birthdays, proposals, picnics and every celebration in between. Choose a setup, pick your date, and we'll take care of the rest.")}</p></div>
    ${[["", Object.values(groups).flat()]].map(([g, ts]) => `<div class="bk-grid">${ts.map(([t, i]) => `<article class="bk-card">${many && t.group ? `<span class="bk-tag">${esc(t.group)}</span>` : ""}
      <div class="bk-ph has-photo"><img src="${esc(setupImg(t))}" alt="${esc(t.name)}" loading="lazy"></div>
      <div class="bk-body"><h3>${esc(t.name)}</h3>${t.desc ? `<p>${esc(t.desc)}</p>` : ""}
        ${depOf(t) ? `<div class="bk-dep">Book with a ${money(depOf(t))} deposit</div>` : ""}<div class="bk-foot"><div class="bk-price">${setupPrice(t)}</div><button class="add" data-book="${i}">Book this setup</button></div></div></article>`).join("")}</div>`).join("")}</div>`;
  el.querySelectorAll("[data-book]").forEach(b => (b.onclick = () => openBooking(Number(b.dataset.book))));
}
let bookingIdx = 0;
function openBooking(i) {
  bookingIdx = i; view = "booking"; $("#drawer").classList.add("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  renderBooking();
}
// "Include" chips from the owner's description: "Rug, cushions, low table and flowers." -> Rug · Cushions · Low table · Flowers
const includesOf = t => String(t.desc || "").replace(/\.$/, "").split(/,|;|\band\b|\bplus\b/i).map(x => x.trim()).filter(x => x && x.length < 48)
  .map(x => x[0].toUpperCase() + x.slice(1)).slice(0, 8);
const BX_IC = {
  van: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="7" cy="17.5" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.6"/><circle cx="17.5" cy="17.5" r="1.8" fill="#fff" stroke="currentColor" stroke-width="1.6"/></svg>`,
  palette: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.3 0 1.8-1 1.4-2-.5-1.2.3-2.3 1.6-2.3H17a4 4 0 0 0 4-4C21 7 17 3 12 3z" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="7.5" cy="11" r="1.3" fill="currentColor"/><circle cx="10.5" cy="7.3" r="1.3" fill="currentColor"/><circle cx="15" cy="7.6" r="1.3" fill="currentColor"/></svg>`,
  cal: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 10h17M8 3v4M16 3v4M9 14.5l2 2 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  chat: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};
function renderBooking() {
  const list = bookTypes(), d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  const t = list[bookingIdx];
  if (!t) return closePanel();
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const dep = depOf(t), price = toCents(t.price), inc = includesOf(t);
  const others = list.map((x, j) => [x, j]).filter(([x, j]) => j !== bookingIdx).sort((a, b) => (b[0].group === t.group) - (a[0].group === t.group)).slice(0, 6);
  $("#panel-title").textContent = "Book a setup";
  $("#panel-body").innerHTML = `<div class="bx">
    <div class="bx-top"><span class="bx-kick">${esc(t.group || "Setup")} · ${esc(catalog.shop_name || "Lamat")}</span><h1>${esc(t.name)}</h1>
      <p class="bx-meta">We bring everything and set it up at your place, park or venue</p></div>
    <figure class="bx-hero"><img src="${esc(setupImg(t))}" alt="${esc(t.name)}"><figcaption>Photo for inspiration. Your setup is styled in your theme and colours.</figcaption></figure>
    <div class="bx-grid">
      <div class="bx-main">
        <div class="bx-host"><span class="bx-hav"><img src="img/lamat-mark.webp" alt=""></span><div><b>Styled by the ${esc(catalog.shop_name || "Lamat")} decor team</b><span>We confirm every booking by call or WhatsApp</span></div></div>
        <ul class="bx-hl">
          <li>${BX_IC.van}<div><b>Set up for you</b><span>We bring the decor and have everything ready before your moment starts.</span></div></li>
          <li>${BX_IC.palette}<div><b>Your theme, your colours</b><span>Tell us the occasion and the colours you love. We style it around you.</span></div></li>
          <li>${BX_IC.cal}<div><b>${dep ? "Your date is held with a deposit" : "Nothing to pay today"}</b><span>${dep ? `Once we confirm, a ${money(dep)} deposit secures your date.` : "We confirm the details with you first, then you pay before the setup."}</span></div></li>
        </ul>
        ${t.desc ? `<section class="bx-sec"><h2>About this setup</h2><p>${esc(t.desc)}</p></section>` : ""}
        ${inc.length > 1 ? `<section class="bx-sec"><h2>What's included</h2><ul class="bx-inc">${inc.map(x => `<li>${BX_IC.check}${esc(x)}</li>`).join("")}</ul></section>` : ""}
        <section class="bx-sec"><h2>How booking works</h2><ol class="bx-steps">
          <li><b>Send your request</b><span>Choose a date, time and place. You don't pay anything yet.</span></li>
          <li><b>We confirm</b><span>We call or WhatsApp you to agree the details and the final price.</span></li>
          <li><b>${dep ? "Secure your date" : "Get ready"}</b><span>${dep ? `Pay the ${money(dep)} deposit by MoMo, card or cash. The rest is paid before the setup.` : "Pay before the setup by MoMo, card or cash."}</span></li>
          <li><b>Enjoy the moment</b><span>Everything is ready when you arrive, so you can simply celebrate.</span></li></ol></section>
        ${others.length ? `<section class="bx-sec"><h2>More setups</h2><div class="bx-more">${others.map(([x, j]) => `<button type="button" class="bx-mc" data-go="${j}"><img src="${esc(setupImg(x))}" alt="" loading="lazy"><b>${esc(x.name)}</b><span>${setupPrice(x)}</span></button>`).join("")}</div></section>` : ""}
      </div>
      <aside class="bx-card" id="bx-card"><form id="bk" novalidate>
        <input type="hidden" id="bt" value="${bookingIdx}">
        <div class="bx-price"><b>${t.from ? "<small>from</small> " : ""}${money(price)}</b><span>per setup</span></div>
        <div class="bx-box">
          <div class="bx-cell"><label for="bd">Date</label><input id="bd" type="date" min="${tomorrow}"></div>
          <div class="bx-cell"><label for="btm">Time</label><input id="btm" type="time" step="900"></div>
          <div class="bx-cell wide"><label for="bgs">Guests <small>(optional)</small></label><input id="bgs" type="number" min="1" max="999" inputmode="numeric" placeholder="How many people?"></div>
        </div>
        <label for="bl">Where should we set up?</label><input id="bl" maxlength="160" placeholder="Home, park or venue, e.g. East Legon">
        <label for="blm">Nearest landmark</label><input id="blm" maxlength="80" placeholder="e.g. Next to the Total filling station">
        <div class="bx-two"><div><label for="nm">Your name</label><input id="nm" autocomplete="name" value="${esc(d.name)}"></div>
          <div><label for="ph">Phone</label><input id="ph" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 000 0000" value="${esc(d.phone)}"></div></div>
        <label for="bn">Theme, colours or a special touch <small>(optional)</small></label><textarea id="bn" maxlength="400" rows="2" placeholder="e.g. Pink and gold, a surprise for my sister"></textarea>
        <div class="err" id="err"></div>
        <button class="btn bx-go" type="submit">Request to book</button>
        <p class="bx-free">You won't pay anything yet</p>
        <dl class="bx-break">
          <div><dt>Setup${t.from ? " (starting price)" : ""}</dt><dd>${money(price)}</dd></div>
          ${dep ? `<div><dt>Deposit to secure the date</dt><dd>${money(dep)}</dd></div><div><dt>Balance before the setup</dt><dd>${price > dep ? money(price - dep) : money(0n)}</dd></div>` : ""}
          <div class="tot"><dt>Total${t.from ? ", confirmed by phone" : ""}</dt><dd>${money(price)}</dd></div>
        </dl>
      </form></aside>
    </div>
    <div class="bx-bar"><div><b>${t.from ? "<small>from</small> " : ""}${money(price)}</b><span>${esc(t.name)}</span></div><button type="button" class="btn" id="bx-jump">Reserve</button></div>
  </div>`;
  $("#panel-body").scrollTop = 0;
  $("#panel-body").querySelectorAll("[data-go]").forEach(b => (b.onclick = () => { bookingIdx = Number(b.dataset.go); renderBooking(); }));
  $("#bx-jump").onclick = () => { $("#bx-card").scrollIntoView({ behavior: "smooth", block: "start" }); setTimeout(() => $("#bd").focus({ preventScroll: true }), 450); };
  wirePanel(); addressAssist($("#bl"));
  $("#bk").onsubmit = async e => {
    e.preventDefault();
    const err = $("#err"), t = list[Number($("#bt").value)], v = id => $("#" + id).value.trim();
    err.textContent = "";
    if (!v("bd") || v("bd") < tomorrow) return (err.textContent = "Please choose a date from tomorrow onwards.");
    if (!v("btm")) return (err.textContent = "Please choose a time.");
    if (v("bl").length < 3) return (err.textContent = "Please tell us where the setup will be.");
    if (v("blm").length < 3) return (err.textContent = "Please add a landmark near the location.");
    if (!v("nm")) return (err.textContent = "Please type your name.");
    if (v("ph").replace(/\D/g, "").length < 9) return (err.textContent = "Please type a phone number we can reach you on.");
    localStorage.setItem(DETAILS_KEY, JSON.stringify({ ...d, name: v("nm"), phone: v("ph") }));
    const day = new Date(v("bd") + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    if (DEMO) return (err.textContent = "This is the demo shop, so no booking is sent.");
    const btn = $("#bk button[type=submit]"); btn.disabled = true; btn.textContent = "Sending your booking…";
    let out;
    try {
      const human = await humanToken();
      out = await call("functions/v1/shop-orders/book", { human, setup: t.name, date: v("bd"), time: v("btm"), location: v("bl"), landmark: v("blm"), map: pinOf($("#bl")),
        guests: v("bgs"), customer: { name: v("nm"), phone: v("ph"), note: v("bn") } });
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; btn.textContent = "Send booking"; return; }
    visitSeen("book", { link: out.reference });
    const link = waNumber() ? waLink([`Hello ${catalog.shop_name || ""}, I just booked ${t.name} on the website.`, `Booking number: ${out.reference}`,
      `Date: ${day}, ${v("btm")}`, `Location: ${v("bl")} (near ${v("blm")})`, "", "Please let me know how to pay the deposit. Thank you."].join("\n")) : "";
    $("#panel-title").textContent = "Booking received";
    $("#panel-body").innerHTML = `<div class="thanks"><div class="tk-top"><div class="tick">✓</div><h3>Thank you, ${esc(v("nm"))}</h3>
      <p>We've received your booking for <b>${esc(t.name)}</b> on <b>${esc(day)}</b> at <b>${esc(v("btm"))}</b>. We'll call or WhatsApp you shortly to confirm the date${depOf(t) ? ` and arrange the <b>${money(depOf(t))}</b> deposit that secures it` : ""}.</p>
      <div class="tk-ref"><small>Your booking number</small><b>${esc(out.reference)}</b><small>Please keep this for your reference.</small></div></div>
      ${link ? `<a class="btn wa" href="${esc(link)}" target="_blank" rel="noopener">${WA_ICON()}Message us on WhatsApp</a>` : ""}
      <button class="btn ghost" data-close>Back to the shop</button><p class="tk-copy">© ${new Date().getFullYear()} Lamat Boxes and Decor. All rights reserved.</p></div>`;
    $("#panel-body").scrollTop = 0;
    wirePanel();
  };
}

/* ------------------------------------------------------------ address suggestions and "use my location" */
// OpenStreetMap only. Suggestions ask OpenStreetMap's search (Nominatim) straight from the customer's browser,
// once they pause typing (their rules allow about one search a second, so we wait and remember answers),
// with Photon as a backup when it answers. "Use my location" asks the phone for its position, names the
// nearest place, and adds a map pin so the rider can find the exact spot.
// (The shop's server can't do these lookups: both map services refuse requests from cloud servers.)
const GH_BOX = "-3.26,4.74,1.2,11.17";
const NOMI = "https://nominatim.openstreetmap.org";
const pinCoords = pin => { const m = /q=(-?[\d.]+),(-?[\d.]+)/.exec(pin || ""); return m ? [m[1], m[2]] : null; };
const pinOf = el => el.dataset.pin || "";
// The pin stays a Google Maps link: it is what riders open, and what the shop apps and bookings expect.
const pinLink = (lat, lon) => `https://maps.google.com/?q=${Number(lat).toFixed(6)},${Number(lon).toFixed(6)}`;
function withPin(el, max = 300, landmark = "") { // the address text, landmark and map pin, within max characters
  const pin = pinOf(el), text = el.value.trim() + (landmark ? ` · Landmark: ${landmark}` : "");
  return pin ? `${text.slice(0, max - pin.length - 8)} · Map: ${pin}` : text.slice(0, max);
}
function placeLabel(p) {
  const q = p.properties || {};
  const first = [q.name, [q.housenumber, q.street].filter(Boolean).join(" ")].filter(Boolean);
  return [...new Set([...first, q.district, q.locality, q.city || q.county, q.state].filter(Boolean))].join(", ");
}
const nomiLabel = x => [...new Set(String(x.display_name || "").split(", ").filter(p => p && p !== "Ghana" && !/^\d{5}$/.test(p)))].slice(0, 5).join(", ");
const withTimeout = (ms) => (typeof AbortSignal !== "undefined" && AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});
const placeCache = new Map();
let lastNomi = 0;
async function findPlaces(q) {
  const key = q.toLowerCase();
  if (placeCache.has(key)) return placeCache.get(key);
  const wait = 1100 - (Date.now() - lastNomi); // at most one OpenStreetMap search a second
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastNomi = Date.now();
  const nomi = fetch(`${NOMI}/search?format=jsonv2&countrycodes=gh&limit=6&accept-language=en&q=${encodeURIComponent(q)}`, withTimeout(12000))
    .then(r => r.json()).then(out => (out || []).map(x => ({ label: nomiLabel(x), c: [Number(x.lon), Number(x.lat)] })).filter(x => x.label && Number.isFinite(x.c[1]))).catch(() => []);
  const photon = fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&lang=en&lat=5.6&lon=-0.19&bbox=${GH_BOX}`, withTimeout(4000))
    .then(r => r.json()).then(out => (out.features || []).map(f => ({ label: placeLabel(f), c: f.geometry && f.geometry.coordinates })).filter(x => x.label && x.c)).catch(() => []);
  const a = await nomi; // OpenStreetMap's own search first; the backup is only waited for when it finds nothing
  const b = a.length ? [] : await photon;
  const seen = new Set();
  const list = [...a, ...b].filter(x => { const k = x.label.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 6);
  if (list.length) placeCache.set(key, list);
  return list;
}
async function nameOfPlace(lat, lon) {
  try {
    const r = await fetch(`${NOMI}/reverse?format=jsonv2&zoom=18&accept-language=en&lat=${lat}&lon=${lon}`, withTimeout(8000));
    const label = nomiLabel(await r.json());
    if (label) return label;
  } catch (e) { /* try the backup */ }
  try {
    const r = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=en`, withTimeout(4000));
    const f = ((await r.json()).features || [])[0];
    if (f) return placeLabel(f);
  } catch (e) { /* keep the pin even without a name */ }
  return "";
}
function addressAssist(el) {
  if (!el || el.dataset.assist) return;
  el.dataset.assist = "1"; el.setAttribute("autocomplete", "off");
  const box = document.createElement("div"); box.className = "addr-list"; box.hidden = true;
  const loc = document.createElement("button"); loc.type = "button"; loc.className = "addr-loc";
  loc.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/></svg>Use my current location`;
  const note = document.createElement("div"); note.className = "addr-pin";
  el.after(box); box.after(loc); loc.after(note);
  el.addEventListener("pinrefresh", () => showPin());
  const showPin = () => {
    const c = pinCoords(pinOf(el));
    if (!c) { note.innerHTML = ""; return; }
    const [lat, lon] = c.map(Number), d = 0.004;
    note.innerHTML = `<div class="gmap"><iframe title="Your location on the map" loading="lazy"
        src="https://www.openstreetmap.org/export/embed.html?bbox=${lon - d},${lat - d * .7},${lon + d},${lat + d * .7}&layer=mapnik&marker=${lat},${lon}"></iframe></div>
      <div class="gmap-row"><span>📍 Location pinned</span><a href="${esc(pinOf(el))}" target="_blank" rel="noopener">Open in Maps</a></div>`;
  };
  let timer, seq = 0;
  el.addEventListener("input", () => {
    if (el.dataset.pin && el.dataset.pinFor !== el.value) { delete el.dataset.pin; showPin(); }
    clearTimeout(timer);
    const q = el.value.trim();
    if (q.length < 3) { box.hidden = true; return; }
    box.innerHTML = `<div class="addr-none">Searching…</div>`; box.hidden = false;
    timer = setTimeout(async () => {
      const mine = ++seq;
      try {
        const list = await findPlaces(q);
        if (mine !== seq) return;
        if (!list.length) { box.innerHTML = `<div class="addr-none">No matches for “${esc(q)}”. Try your area or a nearby landmark, or use your current location below.</div>`; box.hidden = false; return; }
        box.innerHTML = list.map((x, i) => `<button type="button" data-i="${i}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="9.5" r="2.5" fill="currentColor"/></svg>${esc(x.label)}</button>`).join("")
          + `<div class="addr-by">© OpenStreetMap</div>`;
        box.hidden = false;
        box.querySelectorAll("button").forEach(b => (b.onmousedown = b.onclick = e => {
          e.preventDefault();
          const x = list[b.dataset.i];
          box.hidden = true; el.value = x.label;
          const [lon, lat] = x.c;
          el.dataset.pin = pinLink(lat, lon); el.dataset.pinFor = el.value;
          showPin(); el.focus();
        }));
      } catch (e) { if (mine === seq) box.hidden = true; }
    }, 700);
  });
  el.addEventListener("blur", () => setTimeout(() => (box.hidden = true), 250));
  loc.onclick = () => {
    if (!navigator.geolocation) return toast("Your browser can't share its location. Please type the address.");
    loc.disabled = true; note.textContent = "Finding your location…";
    navigator.geolocation.getCurrentPosition(async pos => {
      const { latitude: lat, longitude: lon } = pos.coords;
      const label = await nameOfPlace(lat, lon);
      const typed = el.value.trim();
      el.value = typed && !el.dataset.pin ? typed : label || typed || "My current location";
      el.dataset.pin = pinLink(lat, lon); el.dataset.pinFor = el.value;
      loc.disabled = false; showPin();
      if (!typed) toast("Location added. Add a landmark too.");
    }, err => {
      loc.disabled = false;
      note.textContent = err.code === 1 ? "Location is blocked. Allow it in your browser settings, or type the address." : "We couldn't get your location. Please type the address.";
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  };
  showPin();
}

/* ------------------------------------------------------------ hero: real product photos and a ticker of what we sell */
function renderHero() {
  const withPhoto = catalog.products.filter(p => photoUrl(p.image));
  const pick = [], cats = new Set(), hc = xmasOn() ? hamperCat() : "";
  if (hc) for (const p of withPhoto) if (p.category === hc && pick.length < 3) pick.push(p);
  if (pick.length) cats.add(hc);
  for (const p of withPhoto) if (!cats.has(p.category || "") && pick.length < 3) { cats.add(p.category || ""); pick.push(p); }
  for (const p of withPhoto) if (pick.length < 3 && !pick.includes(p)) pick.push(p);
  const price = p => { const sz = sizesOf(p); return money(sz.length ? sz.reduce((m, s) => toCents(s.price) < m ? toCents(s.price) : m, toCents(sz[0].price)) : toCents(p.price)); };
  $("#hero-art").innerHTML = pick.length ? `<div class="ha-glow"></div><div class="ha-ring"></div>
    ${pick.map((p, i) => `<figure class="ha ha${i + 1}"><img src="${esc(photoUrl(p.image))}" alt="" loading="${i ? "lazy" : "eager"}"><figcaption><b>${esc(p.name)}</b><span>${pricesDiffer(sizesOf(p)) ? "from " : ""}${price(p)}</span></figcaption></figure>`).join("")}
`
    : `<div class="disc"></div><img class="boxes" src="img/boxes.webp" alt=""><img class="bag" src="img/bag.webp" alt="">`;
  $("#hero-art").classList.toggle("photos", !!pick.length);
  if (hc) {
    $(".hero-eyebrow").textContent = "Christmas hampers · Gifts · Decor";
    $(".hero-copy h1").innerHTML = "Christmas hampers, <em>beautifully done.</em>";
    $("#hero-text").innerHTML = heroLine(onlineAvailable);
    const cta = $(".hero-actions .cta:not(.alt)");
    cta.textContent = "Shop hampers";
    cta.onclick = e => { e.preventDefault(); showCategory(hc); };
  }
  const trust = ["Custom branding", deliveryOn() ? "Delivery available" : "Gift-ready packing", "MoMo, card or cash"];
  $("#hero-trust").innerHTML = trust.map(t => `<li>${esc(t)}</li>`).join("");
  // The moving strip: a photo of each product and setup with its name and price; tap one to open it.
  const star = `<i aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.5c.6 5 2.4 8.4 10.5 10.5C14.4 14.1 12.6 17.5 12 22.5 11.4 17.5 9.6 14.1 1.5 12 9.6 9.9 11.4 6.5 12 1.5z"/></svg></i>`;
  const items = [
    ...catalog.products.filter(p => photoUrl(p.image)).map(p => ({ html: (attrs) => `<a class="tk-item" href="${esc(productPath(p))}" data-open="${esc(p.uid)}"${attrs}><img src="${esc(photoUrl(p.image))}" alt="" loading="lazy"><span><b>${esc(p.name)}</b><em>${pricesDiffer(sizesOf(p)) ? "<small>from</small> " : ""}${price(p)}</em></span></a>` })),
    ...bookTypes().map((t, i) => ({ t, i })).filter(x => setupImg(x.t)).map(({ t, i }) => ({ html: (attrs) => `<button type="button" class="tk-item" data-book="${i}"${attrs}><img src="${esc(setupImg(t))}" alt="" loading="lazy"><span><b>${esc(t.name)}</b><em>${setupPrice(t)}</em></span></button>` }))];
  const strip = $("#ticker");
  if (items.length) {
    strip.innerHTML = items.map(x => x.html("") + star).join("") + `<span aria-hidden="true" style="display:contents">${items.map(x => x.html(' tabindex="-1"') + star).join("")}</span>`;
    strip.style.animationDuration = `${Math.max(30, Math.round(items.length * 3.6))}s`;
    wireOpen(strip);
    strip.querySelectorAll("[data-book]").forEach(b => (b.onclick = () => openBooking(Number(b.dataset.book))));
  } else $(".ticker").hidden = true;
  // Hold a finger on the ribbon to stop it and read; it moves on when you let go.
  const tk = $(".ticker");
  if (tk && !tk.dataset.hold) {
    tk.dataset.hold = "1";
    const on = () => tk.classList.add("hold"), off = () => tk.classList.remove("hold");
    tk.addEventListener("pointerdown", on);
    ["pointerup", "pointercancel", "pointerleave"].forEach(ev => tk.addEventListener(ev, off));
  }
}

/* ------------------------------------------------------------ smart search with suggestions */
// Matches whole words, word starts and small typos ("hamper" finds "Hampers", "papr bag" finds "Paper bag").
const norm = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
function edits(a, b, max) { // Levenshtein distance, giving up past max
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); best = Math.min(best, cur[j]); }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function matchScore(text, query) {
  const q = norm(query); if (!q) return 1;
  const hay = norm(text), words = hay.split(" ");
  let score = hay.startsWith(q) ? 5 : hay.includes(q) ? 3 : 0;
  for (const w of q.split(" ")) {
    if (words.some(h => h === w)) score += 4;
    else if (words.some(h => h.startsWith(w))) score += 3;
    else if (hay.includes(w)) score += 2;
    else if (w.length >= 3 && words.some(h => edits(w, h.slice(0, w.length), w.length >= 6 ? 2 : 1) <= (w.length >= 6 ? 2 : 1) || edits(w, h, w.length >= 6 ? 2 : 1) <= (w.length >= 6 ? 2 : 1))) score += 1;
    else return 0;
  }
  return score;
}
const productText = p => `${p.name} ${p.category || ""} ${sizesOf(p).map(z => z.name).join(" ")} ${insideOf(p).join(" ")}`;
const productMatches = (p, q) => matchScore(productText(p), q) > 0;
function minPrice(p) { const sz = sizesOf(p); return sz.length ? sz.reduce((m, z) => toCents(z.price) < m ? toCents(z.price) : m, toCents(sz[0].price)) : toCents(p.price); }
function hl(name, q) { // bold the typed words inside the name
  let out = esc(name);
  for (const w of norm(q).split(" ").filter(x => x.length > 1)) out = out.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"), "<mark>$1</mark>");
  return out;
}
let sgItems = [], sgIndex = -1;
function renderSuggest() {
  const box = $("#suggest"), q = $("#search").value;
  if (norm(q).length < 1) { box.hidden = true; return; }
  const prods = catalog.products.map(p => ({ p, s: matchScore(productText(p), q) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 6);
  const setups = bookTypes().map((t, i) => ({ t, i, s: matchScore(`${t.name} ${t.group || ""} ${t.desc || ""}`, q) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2);
  const total = catalog.products.filter(p => productMatches(p, q)).length;
  sgItems = [...prods.map(x => ({ kind: "p", p: x.p })), ...setups.map(x => ({ kind: "b", t: x.t, i: x.i }))];
  sgIndex = -1;
  box.innerHTML = sgItems.length ? sgItems.map((x, n) => x.kind === "p"
      ? `<button type="button" class="sg" data-n="${n}"><span class="sg-ph">${photoUrl(x.p.image) ? `<img src="${esc(photoUrl(x.p.image))}" alt="">` : iconFor(x.p.name, x.p.category)}</span>
          <span class="sg-tx"><b>${hl(x.p.name, q)}</b><small>${esc(x.p.category || "Product")}${sizesOf(x.p).length > 1 ? ` · ${sizesOf(x.p).length} sizes` : ""}</small></span><span class="sg-pr">${pricesDiffer(sizesOf(x.p)) ? "<small>from</small> " : ""}${money(minPrice(x.p))}</span></button>`
      : `<button type="button" class="sg" data-n="${n}"><span class="sg-ph sg-bk">✦</span><span class="sg-tx"><b>${hl(x.t.name, q)}</b><small>Book a ${esc((x.t.group || "decor").toLowerCase())} setup</small></span><span class="sg-pr">${x.t.from ? "<small>from</small> " : ""}${money(toCents(x.t.price))}</span></button>`).join("")
      + (total > prods.length ? `<button type="button" class="sg-all" data-all>See all ${total} results</button>` : "")
    : `<div class="sg-none">No products match “${esc(q)}”. Try <button type="button" data-try="bag">bag</button>, <button type="button" data-try="box">box</button> or <button type="button" data-try="hamper">hamper</button>.</div>`;
  box.hidden = false;
  box.querySelectorAll("[data-n]").forEach(b => (b.onmousedown = e => { e.preventDefault(); pickSuggest(Number(b.dataset.n)); }));
  box.querySelectorAll("[data-all]").forEach(b => (b.onmousedown = e => { e.preventDefault(); box.hidden = true; $("#products").scrollIntoView({ behavior: "smooth" }); }));
  box.querySelectorAll("[data-try]").forEach(b => (b.onmousedown = e => { e.preventDefault(); $("#search").value = b.dataset.try; $("#search").dispatchEvent(new Event("input")); }));
}
function pickSuggest(n) {
  const x = sgItems[n]; if (!x) return;
  $("#suggest").hidden = true; $("#search").blur();
  if (x.kind === "b") return openBooking(x.i);
  return openProduct(x.p.uid);
  filter.category = ""; renderChips();
  $("#search").value = x.p.name; filter.search = x.p.name; renderProducts();
  const card = document.querySelector(`.card[data-uid="${CSS.escape(x.p.uid)}"]`);
  if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash"); }
}
function wireSearch() {
  const inp = $("#search");
  inp.setAttribute("autocomplete", "off"); inp.setAttribute("role", "combobox"); inp.setAttribute("aria-controls", "suggest"); inp.setAttribute("aria-expanded", "false");
  inp.insertAdjacentHTML("afterend", `<div id="suggest" class="suggest" role="listbox" hidden></div>`);
  inp.oninput = () => { filter.search = inp.value; renderProducts(); renderSuggest(); };
  inp.onfocus = () => {
    if (innerWidth < 760) window.scrollTo({ top: inp.getBoundingClientRect().top + scrollY - 80, behavior: "smooth" });
    if (inp.value.trim()) renderSuggest();
  };
  inp.onblur = () => setTimeout(() => ($("#suggest").hidden = true), 150);
  new MutationObserver(() => inp.setAttribute("aria-expanded", String(!$("#suggest").hidden))).observe($("#suggest"), { attributes: true, attributeFilter: ["hidden"] });
  inp.onkeydown = e => {
    const btns = [...$("#suggest").querySelectorAll("[data-n]")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!btns.length) return; e.preventDefault();
      sgIndex = (sgIndex + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length;
      btns.forEach((b, i) => b.classList.toggle("on", i === sgIndex));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (sgIndex >= 0) pickSuggest(sgIndex); else { $("#suggest").hidden = true; inp.blur(); $("#products").scrollIntoView({ behavior: "smooth" }); }
    } else if (e.key === "Escape") $("#suggest").hidden = true;
  };
}

/* ------------------------------------------------------------ start */
$("#logo").innerHTML = LOGO;
$("#year").textContent = new Date().getFullYear();
$("#logo-foot").innerHTML = LOGO;
$("#open-basket").onclick = () => openPanel("basket");
/* ------------------------------------------------------------ shop assistant */
// Lamin, the shop's assistant: an original illustrated avatar (blinks, nods, and talks while she types).
const LAMIN = (cls = "") => `<svg class="lamin ${cls}" viewBox="0 0 64 64" aria-hidden="true">
  <defs><clipPath id="lmc${cls}"><circle cx="32" cy="32" r="32"/></clipPath>
    <linearGradient id="lmbg${cls}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFE3EE"/><stop offset="1" stop-color="#F7C6DA"/></linearGradient></defs>
  <g clip-path="url(#lmc${cls})">
    <rect width="64" height="64" fill="url(#lmbg${cls})"/>
    <g class="lm-body"><path d="M8 64c1.5-11 10-17.5 24-17.5S54.5 53 56 64z" fill="#4A0A6E"/><path d="M24 47.6 32 57l8-9.4-3-1.2L32 52l-5-5.6z" fill="#F45C9A"/><path d="M27 46.4 32 52l5-5.6" fill="#FFE3EE"/></g>
    <g class="lm-head">
      <circle cx="32" cy="10.5" r="8.5" fill="#24130F"/>
      <g class="lm-hat"><path d="M21 15.5C23 6 29 1.5 37 2.5c4 .5 6.5 3.5 6 7.5l-3-.6c0-2.6-2-4.3-4.6-4C30.5 6 27 10 26.6 15.5z" fill="#E11D48"/><rect x="19.5" y="13.4" width="25" height="5" rx="2.5" fill="#fff"/><circle cx="43" cy="11" r="2.6" fill="#fff"/></g><path d="M24.5 13.5q7.5-4 15 0" stroke="#D6085E" stroke-width="3.2" fill="none" stroke-linecap="round"/>
      <path d="M17 34c-3-11 3-21 15-21s18 10 15 21c-1 3.5-3.6 5.2-5.2 5.2V27H22.2v12.2C20.6 39.2 18 37.5 17 34z" fill="#24130F"/>
      <rect x="28.6" y="38" width="6.8" height="9" rx="3" fill="#6E4129"/>
      <path d="M21 27.5c0-6.8 4.8-11 11-11s11 4.2 11 11c0 8.4-5 14.3-11 14.3S21 35.9 21 27.5z" fill="#8B5A3C"/>
      <path d="M21.2 25.8c2-6.2 6-9.2 10.8-9.2 2.4 0 4.6.6 6.4 2-3.4.4-7.6 2.4-10 5.6-2.6-.4-5 .2-7.2 1.6z" fill="#24130F"/>
      <circle cx="20.6" cy="34.2" r="1.7" fill="#F6A814"/><circle cx="43.4" cy="34.2" r="1.7" fill="#F6A814"/>
      <path d="M24.8 25.2q2.4-1.5 4.8 0M34.4 25.2q2.4-1.5 4.8 0" stroke="#24130F" stroke-width="1.25" fill="none" stroke-linecap="round"/>
      <g class="lm-eyes"><ellipse cx="27.2" cy="28.8" rx="1.6" ry="1.9" fill="#24130F"/><ellipse cx="36.8" cy="28.8" rx="1.6" ry="1.9" fill="#24130F"/>
        <circle cx="27.8" cy="28.2" r=".5" fill="#fff"/><circle cx="37.4" cy="28.2" r=".5" fill="#fff"/></g>
      <ellipse cx="24.2" cy="32.8" rx="2.2" ry="1.3" fill="#E04A7E" opacity=".28"/><ellipse cx="39.8" cy="32.8" rx="2.2" ry="1.3" fill="#E04A7E" opacity=".28"/>
      <path d="M31.4 30q.7 2.2-.4 3.1" stroke="#6B4029" stroke-width=".95" fill="none" stroke-linecap="round"/>
      <g class="lm-mouth"><path d="M27.8 34.9Q32 39.8 36.2 34.9Q32 35.9 27.8 34.9z" fill="#7A1236"/><path d="M28.7 35.2Q32 36.1 35.3 35.2L35 36Q32 36.9 29 36z" fill="#fff"/></g>
    </g>
  </g></svg>`;

// Answers common questions from the live catalogue (products, prices, setups, delivery, payment)
// and hands the customer over to the shop's WhatsApp, with their question already typed, for anything else.
const BOT_STOP = new Set("a an the i im i'm me my we you your u do does did can could would will is are was be have has of for to in on at with and or any some what whats what's which how much many price prices cost costs sell selling sold get want need looking look please pls hi hello hey there about it its it's this that these those available have got show tell".split(" "));
let botLog = [], botOpen = false, botMisses = 0;
function botWa(text) { return waNumber() ? waLink(text) : ""; }
function botFind(q) {
  const words = norm(q).split(" ").filter(w => w.length > 2 && !BOT_STOP.has(w));
  if (!words.length) return [];
  return catalog.products.map(p => ({ p, s: words.reduce((a, w) => a + matchScore(productText(p), w), 0) }))
    .filter(x => x.s >= 3).sort((a, b) => b.s - a.s).filter((x, i, all) => x.s >= all[0].s * .7).slice(0, 4).map(x => x.p);
}
function botAnswer(raw) {
  const q = ` ${norm(raw)} `, has = (...w) => w.some(x => q.includes(x)), c = contact();
  const handoff = `Chat with us on WhatsApp`;
  const out = { text: "", items: [], setups: [], wa: "" };
  if (has(" hi ", " hello ", " hey ", "good morning", "good afternoon", "good evening") && q.trim().split(" ").length <= 3)
    return { text: "Hello! 👋 How can I help you today? You can ask me about prices, delivery, payment, custom branding or booking a decor or picnic setup." };
  if (has("thank", "thanks", " ok ", "okay", "great")) return { text: "You're welcome! Is there anything else I can help you with?" };
  if (has("human", "person", "agent", "someone", "talk to", "speak", "call you", "whatsapp", "phone number", "contact", "staff", "manager", "real "))
    return { text: `Of course. ${c.phone ? `You can call us on <b>${esc(c.phone)}</b>, or ` : ""}choose how you'd like to reach our team:`, handoff: true };
  if (has("track", "status", "my order", "where is", "order number", "reference", "not received", "late", "delay"))
    return { text: "Sorry for any wait. Our team can check your order straight away. Have your order number ready:", handoff: true, wa: `Hello, I'd like to check on my order. My order number is: ` };
  if (has("refund", "complain", "damaged", "broken", "wrong item", "problem", "issue", "return"))
    return { text: "I'm sorry to hear that. Let me get you to a member of our team so we can sort it out quickly. Have your order number ready, and a photo if you can.", handoff: true, wa: `Hello, I have a problem with my order. ` };
  if (has("deliver", "delivery", "shipping", "ship ", "dispatch", "send it", "rider", "come to", "bring")) {
    const d = dset();
    const t = d.mode === "free" ? "Yes, we deliver, and delivery is <b>free</b>."
      : d.mode === "flat" ? `Yes, we deliver. Delivery is <b>${money(toCents(d.flat_fee))}</b>.`
      : d.mode === "areas" ? `Yes, we deliver. Fees depend on your area:<ul>${(d.areas || []).slice(0, 12).map(a => `<li>${esc(a.name)}: <b>${money(toCents(a.fee))}</b></li>`).join("")}</ul>`
      : d.mode === "rider" ? "Yes, we deliver by rider. The fee depends on where you are: we confirm it when we call, and you pay it on delivery."
      : "Right now orders are for pickup at the shop. Message us on WhatsApp if you need help getting your order to you.";
    return { text: `${t} At checkout, add your address and a landmark, or tap “Use my current location” so the rider finds you easily.`, wa: deliveryOn() ? "" : raw };
  }
  if (has("pay", "momo", "mobile money", "card", "cash", "visa", "mastercard", "paystack", "bank")) {
    const ways = [onlineAvailable ? "pay online now with MoMo or card" : "", momoSet() ? `send MoMo to <b>${esc(momoSet().number)}</b> (${esc(momoSet().name || "")})` : "", `pay with cash, MoMo or card when you ${deliveryOn() ? "collect or on delivery" : "collect"}`].filter(Boolean);
    return { text: `You can ${ways.join(", or ")}. Choose what suits you at checkout.` };
  }
  const bt = bookTypes();
  if (bt.length && has("book", "decor", "picnic", "setup", "set up", "birthday", "proposal", "anniversary", "party", "event", "balloon", "surprise", "baby shower", "celebrat")) {
    const words = norm(raw).split(" ").filter(w => w.length > 3 && !BOT_STOP.has(w) && !["book", "booking", "setup", "decor", "picnic"].includes(w));
    let pick = bt.map((t, i) => ({ t, i, s: words.reduce((a, w) => a + matchScore(`${t.name} ${t.group} ${t.desc || ""}`, w), 0) }));
    if (pick.some(x => x.s > 0)) pick = pick.filter(x => x.s > 0).sort((a, b) => b.s - a.s);
    return { text: "We'd love to set that up for you! Here are our setups. Tap one to pick your date, time and place:", setups: pick.slice(0, 4).map(x => x.i) };
  }
  if (has("custom", "logo", "brand", "print", "personali", "my name", "design", "bulk", "wholesale", "large order", "quantity"))
    return { text: "Yes, we do custom branded bags and boxes with your logo, and bulk orders for businesses. Send us your logo, the item, size and quantity on WhatsApp and we'll send you a quote.", wa: `Hello, I'd like a quote for custom branded packaging. ` };
  if (has("open", "hours", "close", "time", "located", "location", "address", "where are you", "shop at", "visit"))
    return { text: `${c.address ? `We're at <b>${esc(c.address)}</b>. ` : ""}${c.hours ? `Our hours: <b>${esc(c.hours)}</b>. ` : ""}You can order online any time. For directions or opening hours, message us on WhatsApp.`, wa: raw };
  const found = botFind(raw);
  if (found.length) return { text: found.length === 1 ? "Here's what I found:" : "Here are some items that match:", items: found };
  if (has("price", "cost", "how much", "catalog", "products", "what do you sell", "sell"))
    return { text: `We sell ${categories().slice(0, 6).map(esc).join(", ").toLowerCase()}${bt.length ? ", plus decor and picnic setups" : ""}. Tell me what you're looking for, like “gift box” or “paper bag”, and I'll show you prices.` };
  return { text: "I'm not sure about that one, but our team can help. Tap below to send your question to us on WhatsApp.", wa: raw, miss: true };
}
/* ---------- live chat with the team (staff reply from the staff app's Chats tab) ---------- */
const CHAT_KEY = "shopweb.chat.v1";
const LIVE_IC = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.5 5.5a3 3 0 0 1 0 5.5M17.5 14.2A5.5 5.5 0 0 1 20.5 19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
let live = null, liveForm = false, liveSeen = new Set(), liveTimer = null, liveWaitNote = false, liveSentAt = 0;
try { live = JSON.parse(localStorage.getItem(CHAT_KEY) || "null"); } catch (e) { live = null; }
const botSummary = () => "Hello, I was chatting on your website. " + botLog.filter(m => m.me).slice(-3).map(m => m.text).join(" / ");
function liveFormHtml() {
  const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  return `<form class="bm lv-form" id="lv-f"><b>Chat with our team</b><span class="muted">So we can reach you if the chat drops.</span>
    <input id="lv-nm" maxlength="80" placeholder="Your name" autocomplete="name" value="${esc(d.name)}">
    <input id="lv-ph" type="tel" inputmode="tel" maxlength="20" placeholder="Phone number" autocomplete="tel" value="${esc(d.phone)}">
    <div class="err" id="lv-err"></div><button class="btn" id="lv-go">Start chat</button></form>`;
}
async function liveStart() {
  const name = $("#lv-nm").value.trim(), phone = $("#lv-ph").value.trim(), err = $("#lv-err");
  if (!name) return (err.textContent = "Please type your name.");
  if (phone.replace(/\D/g, "").length < 9) return (err.textContent = "Please type a phone number we can reach you on.");
  const mine = botLog.filter(m => m.me).map(m => m.text);
  const message = mine.slice(-3).join("\n") || "Hello, I'd like to talk to someone.";
  $("#lv-go").disabled = true; err.textContent = "";
  try {
    const human = await humanToken();
    const out = await call("functions/v1/shop-orders/chat-start", { human, name, phone, message, page: location.pathname,
      transcript: botLog.filter(m => !m.typing && !m.sys).slice(-12).map(m => ({ from: m.me ? "customer" : "assistant", text: String(m.text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() })) });
    live = { id: out.id, token: out.token, name }; visitSeen("chat", { link: out.id });
    localStorage.setItem(CHAT_KEY, JSON.stringify(live));
    const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}"); localStorage.setItem(DETAILS_KEY, JSON.stringify({ ...d, name, phone }));
    liveForm = false; liveSentAt = Date.now(); liveWaitNote = false;
    botLog.push({ sys: true, text: `You're now chatting with the Lamat team. We've passed on your messages, and someone will reply here shortly.` });
    liveSeen = new Set(); botRender(); livePoll(true); liveSchedule();
  } catch (e) { err.textContent = e.message; $("#lv-go").disabled = false; }
}
async function liveSend(text) {
  botRender();
  liveSentAt = Date.now();
  try { await call("functions/v1/shop-orders/chat-send", { id: live.id, token: live.token, text }); livePoll(); }
  catch (e) { botLog.push({ sys: true, text: esc(e.message) }); if (/ended/.test(e.message)) liveEnd(true); botRender(); }
}
async function livePoll(first = false) {
  if (!live) return;
  let out;
  try { out = await call("functions/v1/shop-orders/chat-poll", { id: live.id, token: live.token }); }
  catch (e) { if (/ended/.test(e.message)) liveEnd(true); return; }
  let fresh = 0;
  for (const m of out.messages || []) {
    if (liveSeen.has(m.id)) continue;
    liveSeen.add(m.id);
    if (first) continue; // already shown before the chat started, or on an earlier visit
    if (m.from === "staff") { botLog.push({ staff: m.name, text: m.text }); fresh++; }
  }
  if (first && botLog.length <= 1) { // a returning visitor: show the whole conversation again
    botLog = [{ sys: true, text: "You're chatting with the Lamat team." }]; liveSentAt = Date.now();
    for (const m of out.messages || []) botLog.push(m.from === "staff" ? { staff: m.name, text: m.text } : { me: true, text: m.text });
    fresh = 0;
  }
  if (out.status === "closed" && out.closed_by === "timeout") { // closed after 5 minutes with no messages
    botLog.push({ sys: true, text: "This chat closed after 5 minutes without messages. Lamin is here again, and you can start a new chat with the team any time." });
    if (waNumber()) botLog.push({ text: "Still need help? Continue on WhatsApp:", handoff: true, wa: botSummary() });
    if (!botOpen) $("#bot-fab").classList.add("ping");
    return liveEnd(true);
  }
  if (out.status === "closed" && !live.closedShown) { live.closedShown = true; botLog.push({ sys: true, text: "Our team has closed this chat. Send a message any time to open it again." }); fresh++; }
  const waited = Date.now() - liveSentAt > 3 * 60000 && !(out.messages || []).slice(-1).some(m => m.from === "staff");
  if (waited && !liveWaitNote && waNumber()) { liveWaitNote = true; botLog.push({ text: "Our team may be busy right now. You can wait here, or continue on WhatsApp:", handoff: true, wa: botSummary() }); fresh++; }
  if (fresh || first) botRender();
  if (fresh && !botOpen) $("#bot-fab").classList.add("ping");
}
function liveSchedule() { clearTimeout(liveTimer); if (!live) return; liveTimer = setTimeout(async () => { await livePoll(); liveSchedule(); }, botOpen ? 4000 : 20000); }
function liveEnd(silent = false) {
  live = null; localStorage.removeItem(CHAT_KEY); clearTimeout(liveTimer);
  if (!silent) botLog.push({ sys: true, text: "Chat ended. Lamin here again: ask me anything." });
  botRender(); botHead();
}
// The chat button flips to a light style while it sits over a section of its own dark purple (the hero,
// the footer, the header), so it never blends in.
function fabContrast() {
  const fab = $("#bot-fab"); let busy = false;
  const dark = el => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (e.matches(".deal-main, .hero-b, footer, header.top, .ticker, .bk-hero, [data-dark]")) return true;
      const st = getComputedStyle(e), g = /gradient/.test(st.backgroundImage) && /rgba?\([^)]*\)/.exec(st.backgroundImage);
      const c = g ? g[0] : st.backgroundColor, m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(c);
      if (m && (m[4] === undefined || Number(m[4]) > .5)) return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255 < .45;
    }
    return false;
  };
  const check = () => {
    busy = false;
    if (!fab.isConnected || !fab.getClientRects().length) return;
    const r = fab.getBoundingClientRect();
    fab.style.pointerEvents = "none";
    const under = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).find(e => e !== fab && !fab.contains(e) && !e.closest("#bot"));
    fab.style.pointerEvents = "";
    fab.classList.toggle("on-dark", !!under && dark(under));
  };
  const soon = () => { if (!busy) { busy = true; requestAnimationFrame(check); } };
  addEventListener("scroll", soon, { passive: true }); addEventListener("resize", soon);
  setTimeout(check, 400); setInterval(soon, 1500);
}
function botHead() {
  $("#bot").classList.toggle("live", !!live);
  $("#bot-sub").innerHTML = live ? `<i></i>Live with our team <button id="bot-end">End chat</button>` : `<i></i>Lamat assistant · replies instantly`;
  if ($("#bot-end")) $("#bot-end").onclick = () => liveEnd();
  $("#bot-title").textContent = live ? "Lamat team" : "Lamin";
  $("#bot-in").placeholder = live ? "Type a message…" : "Type your question…";
}

function botRender() {
  const box = $("#bot-msgs");
  box.innerHTML = botLog.map(m => m.me ? `<div class="bm me">${esc(m.text)}</div>` : m.sys ? `<div class="bm-sys">${m.text}</div>` : m.staff != null ? `<div class="bm staff"><small>${esc(m.staff || "Lamat team")}</small>${esc(m.text)}</div>` : `<div class="bm bot-said${m.typing ? " typing" : ""}">${m.text}
    ${(m.items || []).map(p => `<button class="bm-item" data-uid="${esc(p.uid)}">${photoUrl(p.image) ? `<img src="${esc(photoUrl(p.image))}" alt="">` : `<span class="ic">${iconFor(p.name, p.category)}</span>`}<span><b>${esc(p.name)}</b><small>${pricesDiffer(sizesOf(p)) ? "from " : ""}${money(minPrice(p))}</small></span><i>View</i></button>`).join("")}
    ${(m.setups || []).map(i => { const t = bookTypes()[i]; return t ? `<button class="bm-item" data-book="${i}"><span class="ic bk">✦</span><span><b>${esc(t.name)}</b><small>${setupPrice(t).replace(/<[^>]+>/g, "")}</small></span><i>Book</i></button>` : ""; }).join("")}
    ${m.wa != null && m.wa !== "" && waNumber() && !m.handoff ? `<a class="bm-wa" href="${esc(botWa(m.wa))}" target="_blank" rel="noopener">${WA_ICON()}Chat with us on WhatsApp</a>` : ""}
    ${m.handoff ? `<div class="bm-hand">${live ? "" : `<button class="bm-live" data-live>${LIVE_IC}Chat live with our team here</button>`}${waNumber() ? `<a class="bm-wa" href="${esc(botWa(m.wa || botSummary()))}" target="_blank" rel="noopener">${WA_ICON()}Continue on WhatsApp</a>` : ""}</div>` : ""}</div>`).join("")
    + (liveForm ? liveFormHtml() : "");
  box.querySelectorAll("[data-uid]").forEach(b => (b.onclick = () => { const p = catalog.products.find(x => x.uid === b.dataset.uid); if (!p) return; toggleBot(false); sgItems = [{ kind: "p", p }]; pickSuggest(0); }));
  box.querySelectorAll("[data-book]").forEach(b => (b.onclick = () => { toggleBot(false); openBooking(Number(b.dataset.book)); }));
  box.querySelectorAll("[data-live]").forEach(b => (b.onclick = () => { liveForm = true; botRender(); const f = $("#lv-nm"); if (f) f.focus(); }));
  if ($("#lv-f")) $("#lv-f").onsubmit = e => { e.preventDefault(); liveStart(); };
  box.scrollTop = box.scrollHeight;
  $("#bot").classList.toggle("talking", botLog.some(m => m.typing));
  botHead();
}
function botSay(text) {
  if (!text.trim()) return;
  botLog.push({ me: true, text: text.trim() });
  botLog.push({ typing: true, text: `<span class="dots"><i></i><i></i><i></i></span>` }); botRender();
  if (live) { botLog.pop(); return liveSend(text.trim()); }
  setTimeout(() => {
    botLog.pop();
    const a = botAnswer(text);
    if (a.miss) botMisses++;
    const upset = /not help|useless|annoy|angry|frustrat|urgent|asap|still waiting|nobody|no one|terrible|bad service|disappoint|scam|cheat|!!/i.test(text);
    const lots = text.trim().length > 220 || (text.match(/\?/g) || []).length >= 3;
    if (!a.handoff && (botMisses >= 2 || upset || lots)) {
      a.text += `<p class="bm-esc">${upset ? "I'm sorry about this." : "It sounds like there's a lot to sort out."} A member of our team can help you directly:</p>`;
      a.handoff = true; delete a.wa;
    }
    botLog.push(a); botRender();
  }, 550);
}
function toggleBot(open = !botOpen) {
  botOpen = open; $("#bot").classList.toggle("open", open); $("#bot-fab").setAttribute("aria-expanded", open);
  if (open) $("#bot-fab").classList.remove("ping");
  if (live) liveSchedule();
  if (open && !botLog.length && live) { botLog.push({ sys: true, text: "Loading your chat…" }); livePoll(true); }
  if (open && !botLog.length) { botLog.push({ text: `Hi! 👋 I'm <b>Lamin</b>, your ${esc(catalog.shop_name || "shop")} assistant. Ask me about prices, delivery, payment, custom branding or booking a setup.` }); botRender(); }
  if (open) setTimeout(() => $("#bot-in").focus(), 50);
}
function wireBot() {
  document.body.insertAdjacentHTML("beforeend", `<button id="bot-fab" class="bot-fab" aria-label="Chat with Lamin" aria-expanded="false" aria-controls="bot">
      <span class="fab-av">${LAMIN("fab")}</span><span class="fab-tx">Chat with Lamin</span></button>
    <section id="bot" class="bot" role="dialog" aria-label="Chat with Lamin">
      <header><span class="bot-av">${LAMIN("head")}</span><span><b id="bot-title">Lamin</b><small id="bot-sub"><i></i>Lamat assistant · replies instantly</small></span><button class="x" id="bot-x" aria-label="Close chat">×</button></header>
      <div id="bot-msgs" class="bot-msgs" aria-live="polite"></div>
      <div class="bot-quick">${["Prices", "Delivery", "Payment", "Book a setup", "Custom logo", "Talk to a person"].map(t => `<button>${t}</button>`).join("")}</div>
      <form id="bot-f" class="bot-f"><input id="bot-in" maxlength="300" placeholder="Type your question…" autocomplete="off" aria-label="Your question"><button aria-label="Send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg></button></form>
    </section>`);
  $("#bot-fab").onclick = () => toggleBot();
  fabContrast();
  $("#bot-x").onclick = () => toggleBot(false);
  $("#bot").querySelectorAll(".bot-quick button").forEach(b => (b.onclick = () => botSay({ "Prices": "What are your prices?", "Delivery": "Do you deliver?", "Payment": "How can I pay?", "Book a setup": "I want to book a decor setup", "Custom logo": "Can you print my logo on bags?", "Talk to a person": "I want to talk to a person" }[b.textContent])));
  if (live) { botRender(); livePoll(true); liveSchedule(); }
  $("#bot-f").onsubmit = e => { e.preventDefault(); const v = $("#bot-in").value; $("#bot-in").value = ""; botSay(v); };
}

/* Festive season (1 December to 6 January): a greeting bar, twinkling lights under the menu, gentle snow in the
   banner, and Santa hats on the cart and on Lamin. Everything goes back to normal by itself afterwards, and the
   moving "What we sell" ribbon moves up under the menu in the lights' place (preview with ?offseason). */
function festive() {
  const d = new Date(), m = d.getMonth(), day = d.getDate();
  const on = !params.has("offseason") && (params.has("festive") || m === 11 || (m === 0 && day <= 6));
  if (!on) { // after the season the moving ribbon takes the lights' place, right under the menu
    document.body.classList.add("offseason");
    const tk = document.querySelector(".ticker"), top = document.querySelector("header.top");
    if (tk && top) top.after(tk);
    return;
  }
  document.body.classList.add("festive");
  const xmas = m === 11 && day <= 25, bar = $("#fest-bar"); // the bar itself is written in index.html
  if (xmas && bar) bar.querySelector("a").onclick = e => { const hc = hamperCat(); if (hc) { e.preventDefault(); showCategory(hc); } };
  const lights = document.createElement("div"); lights.className = "fest-lights"; lights.setAttribute("aria-hidden", "true");
  lights.innerHTML = Array.from({ length: 40 }, (_, i) => `<i style="--d:${(i % 5) * .35}s"></i>`).join("");
  document.querySelector(".catnav").append(lights);
  const hat = `<svg class="fest-hat" viewBox="0 0 32 26" aria-hidden="true"><path d="M5 21C7 10 13 3 22 4c4 .5 6 4 5 8l-3-1c0-3-2-5-5-4.5C14 7.3 11 13 10.5 21z" fill="#E11D48"/><rect x="2.5" y="19" width="12" height="5" rx="2.5" fill="#fff"/><circle cx="26.5" cy="12.5" r="3" fill="#fff"/></svg>`;
  document.querySelector(".cart-ic")?.insertAdjacentHTML("beforeend", hat);
  const snow = () => { const h = document.querySelector(".deal-main"); if (h && !h.querySelector(".fest-snow")) h.insertAdjacentHTML("afterbegin", `<div class="fest-snow" aria-hidden="true"><i></i><i></i><i></i></div>`); };
  snow(); setTimeout(snow, 1500);
}

/* ------------------------------------------------------------ branded packaging quote
   Businesses ask for bags or boxes with their logo. The form gathers what the team needs to price it and
   sends it as a WhatsApp message (the logo goes in the same chat), so nothing new is stored online. */
/* WhatsApp messages laid out like a receipt: a bold heading, then lined-up rows in WhatsApp's fixed-width
   text (``` ... ```), split by rules. WhatsApp shows *text* as bold and ``` blocks in a typewriter font. */
const RULE = "-".repeat(28);
function waReceipt({ title, sub = "", ref = "", sections = [], total = "", notes = "", foot = "" }) {
  const row = (k, v) => { k = String(k); v = String(v); const room = 28 - k.length - 1; return v.length <= room ? k + " ".repeat(28 - k.length - v.length) + v : `${k}\n${v.padStart(28)}`; };
  const day = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const body = sections.map(rows => rows.filter(r => r && r[1] !== "" && r[1] != null).map(([k, v]) => row(k, v)).join("\n")).filter(Boolean);
  return [`*${(catalog.shop_name || "Lamat Boxes and Decor").toUpperCase()}*`, `*${title}*${sub ? `\n_${sub}_` : ""}`, "",
    "```", row(ref ? `Ref ${ref}` : "Date", day), RULE, body.join("\n" + RULE + "\n"), ...(total ? [RULE, row("TOTAL", total)] : []), RULE, "```",
    ...(notes ? ["", `*Notes:* ${notes}`] : []), ...(foot ? ["", foot] : [])].join("\n");
}
function openQuote() {
  view = "quote"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  $("#panel-title").textContent = "Get a quote";
  const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  const opt = (name, list) => list.map((x, i) => `<label><input type="radio" name="${name}" value="${esc(x)}"${i ? "" : " checked"}> ${esc(x)}</label>`).join("");
  $("#panel-body").innerHTML = `<form id="qf" class="co quote" novalidate>
    <p class="muted">Bags and boxes printed with your logo, for shops, brands, weddings and events.</p>
    <label>What do you need?</label><div class="choice three">${opt("qi", ["Paper bags", "Gift boxes", "Both"])}</div>
    <div class="co-two"><div><label for="qq">How many?</label><input id="qq" inputmode="numeric" placeholder="e.g. 200"></div>
      <div><label for="qd">Needed by <small>(optional)</small></label><input id="qd" type="date"></div></div>
    <label for="qs">Size and colour <small>(optional)</small></label><input id="qs" placeholder="e.g. A4 bags, white, gold print">
    <label for="qn">Anything else? <small>(optional)</small></label><textarea id="qn" placeholder="Your business name, the event, the budget…"></textarea>
    <div class="co-two"><div><label for="qnm">Your name</label><input id="qnm" autocomplete="name" value="${esc(d.name || "")}"></div>
      <div><label for="qph">Phone</label><input id="qph" type="tel" autocomplete="tel" value="${esc(d.phone || "")}"></div></div>
    <p class="err" id="qerr" role="alert"></p>
    <button class="btn" type="submit">${waNumber() ? `${WA_ICON()} Send on WhatsApp` : "Send"}</button>
    <p class="muted small">${waNumber() ? "WhatsApp opens with your request ready to send. Add your logo in the same chat." : ""}</p></form>`;
  $("#qd").min = new Date().toISOString().slice(0, 10);
  $("#qf").onsubmit = e => {
    e.preventDefault();
    const v = id => $(id).value.trim(), err = $("#qerr");
    const qty = v("#qq"), name = v("#qnm"), phone = v("#qph");
    if (!/^\d{1,6}$/.test(qty.replace(/[\s,]/g, ""))) return (err.textContent = "Please say roughly how many you need.");
    if (!name) return (err.textContent = "Please type your name.");
    if (phone.replace(/\D/g, "").length < 9) return (err.textContent = "Please type a phone number we can reach you on.");
    err.textContent = "";
    localStorage.setItem(DETAILS_KEY, JSON.stringify({ ...d, name, phone }));
    const item = ($("#qf").querySelector("input[name=qi]:checked") || {}).value || "";
    const ref = "Q" + Date.now().toString(36).slice(-6).toUpperCase();
    const nice = iso => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    const msg = waReceipt({ title: "QUOTE REQUEST", sub: "Custom branded packaging", ref,
      sections: [[["Item", item], ["Quantity", qty], ["Size/colour", v("#qs")], ["Needed by", v("#qd") && nice(v("#qd"))]],
        [["Name", name], ["Phone", phone]]],
      notes: v("#qn"), foot: "My logo follows in this chat. Please send me a price and a mock-up. Thank you!" });
    if (DEMO) return (err.textContent = "This is the demo shop, so nothing is sent.");
    if (!waNumber()) { const c = contact(); return (err.textContent = c.phone ? `Please call us on ${c.phone} with these details.` : "Please contact us with these details."); }
    tellStaff({ kind: "quote", customer: { name, phone }, quote: { item, qty, size: v("#qs"), needed: v("#qd"), notes: v("#qn") } });
    window.open(waLink(msg), "_blank", "noopener");
    $("#panel-body").innerHTML = `<div class="done"><div class="tick">✓</div><h3>Almost done, ${esc(name)}</h3>
      <p class="muted">Press send in WhatsApp and add your logo. We'll reply with a price and a mock-up.</p>
      <p><a class="btn" href="${esc(waLink(msg))}" target="_blank" rel="noopener">${WA_ICON()} Open WhatsApp again</a></p></div>`;
  };
}
document.addEventListener("click", e => { const a = e.target.closest("[data-quote]"); if (a) { e.preventDefault(); openQuote(); } });

/* Phones: tuck the header's search away while scrolling down, bring it back when scrolling up.
   The header is in the page flow, so tucking it moves the page by the search bar's height; scroll
   changes in the moment after a toggle are that jump, not the customer, and are ignored. */
(() => {
  let lastY = scrollY, ticking = false, quietUntil = 0;
  const head = document.querySelector("header.top");
  const set = on => {
    if (head.classList.contains("tuck") === on) return;
    head.classList.toggle("tuck", on); document.body.classList.toggle("scrolling-down", on);
    quietUntil = performance.now() + 450;
  };
  const onScroll = () => {
    ticking = false;
    const y = scrollY;
    if (performance.now() < quietUntil) { lastY = y; return; }
    const down = y > lastY + 12, up = y < lastY - 12;
    const typing = document.activeElement && document.activeElement.id === "search";
    if (y < 140 || up || typing) set(false);
    else if (down) set(true);
    if (down || up) lastY = y;
  };
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
})();
festive();
wireSearch(); wireBot();
$("#open-orders").onclick = openOrders;
$("#foot-orders").onclick = openOrders;
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#drawer").hidden) closePanel(); });
// Keyboard and screen-reader users: opening a panel moves them into it, Tab stays inside, and closing it returns them to where they were.
(() => {
  const dr = $("#drawer"), panel = $(".panel"); let from = null, was = dr.hidden;
  new MutationObserver(() => {
    if (dr.hidden === was) return;
    was = dr.hidden;
    if (!was) { from = document.activeElement; if (!panel.contains(from)) panel.focus({ preventScroll: true }); }
    else if (from && from.isConnected) from.focus({ preventScroll: true });
  }).observe(dr, { attributes: true, attributeFilter: ["hidden"] });
  dr.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const f = [...panel.querySelectorAll("a[href],button,input,select,textarea,summary")].filter(x => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    const a = document.activeElement, first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (a === first || a === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
  });
})();
wirePanel();
const checkOnline = () => (DEMO ? Promise.resolve(params.has("pay"))
  : call("functions/v1/shop-orders/info").then(r => {
    promptOn = !!r.momo_prompt || (!!r.pay_online && params.has("momotest"));
    testKey = !!r.test_mode && !params.has("momotest") && !params.has("paytest");
    return !!r.pay_online && !testKey; // test key: no Paystack "Pay now" for customers, since no real money can come in
  }).catch(() => false));
checkOnline().then(v => {
  onlineAvailable = v;
  if (promptOn && payChoice === "now") payChoice = "prompt"; // MoMo prompt first, like delivery apps
  if (!promptOn && payChoice === "now") payChoice = "momo"; // no MoMo prompts yet: lead with sending MoMo (falls back to the first option if no MoMo number is set)
  if (v) {
    $("#hero-text").innerHTML = heroLine(true);
  }
});
loadCatalog().then(() => {
  const fromUrl = productFromPath();
  if (fromUrl) openProduct(fromUrl.uid, false);
  else if (location.pathname.startsWith("/p/")) history.replaceState(null, "", "/" + location.search);
  const ref = params.get("order") || params.get("reference");
  if (ref && !DEMO) showOrder(ref);
  else if (location.hash === "#quote") openQuote();
  else if (location.hash === "#orders") { history.replaceState(null, "", location.pathname + location.search); openOrders(); }
  if (!ref) setTimeout(() => maybeAskReview().catch(() => {}), 2500);
});
// Offline mode: keep the note in step with the connection, and fetch the latest prices as soon as it is back.
addEventListener("offline", netNote);
addEventListener("online", () => {
  netNote();
  if (DEMO) return;
  checkOnline().then(v => { if (v) onlineAvailable = true; });
  loadCatalog(true).then(r => { if (r === "changed" && view === "basket" && !$("#drawer").hidden) renderBasket(); });
});
/* Footer columns fold into tap-to-open sections on phones. */
document.querySelectorAll(".foot-cols .foot-col h4").forEach(h => {
  h.setAttribute("role", "button"); h.tabIndex = 0;
  const flip = () => { const c = h.parentElement, on = !c.classList.contains("open"); c.classList.toggle("open", on); h.setAttribute("aria-expanded", String(on)); };
  h.setAttribute("aria-expanded", "false");
  h.onclick = flip; h.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } };
});

/* ------------------------------------------------------------ install as an app
   Android and desktop Chrome/Edge: the browser's own install prompt, kept until the customer taps Install.
   iPhone and iPad: Safari has no prompt, so the button shows the Share, Add to Home Screen steps.
   Already installed (opened from the home screen): nothing shows. */
const APP_BAR_KEY = "shopweb.appbar.v1";
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let installEvt = null;
function showInstall(on) {
  document.querySelectorAll(".app-btn[data-install]").forEach(b => (b.hidden = !on));
  $("#app-bar").hidden = true;   // no pop-up while people browse: the app is offered after an order (tkAppHtml)
  document.querySelectorAll(".tk-app").forEach(el => (el.hidden = !on));
}
// On the thank-you page: a small offer to add Lamat to the home screen, to follow the order from there.
function tkAppHtml() {
  if (isStandalone() || !(installEvt || isIOS)) return "";
  return `<div class="tk-app"><img src="/icon-192.png" alt="" width="44" height="44"><div><b>Follow your order from your home screen</b>
    <small>${installEvt ? "Add the Lamat app. It's free and takes a few seconds." : "In Safari, tap Share, then Add to Home Screen."}</small></div>
    ${installEvt ? `<button type="button" class="btn ghost" data-install>Install</button>` : ""}</div>`;
}
function hideAppBar() { $("#app-bar").hidden = true; localStorage.setItem(APP_BAR_KEY, String(Date.now())); }
function iosSteps() {
  view = "app"; $("#drawer").classList.remove("page"); $(".panel").classList.remove("wide"); $("#drawer").hidden = false; document.body.style.overflow = "hidden";
  $("#panel-title").textContent = "Add Lamat to your home screen";
  $("#panel-body").innerHTML = `<div class="ios-steps"><img src="/icon-192.png" alt="" width="72" height="72">
    <p class="muted">Two taps in Safari and Lamat opens like an app, straight from your home screen.</p>
    <ol><li><span class="st-n">1</span><span>Tap the <b>Share</b> button <svg viewBox="0 0 24 24" aria-label="Share icon"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg> at the bottom of Safari (at the top on iPad).</span></li>
      <li><span class="st-n">2</span><span>Scroll down and tap <b>Add to Home Screen</b>.</span></li>
      <li><span class="st-n">3</span><span>Tap <b>Add</b>. The Lamat icon appears on your home screen.</span></li></ol>
    <p class="muted small">Using Chrome on iPhone? Open lamatboxesanddecor.com in Safari first.</p>
    <button class="btn" data-close>Got it</button></div>`;
}
async function doInstall() {
  hideAppBar();
  if (installEvt) {
    installEvt.prompt();
    const r = await installEvt.userChoice.catch(() => null);
    installEvt = null;
    if (r && r.outcome === "accepted") { showInstall(false); toast("Lamat app installed"); }
    else showInstall(false);
  } else if (isIOS) iosSteps();
}
document.addEventListener("click", e => { if (e.target.closest("[data-install]")) doInstall(); });
$("#app-bar .ab-x").onclick = hideAppBar;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; showInstall(true); });
addEventListener("appinstalled", () => { installEvt = null; showInstall(false); });
if (!isStandalone() && isIOS) showInstall(true);

if ("serviceWorker" in navigator && isSecureContext) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
