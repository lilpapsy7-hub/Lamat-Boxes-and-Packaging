/* Customer shop website.
 * Reads the public price list from the shop's online database, keeps a basket on this device,
 * and sends customers to Paystack to pay with MoMo or card. Staff data and sales are never read here.
 * Add ?demo to the address to try it with sample products. */
"use strict";

const ONLINE_URL = "https://dkcbbdrlytsevnvlabdp.supabase.co";
const ONLINE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";
const CURRENCY = "GHS";
// Online payment switches on by itself once the Paystack secret key is saved in Supabase.
// Customers can then choose to pay now (MoMo/card through Paystack) or pay when they collect.
let onlineAvailable = false;
let payChoice = "now";
let payMethod = "";        // paying later: how the customer will pay (Cash, MoMo or Card)
const PAY_METHODS = [["Cash", "Cash"], ["MoMo", "Mobile Money"], ["Card", "Card"]];
const PAY_ONLINE_NOW = () => onlineAvailable && payChoice === "now";
// Manual MoMo: the owner sets the shop's MoMo number in the staff app; the customer sends the money
// and types the transaction ID, then staff confirm it once it shows on the shop's MoMo.
const momoSet = () => (catalog.momo && catalog.momo.number ? catalog.momo : null);
const PAY_MOMO_NOW = () => !!momoSet() && payChoice === "momo";
const PAYING_LATER = () => !PAY_ONLINE_NOW() && !PAY_MOMO_NOW();
function payOptions() {
  const o = [];
  if (onlineAvailable) o.push(["now", "Pay now", "MoMo or card"]);
  if (momoSet()) o.push(["momo", onlineAvailable ? "Send MoMo" : "Pay now by MoMo", "Send to our MoMo number"]);
  o.push(["shop", delivering() ? "Pay on delivery" : "Pay when I collect", "Cash, MoMo or card"]);
  if (!o.some(x => x[0] === payChoice)) payChoice = o[0][0];
  return o;
}
// Delivery, set by the owner in the staff app: {mode: off|areas|flat|free|rider, flat_fee, areas:[{name, fee}]}
let fulfil = "pickup", deliveryArea = "";
const dset = () => catalog.delivery || { mode: "off" };
const deliveryOn = () => ["areas", "flat", "free", "rider"].includes(dset().mode);
const delivering = () => deliveryOn() && fulfil === "delivery";
function deliveryFee() { // cents, or null when an area still has to be chosen
  const d = dset();
  if (d.mode === "areas") { const a = (d.areas || []).find(x => x.name === deliveryArea); return a ? toCents(a.fee) : null; }
  if (d.mode === "flat") return toCents(d.flat_fee) ?? 0n;
  return 0n;
}
const BASKET_KEY = "shopweb.basket.v1";
const DETAILS_KEY = "shopweb.details.v1";
const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");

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

/* ------------------------------------------------------------ state */
let catalog = { shop_name: "", tax_rate: "0", products: [] };
let basket = JSON.parse(localStorage.getItem(BASKET_KEY) || "{}"); // "uid" or "uid::size" -> qty
let filter = { search: "", category: "" };
const chosenSize = {}; // uid -> last size picked on the card
const saveBasket = () => localStorage.setItem(BASKET_KEY, JSON.stringify(basket));
const product = uid => catalog.products.find(p => p.uid === uid);
const sizesOf = p => (Array.isArray(p.sizes) ? p.sizes : []).filter(s => s && s.name && toCents(s.price) !== null);
const keyOf = (uid, size) => size ? `${uid}::${size}` : uid;
// One basket line: the product, the chosen size (if it has sizes), the name to show and the price.
function lineFor(key, qty) {
  const i = key.indexOf("::"), uid = i < 0 ? key : key.slice(0, i), size = i < 0 ? "" : key.slice(i + 2);
  const p = product(uid);
  if (!p || !(qty > 0)) return null;
  const sizes = sizesOf(p);
  if (sizes.length) {
    const s = sizes.find(x => x.name === size);
    return s ? { key, p, size, label: `${p.name} (${s.name})`, price: toCents(s.price), qty } : null;
  }
  return size ? null : { key, p, size: "", label: p.name, price: toCents(p.price), qty };
}
function lines() {
  return Object.entries(basket).map(([k, qty]) => lineFor(k, qty)).filter(Boolean);
}
function totals(withDelivery = false) {
  const sub = lines().reduce((a, l) => a + l.price * BigInt(l.qty), 0n);
  const tax = taxCents(sub, catalog.tax_rate || "0");
  const fee = withDelivery && delivering() ? (deliveryFee() ?? 0n) : 0n; // delivery isn't taxed
  return { sub, tax, fee, total: sub + tax + fee };
}
function setQty(uid, qty) {
  if (qty <= 0) delete basket[uid]; else basket[uid] = Math.min(qty, 999);
  saveBasket(); renderProducts(); renderCount();
  if (!$("#drawer").hidden && view === "basket") renderBasket();
}

/* ------------------------------------------------------------ catalogue */
async function loadCatalog() {
  try {
    catalog = DEMO ? DEMO_CATALOG : await call("rest/v1/rpc/shop_catalog");
    catalog.products = (catalog.products || []).filter(p => toCents(p.price) !== null);
  } catch (e) {
    $("#products").innerHTML = `<div class="empty"><h3>We couldn't load the products</h3><p class="muted">${esc(e.message)}</p>
      <button class="btn" style="max-width:220px" onclick="location.reload()">Try again</button></div>`;
    return;
  }
  document.title = `${catalog.shop_name} · Shop online`;
  $("#shop-name").textContent = catalog.shop_name;
  $("#foot-name").textContent = catalog.shop_name;
  for (const k of Object.keys(basket)) if (!lineFor(k, 1)) delete basket[k]; // sold out, removed or size gone
  saveBasket();
  renderPromos(); renderChips(); renderProducts(); renderCount();
}
function renderChips() {
  const cats = [...new Set(catalog.products.map(p => p.category).filter(Boolean))];
  $("#chips").innerHTML = cats.length < 2 ? "" : ["", ...cats].map(c =>
    `<button data-c="${esc(c)}" class="${c === filter.category ? "on" : ""}">${c ? esc(c) : "Everything"}</button>`).join("");
  $("#chips").querySelectorAll("button").forEach(b => (b.onclick = () => { filter.category = b.dataset.c; renderChips(); renderProducts(); }));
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
function promoMedia(p) {
  if (p.type === "image" && promoFile(p.url)) return `<a href="${esc(promoFile(p.url))}" target="_blank" rel="noopener"><img src="${esc(promoFile(p.url))}" alt="${esc(p.title || "Promotion")}" loading="lazy"></a>`;
  if (p.type === "video" && promoFile(p.url)) return `<video src="${esc(promoFile(p.url))}" controls playsinline preload="metadata"></video>`;
  if (p.type === "youtube" && youTubeId(p.url)) return `<iframe src="https://www.youtube-nocookie.com/embed/${youTubeId(p.url)}" title="${esc(p.title || "Video")}" loading="lazy" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
  return "";
}
function renderPromos() {
  const list = (catalog.promos || []).map(p => ({ p, media: promoMedia(p) })).filter(x => x.media);
  const el = $("#promos");
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<h2 class="cat-title">Offers &amp; news<small>${list.length} ${list.length === 1 ? "promotion" : "promotions"}</small></h2>
    <div class="promo-row">${list.map(({ p, media }) => `<article class="promo ${p.type === "image" ? "is-flyer" : "is-video"}"><div class="pm">${media}</div>
      ${p.title || p.text || safeLink(p.link) ? `<div class="pb">${p.title ? `<h3>${esc(p.title)}</h3>` : ""}${p.text ? `<p>${esc(p.text)}</p>` : ""}${safeLink(p.link) ? `<a class="add" href="${esc(safeLink(p.link))}" target="_blank" rel="noopener">Learn more</a>` : ""}</div>` : ""}</article>`).join("")}</div>`;
}

// Product photos come from the shop's own storage; anything else is ignored.
function photoUrl(u) {
  return typeof u === "string" && u.startsWith(`${ONLINE_URL}/storage/v1/object/public/product-images/`) ? u : "";
}
function card(p) {
  const qty = basket[p.uid] || 0;
  const sizes = sizesOf(p);
  const sizedQty = sizes.reduce((a, s) => a + (basket[keyOf(p.uid, s.name)] || 0), 0);
  const tone = [...new Set(catalog.products.map(x => x.category || ""))].indexOf(p.category || "") % 2 ? "p" : "b";
  const img = photoUrl(p.image);
  return `<div class="card"><div class="thumb ${tone}${img ? " has-photo" : ""}">${img ? `<img src="${esc(img)}" alt="${esc(p.name)}" loading="lazy" onerror="this.parentNode.classList.remove('has-photo');this.remove()">` : ""}${iconFor(p.name, p.category)}</div>
    <div class="name">${esc(p.name)}</div>
    ${sizes.length ? `<div class="price"><small>from</small> ${money(sizes.reduce((m, s) => toCents(s.price) < m ? toCents(s.price) : m, toCents(sizes[0].price)))}</div>
      <select class="size" data-size="${esc(p.uid)}" aria-label="Size for ${esc(p.name)}">${sizes.map(s => `<option value="${esc(s.name)}">${esc(s.name)} · ${money(toCents(s.price))}</option>`).join("")}</select>
      <button class="add" data-add="${esc(p.uid)}">Add to basket</button>${sizedQty ? `<div class="in-basket">${sizedQty} in your basket</div>` : ""}`
    : `<div class="price">${money(toCents(p.price))}</div>
    ${qty ? `<div class="stepper"><button data-m="${esc(p.uid)}" aria-label="One less">−</button><span>${qty}</span><button data-p="${esc(p.uid)}" aria-label="One more">+</button></div>`
          : `<button class="add" data-p="${esc(p.uid)}">Add to basket</button>`}`}</div>`;
}
function renderProducts() {
  const q = filter.search.toLowerCase();
  const list = catalog.products.filter(p => (!filter.category || p.category === filter.category) && p.name.toLowerCase().includes(q));
  if (!catalog.products.length) {
    $("#products").innerHTML = `<div class="empty"><h3>No products yet</h3><p class="muted">Please check back soon.</p></div>`; return;
  }
  if (!list.length) { $("#products").innerHTML = `<div class="empty"><p class="muted">Nothing matches “${esc(filter.search)}”.</p></div>`; return; }
  const groups = {};
  for (const p of list) (groups[p.category || "Other"] ||= []).push(p);
  const names = Object.keys(groups);
  $("#products").innerHTML = names.map(g => `${names.length > 1 ? `<h2 class="cat-title">${esc(g)}<small>${groups[g].length} ${groups[g].length === 1 ? "item" : "items"}</small></h2>` : ""}<div class="grid">${groups[g].map(card).join("")}</div>`).join("");
  $("#products").querySelectorAll("[data-p]").forEach(b => (b.onclick = () => {
    const first = !basket[b.dataset.p];
    setQty(b.dataset.p, (basket[b.dataset.p] || 0) + 1);
    if (first) { toast("Added to your basket"); bump(); }
  }));
  $("#products").querySelectorAll("[data-m]").forEach(b => (b.onclick = () => setQty(b.dataset.m, (basket[b.dataset.m] || 0) - 1)));
  $("#products").querySelectorAll("[data-size]").forEach(sel => { if (chosenSize[sel.dataset.size]) sel.value = chosenSize[sel.dataset.size]; sel.onchange = () => (chosenSize[sel.dataset.size] = sel.value); });
  $("#products").querySelectorAll("[data-add]").forEach(b => (b.onclick = () => {
    const uid = b.dataset.add, size = b.parentNode.querySelector("[data-size]").value;
    chosenSize[uid] = size;
    const k = keyOf(uid, size);
    setQty(k, (basket[k] || 0) + 1);
    toast(`Added ${size} to your basket`); bump();
  }));
}
function renderCount() { $("#count").textContent = lines().reduce((a, l) => a + l.qty, 0); }
function bump() { const b = $("#open-basket"); b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump"); }

/* ------------------------------------------------------------ basket & checkout */
let view = "basket";
function openPanel(v) { view = v; $("#drawer").hidden = false; document.body.style.overflow = "hidden"; ({ basket: renderBasket, checkout: renderCheckout }[v] || (() => {}))(); }
function closePanel() {
  $("#drawer").hidden = true; document.body.style.overflow = "";
  if (params.has("order")) history.replaceState(null, "", location.pathname + (DEMO ? "?demo" : ""));
}
function totalsHtml(withDelivery = false) {
  const t = totals(withDelivery), rate = catalog.tax_rate || "0";
  const showDel = withDelivery && delivering() && dset().mode !== "rider";
  const delRow = showDel ? `<div><span>Delivery${deliveryArea && dset().mode === "areas" ? ` (${esc(deliveryArea)})` : ""}</span><span>${dset().mode === "areas" && deliveryFee() === null ? "Choose your area" : t.fee > 0n ? money(t.fee) : "Free"}</span></div>` : "";
  return `<div class="totals">${t.tax > 0n || showDel ? `<div><span>Subtotal</span><span>${money(t.sub)}</span></div>` : ""}${t.tax > 0n ? `<div><span>Tax (${esc(rate)}%)</span><span>${money(t.tax)}</span></div>` : ""}${delRow}
    <div class="grand"><span>Total</span><span>${money(t.total)}</span></div></div>`;
}
function renderBasket() {
  $("#panel-title").textContent = "Your basket";
  const ls = lines();
  if (!ls.length) {
    $("#panel-body").innerHTML = `<div class="empty"><p class="muted">Your basket is empty.</p><button class="btn" data-close>Start shopping</button></div>`;
  } else {
    $("#panel-body").innerHTML = ls.map(l => `<div class="line"><div class="nm">${esc(l.label)}<small>${money(l.price)} each</small></div>
      <div class="stepper"><button data-m="${esc(l.key)}">−</button><span>${l.qty}</span><button data-p="${esc(l.key)}">+</button></div></div>`).join("")
      + totalsHtml() + `<button class="btn" id="to-checkout">Checkout</button><button class="btn ghost" data-close>Keep shopping</button>`;
    $("#to-checkout").onclick = () => openPanel("checkout");
  }
  wirePanel();
  $("#panel-body").querySelectorAll("[data-p]").forEach(b => (b.onclick = () => setQty(b.dataset.p, basket[b.dataset.p] + 1)));
  $("#panel-body").querySelectorAll("[data-m]").forEach(b => (b.onclick = () => setQty(b.dataset.m, basket[b.dataset.m] - 1)));
}
function renderCheckout() {
  if (!lines().length) return openPanel("basket");
  $("#panel-title").textContent = "Checkout";
  payOptions(); // settle which payment choice applies before drawing
  const d = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
  $("#panel-body").innerHTML = `<form id="co" novalidate>
      ${deliveryOn() ? `<div class="choice">
        <label><input type="radio" name="ff" value="pickup" ${fulfil === "pickup" ? "checked" : ""}><span><b>Pick up</b><small>Collect at the shop</small></span></label>
        <label><input type="radio" name="ff" value="delivery" ${fulfil === "delivery" ? "checked" : ""}><span><b>Delivery</b><small>${dset().mode === "free" ? "Free" : dset().mode === "rider" ? "Fee confirmed by phone" : dset().mode === "flat" ? money(deliveryFee()) : "Fee by area"}</small></span></label></div>` : ""}
      <p class="muted" style="margin-top:0">${delivering() ? "We'll call you, then bring your order to you." : "We'll prepare your order for collection at the shop and call you when it's ready."}${!PAYING_LATER() ? "" : delivering() ? " You pay on delivery." : " You pay when you collect."}${delivering() && dset().mode === "rider" ? " The delivery fee depends on where you are: we'll tell you when we call, and you pay it on delivery." : ""}</p>
      ${(() => { const o = payOptions(); return o.length > 1 ? `<div class="choice${o.length > 2 ? " three" : ""}">${o.map(([v, t, sm]) =>
        `<label><input type="radio" name="pc" value="${v}" ${payChoice === v ? "checked" : ""}><span><b>${t}</b><small>${sm}</small></span></label>`).join("")}</div>` : ""; })()}
      ${PAY_MOMO_NOW() ? `<div class="momobox"><div>Send <b>${money(totals(true).total)}</b> by MoMo to</div>
        <div class="momonum">${esc(momoSet().number)}</div>
        <div>${esc(momoSet().name)}${momoSet().network ? ` · ${esc(momoSet().network)}` : ""}</div>
        <small>Use your order name as the reference. Then type the transaction ID from your MoMo confirmation message below.${delivering() && dset().mode === "rider" ? " The delivery fee is paid separately, on delivery." : ""}</small></div>
        <label for="tx">MoMo transaction ID</label><input id="tx" autocomplete="off" placeholder="e.g. 51234567890">
        <label for="sn">MoMo number you sent from <small>(if different from your phone)</small></label><input id="sn" type="tel" inputmode="tel">` : ""}
      ${PAYING_LATER() ? `<div class="howpay"><span>How will you pay${delivering() ? " on delivery" : " when you collect"}?</span><div class="choice three">${PAY_METHODS.map(([v, t]) =>
        `<label><input type="radio" name="pm" value="${v}" ${payMethod === v ? "checked" : ""}><span><b>${t}</b></span></label>`).join("")}</div></div>` : ""}
      <label for="nm">Your name</label><input id="nm" autocomplete="name" value="${esc(d.name)}">
      <label for="ph">Phone number</label><input id="ph" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 000 0000" value="${esc(d.phone)}">
      <label for="em">Email <small>${PAY_ONLINE_NOW() ? "(for your receipt)" : "(optional)"}</small></label><input id="em" type="email" autocomplete="email" value="${esc(d.email)}">
      ${delivering() ? `${dset().mode === "areas" ? `<label for="ar">Delivery area</label><select id="ar" class="area"><option value="">Choose your area</option>${(dset().areas || []).map(a => `<option value="${esc(a.name)}" ${a.name === deliveryArea ? "selected" : ""}>${esc(a.name)} · ${money(toCents(a.fee))}</option>`).join("")}</select>` : ""}
      <label for="ad">Delivery address</label><textarea id="ad" maxlength="300" placeholder="House number, street, and a landmark">${esc(d.address)}</textarea>` : ""}
      <label for="nt">Note for the shop <small>(optional)</small></label><textarea id="nt" maxlength="300" placeholder="${delivering() ? "e.g. Call when you're outside" : "e.g. I'll pick up after 5pm"}"></textarea>
      ${totalsHtml(true)}
      <div class="err" id="err"></div>
      <button class="btn" id="pay" type="submit">${payLabel()}</button>
      ${PAY_ONLINE_NOW() ? `<div class="pay-note">🔒 Pay with MoMo (MTN, Telecel, AirtelTigo) or card, through Paystack</div>` : ""}
      <button class="btn ghost" type="button" id="back">Back to basket</button></form>`;
  $("#back").onclick = () => openPanel("basket");
  const rerender = change => {
    const keep = {};
    for (const k of ["nm", "ph", "em", "nt", "ad", "tx", "sn"]) if ($("#" + k)) keep[k] = $("#" + k).value;
    change(); renderCheckout();
    for (const [k, v] of Object.entries(keep)) if ($("#" + k)) $("#" + k).value = v;
  };
  $("#panel-body").querySelectorAll('input[name="pc"]').forEach(r => (r.onchange = () => rerender(() => (payChoice = r.value))));
  $("#panel-body").querySelectorAll('input[name="pm"]').forEach(r => (r.onchange = () => (payMethod = r.value)));
  $("#panel-body").querySelectorAll('input[name="ff"]').forEach(r => (r.onchange = () => rerender(() => (fulfil = r.value))));
  if ($("#ar")) $("#ar").onchange = () => rerender(() => (deliveryArea = $("#ar").value));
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
      const txid = $("#tx").value.trim().replace(/\s+/g, "");
      if (!/^[A-Za-z0-9.\-]{5,40}$/.test(txid)) return (err.textContent = "Please type the MoMo transaction ID from your confirmation message.");
      momo = { txid, sender: $("#sn").value.trim() };
    }
    if (PAYING_LATER() && !payMethod) return (err.textContent = "Please choose how you will pay: cash, MoMo or card.");
    let delivery = null;
    if (delivering()) {
      if (dset().mode === "areas" && deliveryFee() === null) return (err.textContent = "Please choose your delivery area.");
      const address = $("#ad").value.trim();
      if (address.length < 5) return (err.textContent = "Please type the delivery address, with a landmark.");
      delivery = { area: dset().mode === "areas" ? deliveryArea : "", address };
    }
    const saved = JSON.parse(localStorage.getItem(DETAILS_KEY) || "{}");
    localStorage.setItem(DETAILS_KEY, JSON.stringify({ name: customer.name, phone: customer.phone, email: customer.email, address: delivery ? delivery.address : saved.address || "" }));
    if (DEMO) return (err.textContent = "This is the demo shop, so no order is sent.");
    const btn = $("#pay"); btn.disabled = true; btn.textContent = PAY_ONLINE_NOW() ? "Opening secure payment…" : "Sending your order…";
    try {
      const out = await call("functions/v1/shop-orders/start", {
        items: lines().map(l => ({ uid: l.p.uid, size: l.size, qty: l.qty })), customer, ...(delivery ? { delivery } : {}),
        pay: PAY_ONLINE_NOW() ? "online" : PAY_MOMO_NOW() ? "momo" : "shop", ...(momo ? { momo } : PAYING_LATER() ? { pay_method: payMethod } : {}), return_url: location.href,
      });
      localStorage.setItem("shopweb.lastOrder", out.reference);
      if (out.pay_url) location.href = out.pay_url;
      else placed(out, customer.name, delivery, momo);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false; btn.textContent = payLabel();
    }
  };
}
function payLabel() { return PAY_ONLINE_NOW() ? `Pay ${money(totals(true).total)}` : `Place order · ${money(totals(true).total)}`; }
const payWords = () => ({ Cash: "cash", MoMo: "Mobile Money", Card: "card" })[payMethod] || "cash, MoMo or card";
/* ------------------------------------------------------------ thank-you message */
// The owner sets the shop's phone, WhatsApp and a short thank-you note in the staff app ("contact" setting).
const contact = () => catalog.contact || {};
const intlPhone = n => { const d = String(n || "").replace(/\D/g, ""); return d.startsWith("0") ? "233" + d.slice(1) : d; };
function thanksHtml({ name, reference, total, items, mode, delivery, momo, method }) {
  const c = contact(), where = delivery ? "delivery" : "pickup", rider = delivery && dset().mode === "rider";
  const steps = mode === "paid" ? [["Payment received", `Your payment of ${CURRENCY} ${esc(total)} has been received.`], ["We prepare your order", "Our team will carefully prepare your items."],
      ["We call you", "We will call you when your order is ready for collection, or to arrange delivery."]]
    : mode === "momo" ? [["We check your MoMo", `We will confirm your payment, transaction ID <b>${esc(momo.txid)}</b>.`], ["We prepare your order", "Once your payment is confirmed, our team will prepare your items."],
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
    <div id="tkhelp">${helpHtml(reference)}</div>
    <button class="btn" data-close style="margin-top:16px">Back to the shop</button></div>`;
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
  const fee = totals(true).fee;
  const items = lines().map(l => `<div class="line"><div class="nm">${esc(l.label)}<small>${l.qty} × ${money(l.price)}</small></div><b>${money(l.price * BigInt(l.qty))}</b></div>`).join("")
    + (delivery && fee > 0n ? `<div class="line"><div class="nm">Delivery${delivery.area ? ` (${esc(delivery.area)})` : ""}</div><b>${money(fee)}</b></div>` : "");
  basket = {}; saveBasket(); renderProducts(); renderCount();
  view = "order"; $("#panel-title").textContent = "Order received";
  $("#panel-body").innerHTML = thanksHtml({ name, reference: o.reference, total: o.total, items, mode: momo ? "momo" : "later", delivery, momo,
    method: ({ Cash: "cash", MoMo: "Mobile Money", Card: "card" })[payMethod] });
  $("#panel-body").scrollTop = 0;
  refreshHelp(o.reference);
  wirePanel();
}
async function showOrder(reference, tries = 0) {
  view = "order"; $("#drawer").hidden = false; $("#panel-title").textContent = "Your order";
  if (!tries) $("#panel-body").innerHTML = `<div class="done"><div class="tick wait">…</div><h3>Checking your payment</h3></div>`;
  let o;
  try { o = await call("functions/v1/shop-orders/status", { reference }); }
  catch (e) { $("#panel-body").innerHTML = `<div class="done"><div class="tick bad">!</div><h3>We couldn't check this order</h3><p class="muted">${esc(e.message)}</p></div>`; return; }
  if (o.status === "pending" && tries < 6) return setTimeout(() => showOrder(reference, tries + 1), 2500);
  const items = (o.items || []).map(i => `<div class="line"><div class="nm">${esc(i.name)}<small>${i.quantity} × ${CURRENCY} ${esc(i.price)}</small></div><b>${CURRENCY} ${esc(i.line_total)}</b></div>`).join("");
  if (o.status === "placed") {
    $("#panel-body").innerHTML = thanksHtml({ name: o.name, reference: o.reference, total: o.total, items, mode: "later" }); refreshHelp(o.reference);
  } else if (o.status === "paid") {
    basket = {}; saveBasket(); renderProducts(); renderCount();
    $("#panel-title").textContent = "Order confirmed";
    $("#panel-body").innerHTML = thanksHtml({ name: o.name, reference: o.reference, total: o.total, items, mode: "paid" }); refreshHelp(o.reference);
  } else if (o.status === "pending") {
    $("#panel-body").innerHTML = `<div class="done"><div class="tick wait">…</div><h3>Payment not confirmed yet</h3>
      <p class="muted">If you approved the MoMo prompt, give it a minute. Your basket is still saved.</p><div class="ref">${esc(o.reference)}</div></div>
      <button class="btn" id="again">Check again</button><button class="btn ghost" data-close>Back to shop</button>`;
    $("#again").onclick = () => showOrder(reference);
  } else {
    $("#panel-body").innerHTML = `<div class="done"><div class="tick bad">!</div><h3>Payment didn't go through</h3>
      <p class="muted">No money was taken for this order. Your basket is still saved, so you can try again.</p></div>
      <button class="btn" id="retry">Try again</button>`;
    $("#retry").onclick = () => openPanel("checkout");
  }
  wirePanel();
}
function wirePanel() { $("#drawer").querySelectorAll("[data-close]").forEach(b => (b.onclick = closePanel)); }

/* ------------------------------------------------------------ start */
$("#logo").innerHTML = LOGO;
$("#logo-foot").innerHTML = LOGO;
$("#open-basket").onclick = () => openPanel("basket");
$("#search").oninput = e => { filter.search = e.target.value; renderProducts(); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#drawer").hidden) closePanel(); });
wirePanel();
const checkOnline = DEMO ? Promise.resolve(params.has("pay"))
  : call("functions/v1/shop-orders/info").then(r => !!r.pay_online).catch(() => false);
checkOnline.then(v => {
  onlineAvailable = v;
  if (v) {
    $("#hero-text").innerHTML = "Order your packaging online and we'll have it ready. Pay safely with <b>MoMo</b> or <b>card</b> now, or pay when you collect.";
  }
});
loadCatalog().then(() => {
  const ref = params.get("order") || params.get("reference");
  if (ref && !DEMO) showOrder(ref);
});
