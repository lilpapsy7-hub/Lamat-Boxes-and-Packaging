/* Lamat Market: many sellers across Ghana, one feed.
 * Shoppers browse, then Order or Book straight on the seller's WhatsApp.
 * Sellers sign in with phone + PIN, list products and decor/picnic setups (each setup type has its own price).
 * Listings made with no network wait on the phone and upload by themselves when it's back.
 * Add ?demo to the address to try it with sample sellers. */
"use strict";

const API = "https://dkcbbdrlytsevnvlabdp.supabase.co";
const KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";
const DEMO = new URLSearchParams(location.search).has("demo");
const TOKEN_KEY = "mk.token", FEED_KEY = "mk.feed.v1", ME_KEY = "mk.me.v1";

const REGIONS = ["Greater Accra", "Ashanti", "Central", "Eastern", "Western", "Western North", "Volta", "Oti", "Northern",
  "Savannah", "North East", "Upper East", "Upper West", "Bono", "Bono East", "Ahafo"];
const CATEGORIES = ["Gifts & boxes", "Packaging", "Fashion", "Beauty", "Food & drinks", "Cakes & pastries", "Phones & gadgets", "Home & kitchen", "Kids", "Other"];
const SETUP_NAMES = { decor: "Decor setup", picnic: "Picnic setup" };
const DEFAULT_TIERS = [{ name: "Basic", price: "", includes: "" }, { name: "Premium", price: "", includes: "" }, { name: "Luxury", price: "", includes: "" }];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => "GH₵ " + Number(n || 0).toLocaleString("en-GH", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
const intl = p => { let d = String(p || "").replace(/\D/g, ""); if (/^0\d{9}$/.test(d)) d = "233" + d.slice(1); return d; };
const nicePhone = p => { const d = intl(p); return d.startsWith("233") ? "0" + d.slice(3).replace(/(\d{2})(\d{3})(\d{4})/, "$1 $2 $3") : d; };
const pageUrl = hash => location.origin + location.pathname + hash;
const token = () => localStorage.getItem(TOKEN_KEY);

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3200);
}

/* ---------------- online database ---------------- */
async function rest(path) {
  const r = await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error("Couldn't load. Check your network.");
  return r.json();
}
async function rpc(name, args) {
  if (DEMO) return demoRpc(name, args);
  let r;
  try {
    r = await fetch(`${API}/rest/v1/rpc/${name}`, { method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(args || {}) });
  } catch { const e = new Error("No network right now"); e.offline = true; throw e; }
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error((body && body.message) || "Something went wrong");
    if (body && body.code === "28000") { localStorage.removeItem(TOKEN_KEY); e.signedOut = true; }
    throw e;
  }
  return body;
}
async function uploadPhoto(blob) {
  if (DEMO) return URL.createObjectURL(blob);
  const fd = new FormData(); fd.append("token", token()); fd.append("file", blob, "photo.webp");
  let r;
  try { r = await fetch(`${API}/functions/v1/market-photo`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}` }, body: fd }); }
  catch { const e = new Error("No network right now"); e.offline = true; throw e; }
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.url) throw new Error(body.error || "Photo upload failed");
  return body.url;
}

const LISTING_COLS = "id,kind,setup_type,title,description,category,price,tiers,photos,created_at,shop_id";
const SHOP_COLS = "id,name,slug,whatsapp,region,city,bio,logo_url,verified";
async function loadFeed() {
  if (DEMO) return demoFeed();
  const rows = await rest(`mk_listings?select=${LISTING_COLS},shop:mk_shops!inner(${SHOP_COLS})&order=created_at.desc&limit=400`);
  try { localStorage.setItem(FEED_KEY, JSON.stringify(rows)); } catch {}
  return rows;
}
const cachedFeed = () => { try { return JSON.parse(localStorage.getItem(FEED_KEY)) || []; } catch { return []; } };

/* ---------------- photos: shrink on the phone before upload ---------------- */
async function shrink(file, max = 1280) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error("That file isn't a photo");
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => res(b), "image/webp", 0.82));
}

/* ---------------- outbox: listings saved with no network ---------------- */
const db = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open("lamat-market", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("outbox", { keyPath: "id" });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => {
    const t = d.transaction("outbox", mode); const out = fn(t.objectStore("outbox"));
    t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); };
  return { put: v => tx("readwrite", s => s.put(v)), del: id => tx("readwrite", s => s.delete(id)), all: () => tx("readonly", s => s.getAll()) };
})();

let syncing = false;
async function syncOutbox() {
  if (syncing || !token() || !navigator.onLine) return;
  syncing = true;
  let done = 0;
  try {
    for (const item of await db.all()) {
      const photos = [];
      for (const ph of item.photos) photos.push(typeof ph === "string" ? ph : await uploadPhoto(ph));
      item.photos = photos; await db.put(item);               // keep uploaded links if the save below fails
      await rpc("mk_save_listing", { p_token: token(), p: { ...item.listing, photos } });
      await db.del(item.id); done++;
    }
  } catch (e) { if (!e.offline) toast(e.message); }
  syncing = false;
  if (done) { toast(`${done} listing${done > 1 ? "s" : ""} uploaded`); if (location.hash.startsWith("#/sell")) route(); }
}
addEventListener("online", () => { $("#offline").hidden = true; syncOutbox(); });
addEventListener("offline", () => { $("#offline").hidden = false; });

/* ---------------- small pieces ---------------- */
const ICON = `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M12 28h40v26H12z"/><path d="M9 20h46v8H9z"/><path d="M32 20v34"/><path d="M32 20c-4-10-16-9-12-2 2 3 8 2 12 2zm0 0c4-10 16-9 12-2-2 3-8 2-12 2z"/></svg>`;
const WA = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.6 2.1 1.1 1 2 1.3 2.3 1.4.3.1.5.1.6-.1l.9-1.1c.2-.3.4-.2.7-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.1 1.4z"/></svg>`;
const tick = v => (v ? `<span class="tick" title="Verified seller">✓</span>` : "");
const photo = (l, cls = "") => (l.photos && l.photos[0] ? `<img src="${esc(l.photos[0])}" alt="" loading="lazy" class="${cls}">` : ICON);
const avatar = s => (s.logo_url ? `<img src="${esc(s.logo_url)}" alt="">` : esc((s.name || "?").trim()[0].toUpperCase()));
const isSetup = l => l.kind === "setup";
const catOf = l => (isSetup(l) ? SETUP_NAMES[l.setup_type] || "Decor setup" : l.category);

function card(l) {
  const s = l.shop || {};
  return `<a class="card" href="#/l/${l.id}">
    <div class="ph">${photo(l)}${isSetup(l) ? `<span class="tag ${l.setup_type === "picnic" ? "picnic" : ""}">${esc(SETUP_NAMES[l.setup_type])}</span>` : ""}</div>
    <div class="info"><div class="t">${esc(l.title)}</div>
      <div class="p">${isSetup(l) ? "<small>from </small>" : ""}${money(l.price)}</div>
      <div class="s">${tick(s.verified)}<span>${esc(s.name)}${s.city || s.region ? " · " + esc(s.city || s.region) : ""}</span></div></div>
    <span class="btn ${isSetup(l) ? "pink" : "wa"} go">${isSetup(l) ? "Book" : WA + " Order"}</span></a>`;
}

function openSheet(html) {
  $("#sheet-body").innerHTML = html; $("#sheet").hidden = false;
  const f = $("#sheet-body input, #sheet-body textarea"); if (f) setTimeout(() => f.focus(), 50);
}
const closeSheet = () => { $("#sheet").hidden = true; };
document.addEventListener("click", e => { if (e.target.closest("[data-close]")) closeSheet(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

function waLink(phone, text) { return `https://wa.me/${intl(phone)}?text=${encodeURIComponent(text)}`; }

/* ---------------- shopper: feed ---------------- */
const feedState = { q: "", cat: "All", region: "" };
async function viewFeed(v) {
  let rows = cachedFeed();
  const draw = () => {
    const q = feedState.q.toLowerCase();
    const list = rows.filter(l => (feedState.cat === "All" || catOf(l) === feedState.cat)
      && (!feedState.region || (l.shop && l.shop.region === feedState.region))
      && (!q || `${l.title} ${l.description} ${catOf(l)} ${l.shop && l.shop.name} ${l.shop && l.shop.city}`.toLowerCase().includes(q)));
    const cats = ["All", "Decor setup", "Picnic setup", ...CATEGORIES.filter(c => rows.some(l => catOf(l) === c))];
    $("#chips").innerHTML = cats.map(c => `<button data-cat="${esc(c)}" class="${c === feedState.cat ? "on" : ""}">${esc(c === "Decor setup" ? "Decor setups" : c === "Picnic setup" ? "Picnic setups" : c)}</button>`).join("");
    $("#feed").innerHTML = list.length ? list.map(card).join("")
      : `<div class="empty" style="grid-column:1/-1"><b>${rows.length ? "Nothing matches that yet." : "No listings yet."}</b><p class="muted">${rows.length ? "Try another word, category or region." : "Sellers are setting up their shops. Check back soon."}</p><a class="btn pink" href="#/sell">Sell on Lamat Market</a></div>`;
  };
  v.innerHTML = `<section class="hero"><h1>Shop sellers across Ghana. Book your next setup.</h1>
    <p>Gifts, packaging, fashion and more, plus decor and picnic setups. Order or book straight on WhatsApp.</p>
    <div class="search"><input id="q" type="search" placeholder="Search products, setups or shops" value="${esc(feedState.q)}" aria-label="Search">
    <select id="region" aria-label="Region"><option value="">All of Ghana</option>${REGIONS.map(r => `<option ${r === feedState.region ? "selected" : ""}>${r}</option>`).join("")}</select></div></section>
    <div class="chips" id="chips"></div><div class="grid" id="feed">${rows.length ? "" : `<p class="muted pad" style="grid-column:1/-1">Loading listings…</p>`}</div>`;
  $("#q").addEventListener("input", e => { feedState.q = e.target.value; draw(); });
  $("#region").addEventListener("change", e => { feedState.region = e.target.value; draw(); });
  $("#chips").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { feedState.cat = b.dataset.cat; draw(); } });
  if (rows.length) draw();
  try { rows = await loadFeed(); if (v.isConnected) draw(); }
  catch { if (!rows.length && v.isConnected) $("#feed").innerHTML = `<div class="empty" style="grid-column:1/-1">Couldn't load listings. Check your network and try again.</div>`; }
}

/* ---------------- shopper: one listing ---------------- */
async function findListing(id) {
  const c = cachedFeed().find(l => l.id === id);
  if (DEMO) return demoFeed().find(l => l.id === id);
  try { const r = await rest(`mk_listings?id=eq.${encodeURIComponent(id)}&select=${LISTING_COLS},shop:mk_shops!inner(${SHOP_COLS})`); return r[0] || null; }
  catch { return c || null; }
}

async function viewListing(v, id) {
  const l = await findListing(id);
  if (!l) { v.innerHTML = `<a class="back" href="#/">← Back</a><div class="empty">This listing isn't available any more.</div>`; return; }
  const s = l.shop; const pics = l.photos && l.photos.length ? l.photos : [];
  let tier = 0, qty = 1;
  document.title = `${l.title} · Lamat Market`;
  v.innerHTML = `<a class="back" href="#/" onclick="if(history.length>1){history.back();return false}">← Back</a>
  <div class="detail">
    <div class="gallery"><div class="main" id="main">${pics[0] ? `<img src="${esc(pics[0])}" alt="${esc(l.title)}">` : ICON}</div>
      ${pics.length > 1 ? `<div class="thumbs">${pics.map((p, i) => `<button data-i="${i}" class="${i ? "" : "on"}"><img src="${esc(p)}" alt=""></button>`).join("")}</div>` : ""}</div>
    <div class="panel">
      <span class="pill">${esc(catOf(l))}</span>
      <h1 style="margin-top:8px">${esc(l.title)}</h1>
      <div class="bigprice" id="price">${money(isSetup(l) ? l.tiers[0].price : l.price)}</div>
      <a class="seller" href="#/s/${esc(s.slug)}"><span class="av">${avatar(s)}</span><span class="grow"><b>${esc(s.name)}</b> ${tick(s.verified)}<br><small class="muted">${esc([s.city, s.region].filter(Boolean).join(", ") || "Ghana")} · See shop</small></span></a>
      ${l.description ? `<p class="desc">${esc(l.description)}</p>` : ""}
      ${isSetup(l) ? `<h3 style="margin-top:16px">Choose your setup</h3><div class="tiers" id="tiers">${l.tiers.map((t, i) => `
          <label class="tier ${i ? "" : "on"}"><input type="radio" name="tier" value="${i}" ${i ? "" : "checked"}><span class="grow"><b>${esc(t.name)}</b>${t.includes ? `<small>${esc(t.includes)}</small>` : ""}</span><span class="tp">${money(t.price)}</span></label>`).join("")}</div>
        <button class="btn pink block" id="book">Book this setup</button>`
      : `<div class="row" style="margin:14px 0"><span class="qty"><button id="minus" aria-label="Less">−</button><input id="qty" value="1" inputmode="numeric" aria-label="Quantity"><button id="plus" aria-label="More">+</button></span><span class="muted" id="total"></span></div>
        <a class="btn wa block" id="order" target="_blank" rel="noopener">${WA} Order on WhatsApp</a>`}
      <button class="report" id="report">Report this listing</button>
    </div>
  </div>`;
  $$(".thumbs button", v).forEach(b => b.onclick = () => { $$(".thumbs button", v).forEach(x => x.classList.toggle("on", x === b)); $("#main").innerHTML = `<img src="${esc(pics[b.dataset.i])}" alt="">`; });
  $("#report").onclick = () => reportSheet(l);
  if (isSetup(l)) {
    $("#tiers").addEventListener("change", e => { tier = +e.target.value; $$(".tier", v).forEach((x, i) => x.classList.toggle("on", i === tier)); $("#price").textContent = money(l.tiers[tier].price); });
    $("#book").onclick = () => bookSheet(l, tier);
  } else {
    const upd = () => { qty = Math.max(1, Math.min(999, parseInt($("#qty").value) || 1)); $("#qty").value = qty;
      $("#total").textContent = qty > 1 ? `Total ${money(qty * l.price)}` : "";
      $("#order").href = waLink(s.whatsapp, `Hello ${s.name}, I'd like to order from Lamat Market:\n\n${qty} × ${l.title}\nPrice: ${money(l.price)} each${qty > 1 ? `\nTotal: ${money(qty * l.price)}` : ""}\n\n${pageUrl("#/l/" + l.id)}`); };
    $("#minus").onclick = () => { $("#qty").value = qty - 1; upd(); };
    $("#plus").onclick = () => { $("#qty").value = qty + 1; upd(); };
    $("#qty").oninput = upd; upd();
  }
}

function bookSheet(l, tier) {
  const t = l.tiers[tier], s = l.shop; const today = new Date().toISOString().slice(0, 10);
  openSheet(`<h2>Book ${esc(t.name)} ${esc(SETUP_NAMES[l.setup_type].toLowerCase())}</h2><p class="muted">${esc(l.title)} · <b>${money(t.price)}</b></p>
    <form id="bk"><div class="two"><div><label>Date</label><input type="date" name="date" min="${today}" required></div><div><label>Time</label><input type="time" name="time" required></div></div>
    <label>Location <small>(area, venue or address)</small></label><input name="where" required placeholder="e.g. Labadi Beach, Accra">
    <div class="two"><div><label>Occasion</label><input name="occasion" placeholder="Birthday, proposal…"></div><div><label>Guests</label><input name="guests" inputmode="numeric" placeholder="e.g. 6"></div></div>
    <label>Your name</label><input name="name" required autocomplete="name">
    <label>Anything else? <small>(colours, theme, extras)</small></label><textarea name="note"></textarea>
    <button class="btn wa block" style="margin-top:16px">${WA} Send booking on WhatsApp</button>
    <p class="muted" style="font-size:13px">The seller confirms the date and how to pay on WhatsApp.</p></form>`);
  $("#bk").onsubmit = e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    const when = new Date(`${f.date}T${f.time}`).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const msg = `Hello ${s.name}, I'd like to book from Lamat Market:\n\n${l.title}\nSetup: ${t.name} (${money(t.price)})\nDate: ${when}\nLocation: ${f.where}${f.occasion ? `\nOccasion: ${f.occasion}` : ""}${f.guests ? `\nGuests: ${f.guests}` : ""}\nName: ${f.name}${f.note ? `\nNotes: ${f.note}` : ""}\n\nIs this date available?\n${pageUrl("#/l/" + l.id)}`;
    window.open(waLink(s.whatsapp, msg), "_blank", "noopener"); closeSheet();
  };
}

function reportSheet(l) {
  openSheet(`<h2>Report this listing</h2><p class="muted">Tell us what's wrong. Lamat Market checks every report.</p>
    <form id="rp"><div class="tiers">${["Scam or fake", "Wrong price or photos", "Not allowed to sell", "Seller didn't deliver"].map((r, i) => `<label class="tier"><input type="radio" name="r" value="${r}" ${i ? "" : "checked"}><span>${r}</span></label>`).join("")}</div>
    <label>More details <small>(optional)</small></label><textarea name="more"></textarea><button class="btn block" style="margin-top:14px">Send report</button></form>`);
  $("#rp").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await rpc("mk_report", { p_listing: l.id, p_reason: f.r + (f.more ? ": " + f.more : "") }); closeSheet(); toast("Thanks, we'll take a look"); }
    catch (err) { toast(err.message); }
  };
}

/* ---------------- shopper: shop page ---------------- */
async function viewShop(v, slug) {
  let shop, items;
  try {
    if (DEMO) { items = demoFeed().filter(l => l.shop.slug === slug); shop = items[0] && items[0].shop; }
    else { [shop] = await rest(`mk_shops?slug=eq.${encodeURIComponent(slug)}&select=${SHOP_COLS}`);
      items = shop ? (await rest(`mk_listings?shop_id=eq.${shop.id}&select=${LISTING_COLS}&order=created_at.desc`)).map(l => ({ ...l, shop })) : []; }
  } catch { items = cachedFeed().filter(l => l.shop && l.shop.slug === slug); shop = items[0] && items[0].shop; }
  if (!shop) { v.innerHTML = `<a class="back" href="#/">← Back</a><div class="empty">This shop isn't open right now.</div>`; return; }
  document.title = `${shop.name} · Lamat Market`;
  v.innerHTML = `<div class="shophead"><span class="av">${avatar(shop)}</span><div class="grow"><h1>${esc(shop.name)} ${tick(shop.verified)}</h1>
      <div class="muted">${esc([shop.city, shop.region].filter(Boolean).join(", ") || "Ghana")}</div>${shop.bio ? `<p style="margin:6px 0 0">${esc(shop.bio)}</p>` : ""}</div>
      <div class="row"><a class="btn wa small" target="_blank" rel="noopener" href="${waLink(shop.whatsapp, `Hello ${shop.name}, I found your shop on Lamat Market.`)}">${WA} Chat</a>
      <button class="btn ghost small" id="share">Share shop</button></div></div>
    <div class="grid">${items.length ? items.map(card).join("") : `<div class="empty" style="grid-column:1/-1">No listings yet.</div>`}</div>`;
  $("#share").onclick = () => share(`${shop.name} on Lamat Market`, pageUrl("#/s/" + shop.slug));
}
async function share(title, url) {
  if (navigator.share) { try { await navigator.share({ title, url }); return; } catch { return; } }
  try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { prompt("Copy this link", url); }
}

/* ---------------- seller: sign in / sign up ---------------- */
function viewAuth(v, mode = "in") {
  v.innerHTML = `<div class="card-form"><h1>Sell on Lamat Market</h1><p class="muted">Open your shop for free. Buyers order straight on your WhatsApp.</p>
    <div class="tabs"><button data-m="up" class="${mode === "up" ? "on" : ""}">Open a shop</button><button data-m="in" class="${mode === "in" ? "on" : ""}">Sign in</button></div>
    <form id="auth">
      ${mode === "up" ? `<label>Shop name</label><input name="shop" required maxlength="60" placeholder="e.g. Ama's Gift Corner">` : ""}
      <label>WhatsApp number <small>(buyers will message you here)</small></label><input name="phone" required inputmode="tel" autocomplete="tel" placeholder="024 000 0000">
      ${mode === "up" ? `<div class="two"><div><label>Region</label><select name="region" required><option value="">Choose…</option>${REGIONS.map(r => `<option>${r}</option>`).join("")}</select></div>
        <div><label>Town or area</label><input name="city" maxlength="60" placeholder="e.g. East Legon"></div></div>` : ""}
      <label>${mode === "up" ? "Make a 6-digit PIN" : "Your 6-digit PIN"}</label><input name="pin" required inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="${mode === "up" ? "new-password" : "current-password"}" type="password">
      <p class="err" id="err"></p>
      <button class="btn pink block">${mode === "up" ? "Open my shop" : "Sign in"}</button>
      ${mode === "up" ? `<p class="muted" style="font-size:13px">Lamat Market checks every new shop before it shows to buyers, usually within a day.</p>` : `<p class="muted" style="font-size:13px">Forgot your PIN? Message Lamat Market on WhatsApp to reset it.</p>`}
    </form></div>`;
  $$(".tabs button", v).forEach(b => b.onclick = () => viewAuth(v, b.dataset.m));
  $("#auth").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); const btn = e.target.querySelector("button.btn");
    btn.disabled = true; $("#err").textContent = "";
    try {
      const t = mode === "up" ? await rpc("mk_signup", { p_phone: f.phone, p_pin: f.pin, p_shop: f.shop, p_region: f.region, p_city: f.city })
                              : await rpc("mk_login", { p_phone: f.phone, p_pin: f.pin });
      if (!t) throw new Error("Phone number or PIN is wrong");
      localStorage.setItem(TOKEN_KEY, t); route();
    } catch (err) { $("#err").textContent = err.message; btn.disabled = false; }
  };
}

/* ---------------- seller: dashboard ---------------- */
let me = null;
async function loadMe() {
  try { me = await rpc("mk_me", { p_token: token() }); localStorage.setItem(ME_KEY, JSON.stringify(me)); }
  catch (e) { if (e.signedOut) { me = null; throw e; } me = JSON.parse(localStorage.getItem(ME_KEY) || "null"); if (!me) throw e; }
  return me;
}

async function viewDash(v) {
  try { await loadMe(); } catch (e) { if (e.signedOut) return viewAuth(v); v.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const s = me.shop, waiting = await db.all().catch(() => []);
  const status = { pending: `<div class="banner pending"><b>Your shop is waiting for a check.</b> Add your products and setups now. They show to buyers once Lamat Market approves your shop.</div>`,
    suspended: `<div class="banner suspended"><b>Your shop is paused.</b> Buyers can't see it right now. Message Lamat Market on WhatsApp to sort it out.</div>`,
    approved: `<div class="banner ok"><b>Your shop is live.</b> Share your link so buyers can find you.</div>` }[s.status];
  const list = [...waiting.map(w => ({ ...w.listing, photos: w.photos.filter(p => typeof p === "string"), _waiting: true })), ...me.listings.filter(l => !waiting.some(w => w.id === l.id))];
  v.innerHTML = `<div class="dash-head"><span class="av">${avatar(s)}</span><h1>${esc(s.name)} ${tick(s.verified)}</h1>
      <a class="btn ghost small" href="#/sell/shop">Shop details</a>${me.is_admin ? `<a class="btn small" href="#/admin">Admin</a>` : ""}</div>
    ${status}
    <div class="row" style="margin-bottom:12px"><a class="btn pink" href="#/sell/new">+ Add product or setup</a>
      ${s.status === "approved" ? `<button class="btn ghost" id="share">Share my shop</button><a class="btn ghost" href="#/s/${esc(s.slug)}">View my shop</a>` : ""}<span class="grow"></span><button class="btn ghost small" id="out">Sign out</button></div>
    ${waiting.length ? `<div class="outbox">${waiting.length} listing${waiting.length > 1 ? "s are" : " is"} saved on this phone and will upload when you're back online.</div>` : ""}
    <div class="mine">${list.length ? list.map(l => `<div class="it"><div class="ph">${photo(l)}</div><div class="grow"><b>${esc(l.title)}</b><br>
        <span class="muted">${isSetup(l) ? "from " : ""}${money(l.price)} · ${esc(catOf(l))}</span><br>
        ${l._waiting ? `<span class="pill wait">Waiting to upload</span>` : `<span class="pill ${l.status}">${{ active: "Showing", hidden: "Hidden", removed: "Removed by Lamat Market" }[l.status]}</span>`}</div>
        ${l.status === "removed" ? "" : `<a class="btn ghost small" href="#/sell/edit/${l.id}">Edit</a>`}</div>`).join("")
      : `<div class="empty"><b>No listings yet.</b><p class="muted">Add your first product, or a decor or picnic setup with Basic, Premium and Luxury prices.</p></div>`}</div>`;
  $("#out").onclick = async () => { try { await rpc("mk_logout", { p_token: token() }); } catch {} localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ME_KEY); route(); };
  const sh = $("#share"); if (sh) sh.onclick = () => share(`${s.name} on Lamat Market`, pageUrl("#/s/" + s.slug));
  syncOutbox();
}

async function viewShopEdit(v) {
  try { await loadMe(); } catch (e) { return viewAuth(v); }
  const s = me.shop; let logo = s.logo_url;
  v.innerHTML = `<div class="card-form"><a class="back" href="#/sell">← My shop</a><h1>Shop details</h1>
    <form id="sf"><label>Logo or photo</label><div class="photos"><label class="add" id="logo">${logo ? `<img src="${esc(logo)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:10px">` : "Add<br>logo"}<input type="file" accept="image/*"></label></div>
      <label>Shop name</label><input name="name" required maxlength="60" value="${esc(s.name)}">
      <label>WhatsApp number for orders</label><input name="whatsapp" required inputmode="tel" value="${esc(nicePhone(s.whatsapp))}">
      <div class="two"><div><label>Region</label><select name="region">${REGIONS.map(r => `<option ${r === s.region ? "selected" : ""}>${r}</option>`).join("")}</select></div>
      <div><label>Town or area</label><input name="city" maxlength="60" value="${esc(s.city)}"></div></div>
      <label>About your shop <small>(what you sell, delivery, hours)</small></label><textarea name="bio" maxlength="400">${esc(s.bio)}</textarea>
      <p class="err" id="err"></p><button class="btn pink block">Save</button></form></div>`;
  const pickLogo = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { logo = await uploadPhoto(await shrink(f, 512)); $("#logo").innerHTML = `<img src="${esc(logo)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:10px"><input type="file" accept="image/*">`; $("#logo input").onchange = pickLogo; }
    catch (err) { toast(err.offline ? "Connect to the internet to change your logo" : err.message); }
  };
  $("#logo input").onchange = pickLogo;
  $("#sf").onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await rpc("mk_save_shop", { p_token: token(), p: { ...f, logo_url: logo } }); toast("Saved"); location.hash = "#/sell"; }
    catch (err) { $("#err").textContent = err.offline ? "You're offline. Try again when you have network." : err.message; }
  };
}

async function viewListingEdit(v, id) {
  try { await loadMe(); } catch (e) { return viewAuth(v); }
  const waiting = id ? (await db.all().catch(() => [])).find(w => w.id === id) : null;
  const old = waiting ? { ...waiting.listing, photos: waiting.photos } : me.listings.find(l => l.id === id);
  const l = old ? JSON.parse(JSON.stringify({ ...old, photos: [] })) : { id: uuid(), kind: "product", setup_type: "decor", title: "", description: "", category: CATEGORIES[0], price: "", tiers: DEFAULT_TIERS, status: "active" };
  if (!l.tiers || !l.tiers.length) l.tiers = JSON.parse(JSON.stringify(DEFAULT_TIERS));
  let photos = old ? [...old.photos] : [];     // each is a URL (uploaded) or a Blob (waiting)
  const thumb = p => (typeof p === "string" ? p : (p._url || (p._url = URL.createObjectURL(p))));
  const draw = () => {
    v.innerHTML = `<div class="card-form"><a class="back" href="#/sell">← My shop</a><h1>${old ? "Edit listing" : "Add a listing"}</h1>
    <form id="lf"><label>What are you listing?</label><div class="seg"><button type="button" data-k="product" class="${l.kind === "product" ? "on" : ""}">A product</button><button type="button" data-k="setup" class="${l.kind === "setup" ? "on" : ""}">A setup to book</button></div>
      ${l.kind === "setup" ? `<label>Type of setup</label><div class="seg"><button type="button" data-st="decor" class="${l.setup_type === "decor" ? "on" : ""}">Decor</button><button type="button" data-st="picnic" class="${l.setup_type === "picnic" ? "on" : ""}">Picnic</button></div>` : ""}
      <label>Photos <small>(up to 6, the first is the cover)</small></label>
      <div class="photos" id="photos">${photos.map((p, i) => `<div class="p"><img src="${esc(thumb(p))}" alt=""><button type="button" data-rm="${i}" aria-label="Remove photo">×</button></div>`).join("")}
        ${photos.length < 6 ? `<label class="add">+ Photo<input type="file" accept="image/*" multiple></label>` : ""}</div>
      <label>Title</label><input name="title" required maxlength="80" value="${esc(l.title)}" placeholder="${l.kind === "setup" ? "e.g. Beach picnic for two" : "e.g. Pink gift box with ribbon"}">
      ${l.kind === "product" ? `<div class="two"><div><label>Price (GH₵)</label><input name="price" required inputmode="decimal" value="${esc(l.price)}"></div>
        <div><label>Category</label><select name="category">${CATEGORIES.map(c => `<option ${c === l.category ? "selected" : ""}>${c}</option>`).join("")}</select></div></div>`
      : `<label>Setup types and prices <small>(price changes with the type of setup)</small></label><div id="tiers">${l.tiers.map((t, i) => `<div class="tier-edit">
          <div class="two"><div><label>Setup type</label><input data-t="${i}" data-f="name" value="${esc(t.name)}" placeholder="e.g. Premium"></div><div><label>Price (GH₵)</label><input data-t="${i}" data-f="price" inputmode="decimal" value="${esc(t.price)}"></div></div>
          <label>What's included</label><input data-t="${i}" data-f="includes" value="${esc(t.includes)}" placeholder="e.g. Balloons, flowers, rug, 2 hours">
          ${l.tiers.length > 1 ? `<button type="button" class="btn danger small" data-del="${i}" style="margin-top:8px">Remove</button>` : ""}</div>`).join("")}</div>
        ${l.tiers.length < 6 ? `<button type="button" class="btn ghost small" id="addtier">+ Add setup type</button>` : ""}`}
      <label>Description</label><textarea name="description" maxlength="1500" placeholder="${l.kind === "setup" ? "Where you set up, how long it lasts, delivery fees, booking notice…" : "Size, colours, delivery…"}">${esc(l.description)}</textarea>
      <label class="row" style="font-weight:500"><input type="checkbox" name="hidden" style="width:auto" ${l.status === "hidden" ? "checked" : ""}> Hide from buyers for now</label>
      <p class="err" id="err"></p>
      <button class="btn pink block" id="save">Save</button>
      ${old ? `<button type="button" class="btn danger block" id="del" style="margin-top:10px">Delete listing</button>` : ""}
    </form></div>`;
    const keep = () => { const f = new FormData($("#lf")); l.title = f.get("title"); l.description = f.get("description");
      if (l.kind === "product") { l.price = f.get("price"); l.category = f.get("category"); } l.status = f.get("hidden") ? "hidden" : "active";
      $$("[data-t]", v).forEach(i => { l.tiers[i.dataset.t][i.dataset.f] = i.value; }); };
    $$("[data-k]", v).forEach(b => b.onclick = () => { keep(); l.kind = b.dataset.k; draw(); });
    $$("[data-st]", v).forEach(b => b.onclick = () => { keep(); l.setup_type = b.dataset.st; draw(); });
    $$("[data-rm]", v).forEach(b => b.onclick = () => { keep(); photos.splice(+b.dataset.rm, 1); draw(); });
    $$("[data-del]", v).forEach(b => b.onclick = () => { keep(); l.tiers.splice(+b.dataset.del, 1); draw(); });
    const at = $("#addtier"); if (at) at.onclick = () => { keep(); l.tiers.push({ name: "", price: "", includes: "" }); draw(); };
    const fi = $("#photos input"); if (fi) fi.onchange = async e => {
      keep();
      for (const f of [...e.target.files].slice(0, 6 - photos.length)) { try { photos.push(await shrink(f)); } catch (err) { toast(err.message); } }
      draw();
    };
    const del = $("#del"); if (del) del.onclick = async () => {
      if (!confirm("Delete this listing?")) return;
      try { await db.del(l.id); if (!waiting) await rpc("mk_delete_listing", { p_token: token(), p_id: l.id }); location.hash = "#/sell"; }
      catch (err) { $("#err").textContent = err.offline ? "You're offline. Try again when you have network." : err.message; }
    };
    $("#lf").onsubmit = async e => {
      e.preventDefault(); keep();
      const listing = { id: l.id, kind: l.kind, setup_type: l.kind === "setup" ? l.setup_type : null, title: l.title.trim(), description: l.description,
        category: l.kind === "setup" ? SETUP_NAMES[l.setup_type] : l.category, price: String(l.price || "").replace(/[^\d.]/g, ""),
        tiers: l.tiers.map(t => ({ ...t, price: String(t.price || "").replace(/[^\d.]/g, "") })).filter(t => t.name.trim() && t.price), status: l.status };
      if (listing.kind === "setup" && !listing.tiers.length) return ($("#err").textContent = "Add at least one setup type with a price");
      if (listing.kind === "product" && !listing.price) return ($("#err").textContent = "Enter a price");
      if (!photos.length && !confirm("Listings with photos sell much better. Save without a photo?")) return;
      const btn = $("#save"); btn.disabled = true; btn.textContent = "Saving…";
      const item = { id: l.id, listing, photos: [...photos] };
      await db.put(item);                                         // safe on the phone first
      try {
        for (let i = 0; i < item.photos.length; i++) if (typeof item.photos[i] !== "string") { item.photos[i] = await uploadPhoto(item.photos[i]); await db.put(item); }
        await rpc("mk_save_listing", { p_token: token(), p: { ...listing, photos: item.photos } });
        await db.del(l.id); toast("Saved");
      } catch (err) {
        if (!err.offline) { btn.disabled = false; btn.textContent = "Save"; $("#err").textContent = err.message; return; }
        toast("Saved on this phone. It will upload when you're online.");
      }
      location.hash = "#/sell";
    };
  };
  draw();
}

/* ---------------- admin ---------------- */
async function viewAdmin(v, tab = "shops") {
  if (!token()) return viewAuth(v);
  let data;
  try { data = await rpc("mk_admin_overview", { p_token: token() }); }
  catch (e) {
    if (e.signedOut) return viewAuth(v);
    v.innerHTML = `<div class="card-form"><h1>Admin</h1><p class="muted">Enter the admin code to manage Lamat Market from this account.</p>
      <form id="ac"><label>Admin code</label><input name="code" required autocomplete="off"><p class="err" id="err"></p><button class="btn pink block">Unlock admin</button></form></div>`;
    $("#ac").onsubmit = async ev => { ev.preventDefault();
      try { await rpc("mk_claim_admin", { p_token: token(), p_code: new FormData(ev.target).get("code") }); toast("You're the admin now"); viewAdmin(v); }
      catch (err) { $("#err").textContent = err.message; } };
    return;
  }
  const pending = data.shops.filter(s => s.status === "pending").length;
  const act = async (name, args) => { try { await rpc(name, { p_token: token(), ...args }); viewAdmin(v, tab); } catch (e) { toast(e.message); } };
  const rows = {
    shops: data.shops.map(s => `<div class="it"><span class="av">${avatar(s)}</span><div class="grow"><b>${esc(s.name)}</b> ${tick(s.verified)} <span class="pill ${s.status}">${s.status}</span><br>
        <span class="muted">${esc(nicePhone(s.phone))} · ${esc([s.city, s.region].filter(Boolean).join(", "))} · ${s.listing_count} listing${s.listing_count == 1 ? "" : "s"}</span></div>
        <a class="btn wa small" target="_blank" rel="noopener" href="${waLink(s.whatsapp, `Hello ${s.name}, this is Lamat Market.`)}">${WA}</a>
        ${s.status === "approved" ? `<button class="btn ghost small" data-a="shop" data-id="${s.id}" data-s="approved" data-v="${!s.verified}">${s.verified ? "Remove badge" : "Verify"}</button><button class="btn danger small" data-a="shop" data-id="${s.id}" data-s="suspended">Pause</button>`
          : `<button class="btn pink small" data-a="shop" data-id="${s.id}" data-s="approved">Approve</button>${s.status === "pending" ? `<button class="btn danger small" data-a="shop" data-id="${s.id}" data-s="suspended">Decline</button>` : ""}`}
        <a class="btn ghost small" href="#/s/${esc(s.slug)}">Open</a></div>`),
    reports: data.reports.map(r => `<div class="it"><div class="grow"><b>${esc(r.reason)}</b><br><span class="muted">${esc(r.listing.title)} · ${esc(r.listing.shop)} · ${new Date(r.created_at).toLocaleDateString("en-GB")}</span> <span class="pill ${r.listing.status}">${r.listing.status}</span></div>
        <a class="btn ghost small" href="#/l/${r.listing.id}">View</a><button class="btn ghost small" data-a="listing" data-id="${r.listing.id}" data-s="hidden">Hide</button>
        <button class="btn danger small" data-a="listing" data-id="${r.listing.id}" data-s="removed">Remove</button><button class="btn ghost small" data-a="clear" data-id="${r.id}">Dismiss</button></div>`),
    listings: data.listings.map(l => `<div class="it"><div class="ph" style="width:56px;height:56px;border-radius:10px;overflow:hidden">${l.photo ? `<img src="${esc(l.photo)}" alt="">` : ICON}</div>
        <div class="grow"><b>${esc(l.title)}</b><br><span class="muted">${esc(l.shop)} · ${money(l.price)}</span> <span class="pill ${l.status}">${l.status}</span></div>
        ${l.status === "active" ? `<button class="btn ghost small" data-a="listing" data-id="${l.id}" data-s="hidden">Hide</button><button class="btn danger small" data-a="listing" data-id="${l.id}" data-s="removed">Remove</button>`
          : `<button class="btn ghost small" data-a="listing" data-id="${l.id}" data-s="active">Restore</button>`}</div>`),
  };
  v.innerHTML = `<div class="dash-head"><h1>Lamat Market admin</h1><a class="btn ghost small" href="#/sell">My shop</a></div>
    <div class="stat"><div><b>${data.shops.length}</b>shops</div><div><b>${pending}</b>waiting</div><div><b>${data.listings.filter(l => l.status === "active").length}</b>listings showing</div><div><b>${data.reports.length}</b>reports</div></div>
    <div class="tabs">${[["shops", `Sellers${pending ? ` (${pending})` : ""}`], ["reports", `Reports${data.reports.length ? ` (${data.reports.length})` : ""}`], ["listings", "Listings"]].map(([k, t]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${t}</button>`).join("")}</div>
    <div class="admin-list">${rows[tab].join("") || `<div class="empty">Nothing here.</div>`}</div>`;
  $$("[data-tab]", v).forEach(b => b.onclick = () => viewAdmin(v, b.dataset.tab));
  $$("[data-a]", v).forEach(b => b.onclick = () => {
    const d = b.dataset;
    if (d.a === "shop") act("mk_admin_set_shop", { p_shop: d.id, p_status: d.s, p_verified: d.v === undefined ? null : d.v === "true" });
    if (d.a === "listing") { if (d.s === "removed" && !confirm("Remove this listing? The seller can't bring it back.")) return; act("mk_admin_set_listing", { p_listing: d.id, p_status: d.s }); }
    if (d.a === "clear") act("mk_admin_clear_report", { p_report: +d.id });
  });
}

/* ---------------- router ---------------- */
async function route() {
  const v = $("#view"); const h = location.hash.replace(/^#\/?/, "").split("/");
  document.title = "Lamat Market"; closeSheet(); window.scrollTo(0, 0);
  $$(".nav a").forEach(a => a.classList.toggle("on", (a.dataset.nav === "sell") === ["sell", "admin"].includes(h[0])));
  if (h[0] === "l" && h[1]) return viewListing(v, h[1]);
  if (h[0] === "s" && h[1]) return viewShop(v, decodeURIComponent(h[1]));
  if (h[0] === "admin") return viewAdmin(v);
  if (h[0] === "sell") {
    if (!token()) return viewAuth(v, "up");
    if (h[1] === "new") return viewListingEdit(v, null);
    if (h[1] === "edit") return viewListingEdit(v, h[2]);
    if (h[1] === "shop") return viewShopEdit(v);
    return viewDash(v);
  }
  return viewFeed(v);
}
addEventListener("hashchange", route);
$("#offline").hidden = navigator.onLine;
route();
syncOutbox();
if ("serviceWorker" in navigator && !DEMO) navigator.serviceWorker.register("sw.js").catch(() => {});

/* ---------------- demo data (?demo) ---------------- */
function demoFeed() {
  const shops = [
    { id: "s1", name: "Lamat Boxes and Decor", slug: "lamat", whatsapp: "233240000000", region: "Greater Accra", city: "Osu", bio: "Gift boxes, packaging and dreamy setups.", logo_url: "../img/lamat-mark.webp", verified: true },
    { id: "s2", name: "Golden Hour Picnics", slug: "golden-hour", whatsapp: "233200000000", region: "Greater Accra", city: "Labadi", bio: "", logo_url: "", verified: false },
    { id: "s3", name: "Kente & Co", slug: "kente-co", whatsapp: "233550000000", region: "Ashanti", city: "Kumasi", bio: "", logo_url: "", verified: true },
  ];
  const T = (a, b, c) => [{ name: "Basic", price: a, includes: "Balloons, backdrop, table" }, { name: "Premium", price: b, includes: "Basic + flowers, neon sign, cake stand" }, { name: "Luxury", price: c, includes: "Premium + full floral arch, lights, photographer" }];
  return [
    { id: "d1", kind: "setup", setup_type: "decor", title: "Birthday room decor", description: "We set up at your home or venue anywhere in Accra.", price: 600, tiers: T(600, 1200, 2500), shop: shops[0], photos: ["../img/boxes.webp"] },
    { id: "d2", kind: "setup", setup_type: "picnic", title: "Sunset beach picnic for two", description: "Rug, cushions, low table, snacks platter. 2 hours.", price: 450, tiers: [{ name: "Classic", price: 450, includes: "Rug, cushions, snacks" }, { name: "Romantic", price: 800, includes: "Classic + flowers, candles, speaker" }], shop: shops[1], photos: [] },
    { id: "d3", kind: "product", title: "Pink gift box with ribbon (set of 3)", description: "", price: 85, category: "Gifts & boxes", tiers: [], shop: shops[0], photos: ["../img/bag.webp"] },
    { id: "d4", kind: "product", title: "Kente stole, graduation", description: "Handwoven in Bonwire.", price: 220, category: "Fashion", tiers: [], shop: shops[2], photos: [] },
    { id: "d5", kind: "setup", setup_type: "picnic", title: "Family garden picnic (6 people)", description: "", price: 900, tiers: [{ name: "Standard", price: 900, includes: "" }, { name: "Deluxe", price: 1500, includes: "Games, bouquet, grazing board" }], shop: shops[1], photos: [] },
  ];
}
async function demoRpc(name) {
  if (name === "mk_signup" || name === "mk_login") return "demo";
  if (name === "mk_me") return { phone: "233240000000", is_admin: true, shop: { ...demoFeed()[0].shop, status: "approved" }, listings: demoFeed().filter(l => l.shop.id === "s1").map(l => ({ ...l, status: "active" })) };
  if (name === "mk_admin_overview") return { shops: [{ ...demoFeed()[1].shop, status: "pending", phone: "233200000000", listing_count: 2 }, { ...demoFeed()[0].shop, status: "approved", phone: "233240000000", listing_count: 2 }],
    reports: [{ id: 1, reason: "Wrong price or photos", created_at: new Date().toISOString(), listing: { id: "d4", title: "Kente stole, graduation", status: "active", shop: "Kente & Co" } }],
    listings: demoFeed().map(l => ({ id: l.id, title: l.title, status: "active", price: l.price, photo: l.photos[0], shop: l.shop.name })) };
  return null;
}
