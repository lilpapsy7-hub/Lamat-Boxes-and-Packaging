/* Papsy's Market Place: buy and sell anything in Ghana.
 * Anyone can post an ad with photos; buyers tap "Show contact" and call or WhatsApp the seller.
 * Accounts are phone number + 6-digit PIN. No payments go through the site.
 * Add ?demo to the address to try it on sample ads kept in this browser. */
"use strict";

const API = "https://vbvkwahmdckypmoczuhz.supabase.co";
const KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZidmt3YWhtZGNreXBtb2N6dWh6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcyMzkyODQsImV4cCI6MjExMjgxNTI4NH0.5otZapOjEbAUn39qZfjn0Dyv9sdKif7Ez1U2IChtKwI";
const DEMO = new URLSearchParams(location.search).has("demo");
const TOKEN_KEY = "pm.token", SAVED_KEY = "pm.saved.v1";

const CATEGORIES = [
  ["Vehicles", "car"], ["Property", "house"], ["Phones & tablets", "phone"], ["Electronics", "tv"], ["Computers", "laptop"],
  ["Home & furniture", "sofa"], ["Fashion", "shirt"], ["Beauty & health", "drop"], ["Babies & kids", "bottle"],
  ["Food & drinks", "bowl"], ["Food & agriculture", "leaf"], ["Animals & pets", "paw"], ["Services", "tools"], ["Jobs", "case"],
  ["Repair & construction", "brick"], ["Sports & hobbies", "ball"], ["Events & tickets", "ticket"], ["Other", "dots"]];
const CAT_NAMES = CATEGORIES.map(c => c[0]);
const REGIONS = ["Greater Accra", "Ashanti", "Central", "Eastern", "Western", "Western North", "Volta", "Oti", "Northern",
  "Savannah", "North East", "Upper East", "Upper West", "Bono", "Bono East", "Ahafo"];
const EVENTS = "Events & tickets";
const NO_CONDITION = ["Property", "Services", "Jobs", "Animals & pets", "Food & agriculture", "Food & drinks", EVENTS];
// Any kind of vendor can open a store.
const STORE_TYPES = [["shop", "Shop or trader"], ["food", "Food vendor"], ["services", "Services"], ["events", "Event host"], ["farm", "Farm or agro"], ["other", "Other"]];
const storeType = k => (STORE_TYPES.find(t => t[0] === k) || STORE_TYPES[0])[1];
const typeOpts = sel => STORE_TYPES.map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${l}</option>`).join("");
const isEvent = a => a.category === EVENTS && a.event_at;
const evDay = t => new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const evTime = t => new Date(t).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "");
const evPrice = a => a.price == null ? "Tickets: ask host" : Number(a.price) === 0 ? "Free entry" : `From ${money(a.price)}`;

/* ---------------- small helpers ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => n === null || n === undefined || n === "" ? "Contact for price"
  : "GH₵ " + Number(n).toLocaleString("en-GH", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const intl = p => { let d = String(p || "").replace(/\D/g, ""); if (/^0\d{9}$/.test(d)) d = "233" + d.slice(1); return d; };
const nicePhone = p => { const d = intl(p); return d.startsWith("233") ? "0" + d.slice(3).replace(/(\d{2})(\d{3})(\d{4})/, "$1 $2 $3") : d; };
const token = () => localStorage.getItem(TOKEN_KEY);
const region = () => localStorage.getItem("pm.region") || "";
const setRegion = r => { if (r) localStorage.setItem("pm.region", r); else localStorage.removeItem("pm.region"); paintNav(); };
const place = a => [a.city, a.region].filter(Boolean).join(", ");
const ago = t => {
  const s = (Date.now() - new Date(t)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 2) return "Yesterday";
  if (s < 86400 * 30) return `${Math.round(s / 86400)} days ago`;
  return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};
const since = t => new Date(t).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const qs = o => Object.entries(o).filter(([, v]) => v !== "" && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3200);
}
function openSheet(html) {
  $("#sheet-body").innerHTML = html; $("#sheet").hidden = false; document.body.classList.add("locked");
}
const closeSheet = () => { $("#sheet").hidden = true; document.body.classList.remove("locked"); };
document.addEventListener("click", e => { if (e.target.closest("[data-close]")) closeSheet(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

/* ---------------- icons ---------------- */
const ICONS = {
  car: '<path d="M5 16V12l2-5h10l2 5v4M3.5 16h17M7 16v2.5M17 16v2.5"/><circle cx="7.5" cy="13" r=".6"/><circle cx="16.5" cy="13" r=".6"/>',
  house: '<path d="M4 11l8-6.5 8 6.5M6 9.5V20h12V9.5M10 20v-5h4v5"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 17.5h2"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="1.8"/><path d="M9 21h6M12 17v4"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.4"/><path d="M3 19h18l-2-4H5z"/>',
  sofa: '<path d="M5 11V8.5A2.5 2.5 0 0 1 7.5 6h9A2.5 2.5 0 0 1 19 8.5V11"/><path d="M3 12a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3zM6 17v2M18 17v2"/>',
  shirt: '<path d="M8 4l-4.5 3 2 4L8 10v10h8V10l2.5 1 2-4L16 4c-.5 1.7-2 2.6-4 2.6S8.5 5.7 8 4z"/>',
  drop: '<path d="M12 3.5s6 6.4 6 10.5a6 6 0 0 1-12 0c0-4.1 6-10.5 6-10.5z"/><path d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2.5"/>',
  bottle: '<path d="M10 3h4M10.5 3v3L8 9v11h8V9l-2.5-3V3M8 13h8"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14z"/><path d="M5 19c3-4 6-6.5 9.5-8.5"/>',
  paw: '<circle cx="7" cy="10" r="1.8"/><circle cx="10.5" cy="6.5" r="1.8"/><circle cx="14.5" cy="6.5" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M12.5 11.5c-3 0-5.5 4-5.5 6 0 1.7 2 2 3 1.5s2-.6 3 0 3 .2 3-1.5c0-2-2.5-6-3.5-6z"/>',
  tools: '<path d="M14.5 5.5a4 4 0 0 0 5 5L12 18a2.1 2.1 0 0 1-3-3z"/><path d="M4 4l5 5M3.5 7.5l4-4"/>',
  case: '<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M9 7V5h6v2M3 12.5h18"/>',
  brick: '<path d="M3 6h18v12H3zM3 10h18M3 14h18M9 6v4M15 6v4M6 10v4M12 10v4M18 10v4M9 14v4M15 14v4"/>',
  ball: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5l4 3-1.5 4.5h-5L8 10.5zM12 3.5v4M16 10.5l4-1M14.5 15l2.5 3.5M9.5 15L7 18.5M8 10.5l-4-1"/>',
  dots: '<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>',
  pin: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>',
  call: '<path d="M5 4h3.5l1.5 4-2 1.5a11 11 0 0 0 6.5 6.5L16 14l4 1.5V19a1.5 1.5 0 0 1-1.6 1.5C10.5 20 4 13.5 3.5 5.6A1.5 1.5 0 0 1 5 4z"/>',
  share: '<circle cx="6" cy="12" r="2.3"/><circle cx="17.5" cy="6" r="2.3"/><circle cx="17.5" cy="18" r="2.3"/><path d="M8 11l7.5-4M8 13l7.5 4"/>',
  flag: '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  camera: '<path d="M4 8h3.5L9 5.5h6L16.5 8H20v11H4z"/><circle cx="12" cy="13.2" r="3.4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  bowl: '<path d="M3 11h18a9 9 0 0 1-18 0zM8 20h8M9 7c0-1.5 1-2 1-3.5M13 7c0-1.5 1-2 1-3.5"/>',
  shield: '<path d="M12 3l7 3v5.5c0 4.4-3 8.2-7 9.5-4-1.3-7-5.1-7-9.5V6z"/><path d="M9 12l2 2 4-4"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  ticket: '<path d="M4 7h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/><path d="M14 7v10" stroke-dasharray="2 2"/>',
  cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  store: '<path d="M4 9l1.5-5h13L20 9M4 9v11h16V9M4 9c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3M10 20v-5h4v5"/>',
};
const icon = (n, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ""}</svg>`;
const WA = `<svg class="ic" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.6 2.1 1.1 1 2 1.3 2.3 1.4.3.1.5.1.6-.1l.9-1.1c.2-.3.4-.2.7-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.1 1.4z"/></svg>`;
const catIcon = name => (CATEGORIES.find(c => c[0] === name) || ["", "dots"])[1];

/* ---------------- online database ---------------- */
async function rpc(name, args) {
  if (DEMO) return demoRpc(name, args || {});
  let r;
  try {
    r = await fetch(`${API}/rest/v1/rpc/${name}`, { method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(args || {}) });
  } catch { throw new Error("No network right now. Check your data and try again."); }
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error((body && body.message) || "Something went wrong. Try again.");
    if (body && body.code === "28000") { localStorage.removeItem(TOKEN_KEY); me = null; e.signedOut = true; }
    throw e;
  }
  return body;
}
async function uploadPhoto(blob) {
  if (DEMO) return demoPhoto(blob);
  const fd = new FormData(); fd.append("token", token()); fd.append("file", blob, "photo.webp");
  let r;
  try { r = await fetch(`${API}/functions/v1/pm-photo`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}` }, body: fd }); }
  catch { throw new Error("No network right now. Your ad is not posted yet."); }
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.url) throw new Error(body.error || "Photo upload failed");
  return body.url;
}
// Photos are shrunk on the phone before upload so ads post quickly on mobile data.
async function shrink(file, max = 1280) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error("That file isn't a photo");
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(b => res(b), "image/webp", 0.8));
}

let me = null;
async function loadMe(force) {
  if (!token()) return (me = null);
  if (me && !force) return me;
  try { me = await rpc("pm_me", { p_token: token() }); } catch (e) { if (e.signedOut) me = null; else throw e; }
  return me;
}

/* ---------------- saved ads (on this phone) ---------------- */
const savedList = () => { try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; } };
const isSaved = id => savedList().some(a => a.id === id);
function toggleSave(ad) {
  let l = savedList();
  if (l.some(a => a.id === ad.id)) l = l.filter(a => a.id !== ad.id); else l.unshift(ad);
  localStorage.setItem(SAVED_KEY, JSON.stringify(l.slice(0, 200)));
  return l.some(a => a.id === ad.id);
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-save]"); if (!b) return;
  e.preventDefault(); e.stopPropagation();
  const ad = (window.__ads || {})[b.dataset.save]; if (!ad) return;
  const on = toggleSave(ad);
  $$(`[data-save="${ad.id}"]`).forEach(x => { x.classList.toggle("on", on); x.setAttribute("aria-pressed", on); });
  toast(on ? "Saved. Find it under Saved." : "Removed from Saved");
});

/* ---------------- pieces ---------------- */
const remember = list => { window.__ads = window.__ads || {}; list.forEach(a => (window.__ads[a.id] = a)); return list; };
const cover = (a, cls = "") => a.photos && a.photos[0]
  ? `<img src="${esc(a.photos[0])}" alt="" loading="lazy" class="${cls}">`
  : `<span class="noph">${icon(catIcon(a.category))}</span>`;
const priceHtml = (a, big) => `<span class="price${big ? " big" : ""}">${a.price == null ? `<span class="ask">Contact for price</span>` : esc(money(a.price))}</span>`;

function card(a) {
  return `<a class="card" href="#/ad/${a.id}">
    <div class="ph">${cover(a)}${isEvent(a) ? `<span class="evdate"><b>${new Date(a.event_at).getDate()}</b>${new Date(a.event_at).toLocaleDateString("en-GB", { month: "short" })}</span>` : ""}
      ${a.boosted ? `<span class="boost">Top ad</span>` : ""}
      ${a.status === "sold" ? `<span class="sold">Sold</span>` : ""}
      <button class="heart${isSaved(a.id) ? " on" : ""}" data-save="${a.id}" aria-label="Save this ad" aria-pressed="${isSaved(a.id)}">${icon("heart")}</button></div>
    <div class="info"><div class="t">${esc(a.title)}</div>
      ${isEvent(a) ? `<div class="evline">${icon("cal")}${esc(evDay(a.event_at))}, ${esc(evTime(a.event_at))}</div><div class="evp">${esc(evPrice(a))}</div>` : `${priceHtml(a)}${a.negotiable ? ` <span class="neg">Negotiable</span>` : ""}`}
      <div class="m">${icon("pin")}<span>${esc(isEvent(a) ? a.venue || a.city || a.region : a.city || a.region)}</span></div>
      ${a.stock != null && a.stock > 0 && a.stock <= 3 ? `<div class="low">Only ${a.stock} left</div>` : ""}<div class="w">${a.condition ? `<span class="cond">${a.condition === "new" ? "Brand new" : "Used"}</span>` : ""}<span>${ago(a.created_at)}</span></div></div></a>`;
}
const grid = (list, empty) => list.length ? `<div class="grid">${remember(list).map(card).join("")}</div>` : empty;
const opts = (list, val, first) => (first !== undefined ? `<option value="">${esc(first)}</option>` : "") +
  list.map(x => `<option${x === val ? " selected" : ""}>${esc(x)}</option>`).join("");
const skel = n => `<div class="grid">${Array.from({ length: n }, () => `<div class="card sk"><div class="ph"></div><div class="info"><i></i><i></i></div></div>`).join("")}</div>`;

/* ---------------- home ---------------- */
async function viewHome(v) {
  v.innerHTML = `
    <section class="hero"><div class="wrap">
      <h1>Buy and sell anything in Ghana</h1>
      <p>Phones, cars, houses, fashion and services from sellers near you. Find it, call the seller, meet and pay in person.</p>
      <a class="btn coral" href="#/post">Post a free ad</a><a class="btn light" href="#/browse">Browse all ads</a>
    </div></section>
    <div class="wrap">
      <div class="tiles" id="tiles">${Array.from({ length: 4 }, () => `<div class="tile"><h2>&nbsp;</h2><div class="four">${"<a><span class=\"noph\"></span></a>".repeat(4)}</div></div>`).join("")}</div>
      <section class="box"><h2>Shop by category</h2><div class="cats">${CATEGORIES.map(([n, i]) =>
        `<a href="#/browse?${qs({ cat: n })}" class="cat"><span class="ci">${icon(i)}</span><span>${esc(n)}</span><small data-count="${esc(n)}"></small></a>`).join("")}</div></section>
      <section class="box" id="evbox" hidden><div class="head"><h2>Upcoming events</h2><a href="#/events">See all events</a></div><div id="evrow"></div></section>
      <section class="box"><div class="head"><h2>Fresh ads${region() ? ` near ${esc(region())}` : ""}</h2><a href="#/browse">See all</a></div>
      <div id="fresh">${skel(8)}</div></section>
    </div>`;
  let counts = {};
  try { counts = await rpc("pm_counts"); } catch {}
  $$("[data-count]").forEach(el => { const n = counts[el.dataset.count]; el.textContent = n ? `${n.toLocaleString()} ad${n > 1 ? "s" : ""}` : ""; });
  rpc("pm_search", { p: { events: true, limit: 8, region: region() || undefined } }).then(l => {
    if (l.length) { $("#evbox").hidden = false; $("#evrow").innerHTML = `<div class="grid rowscroll">${remember(l).map(card).join("")}</div>`; } }).catch(() => {});
  let fresh = [];
  try { fresh = await rpc("pm_search", { p: { limit: 40, region: region() || undefined } }); }
  catch (e) { $("#fresh").innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
  $("#fresh").innerHTML = grid(fresh.slice(0, 18), `<p class="empty">No ads here yet. <a href="#/post">Post the first one.</a></p>`);
  // Four tiles: the busiest categories, each with four of its newest ads. On a phone the sign-up tile goes first.
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([c]) => c).filter(c => c !== EVENTS && fresh.some(a => a.category === c)).slice(0, me ? 4 : 3);
  const tile = c => { const l = fresh.filter(a => a.category === c).slice(0, 4);
    return `<div class="tile"><h2>${esc(c)}</h2><div class="four">${l.map(a => `<a href="#/ad/${a.id}">${cover(a)}<span class="t">${esc(a.title)}</span></a>`).join("")}</div>
      <a class="more" href="#/browse?${qs({ cat: c })}">See all in ${esc(c)}</a></div>`; };
  $("#tiles").innerHTML = (me ? "" : `<div class="tile sign"><h2>Sell faster on Papsy's</h2><p>Post your ad free with photos. Buyers call or WhatsApp you directly, no fees.</p>
      <a class="btn gold wide" href="#/post">Post an ad</a><a class="btn ghost wide" href="#/me">Sign in</a></div>`) + top.map(tile).join("");
}

/* ---------------- browse / search ---------------- */
const SORTS = { new: "Newest first", cheap: "Price: low to high", dear: "Price: high to low" };
async function viewBrowse(v, p) {
  if (p.has("region")) setRegion(p.get("region") === "all" ? "" : p.get("region"));
  const f = { q: p.get("q") || "", cat: p.get("cat") || "", region: region(), cond: p.get("cond") || "",
    min: p.get("min") || "", max: p.get("max") || "", sort: p.get("sort") || "new" };
  const link = ch => `#/browse?${qs({ ...f, ...ch, sort: (ch.sort ?? f.sort) === "new" ? "" : (ch.sort ?? f.sort) })}`;
  const go = ch => { location.hash = link(ch); };
  const chip = (label, on, act) => `<button class="chip${on ? " on" : ""}" data-act="${act}">${esc(label)}</button>`;
  const price = f.min || f.max ? `${f.min ? "GH₵" + f.min : "Any"} – ${f.max ? "GH₵" + f.max : "any"}` : "Price";
  const sideLinks = (key, items, anyLabel) => [[key === "region" ? "all" : "", anyLabel], ...items].map(([val, lab]) => `<a href="${link({ [key]: val })}" class="${f[key] === (val === "all" ? "" : val) ? "on" : ""}">${esc(lab)}</a>`).join("");
  const filtered = f.cat || f.region || f.cond || f.min || f.max;
  v.innerHTML = `<div class="wrap"><div class="results">
    <aside class="side" aria-label="Filters">
      <h3>Category</h3>${sideLinks("cat", CAT_NAMES.map(c => [c, c]), "All categories")}
      <h3>Region</h3>${sideLinks("region", REGIONS.map(r => [r, r]), "All Ghana")}
      <h3>Condition</h3>${sideLinks("cond", [["new", "Brand new"], ["used", "Used"]], "Any")}
      <h3>Price (GH₵)</h3><form class="pr" id="spf"><input name="min" inputmode="numeric" placeholder="Min" value="${esc(f.min)}" aria-label="Lowest price"><input name="max" inputmode="numeric" placeholder="Max" value="${esc(f.max)}" aria-label="Highest price"><button>Go</button></form>
      ${filtered ? `<h3></h3><a href="#/browse?${qs({ q: f.q, region: "all" })}">Clear all filters</a>` : ""}
    </aside>
    <section class="main">
      <div class="chips" id="chips">
        ${chip(f.cat || "Category", f.cat, "cat")}${chip(f.region || "All Ghana", f.region, "region")}${chip(price, f.min || f.max, "price")}
        ${chip(f.cond === "new" ? "Brand new" : f.cond === "used" ? "Used" : "Condition", f.cond, "cond")}
        ${filtered ? `<a class="clear" href="#/browse?${qs({ q: f.q, region: "all" })}">Clear</a>` : ""}</div>
      <div class="rbar"><h1 id="rcount">Searching…</h1>
        <label class="small">Sort by <select id="sort">${Object.entries(SORTS).map(([k, l]) => `<option value="${k}"${k === f.sort ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
      <div id="res">${skel(8)}</div><div class="more" id="more"></div>
    </section></div></div>`;
  $("#sort").onchange = e => go({ sort: e.target.value });
  $("#spf").addEventListener("submit", e => { e.preventDefault(); const d = new FormData(e.target);
    go({ min: String(d.get("min")).replace(/\D/g, ""), max: String(d.get("max")).replace(/\D/g, "") }); });
  const pick = (title, items, cur, key) => {
    openSheet(`<h2>${esc(title)}</h2><div class="picklist">${[["", key === "cat" ? "All categories" : key === "region" ? "All Ghana" : "Any"], ...items].map(([val, lab]) =>
      `<button data-v="${esc(val)}" class="${val === cur ? "on" : ""}">${esc(lab)}${val === cur ? icon("check") : ""}</button>`).join("")}</div>`);
    $$(".picklist button").forEach(b => b.onclick = () => { closeSheet(); if (key === "region") setRegion(b.dataset.v); go({ [key]: b.dataset.v }); });
  };
  $("#chips").addEventListener("click", e => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const a = b.dataset.act;
    if (a === "cat") pick("Category", CAT_NAMES.map(c => [c, c]), f.cat, "cat");
    if (a === "region") pick("Region", REGIONS.map(r => [r, r]), f.region, "region");
    if (a === "cond") pick("Condition", [["new", "Brand new"], ["used", "Used"]], f.cond, "cond");
    if (a === "price") {
      openSheet(`<h2>Price in GH₵</h2><form id="pf" class="form"><div class="row2" style="grid-template-columns:1fr 1fr"><label>From<input name="min" inputmode="numeric" value="${esc(f.min)}" placeholder="0"></label>
        <label>To<input name="max" inputmode="numeric" value="${esc(f.max)}" placeholder="Any"></label></div><button class="btn gold wide">Show ads</button></form>`);
      $("#pf").addEventListener("submit", e => { e.preventDefault(); const d = new FormData(e.target); closeSheet();
        go({ min: String(d.get("min")).replace(/\D/g, ""), max: String(d.get("max")).replace(/\D/g, "") }); });
    }
  });
  const args = { q: f.q || undefined, category: f.cat || undefined, region: f.region || undefined, condition: f.cond || undefined,
    min: f.min || undefined, max: f.max || undefined, sort: f.sort, limit: 40, offset: 0 };
  let all = [];
  const what = f.q ? `<b>“${esc(f.q)}”</b>` : f.cat ? `<b>${esc(f.cat)}</b>` : "all ads";
  const load = async () => {
    const rows = await rpc("pm_search", { p: args }); all = all.concat(rows);
    $("#rcount").innerHTML = all.length ? `${all.length}${rows.length === args.limit ? "+" : ""} result${all.length === 1 ? "" : "s"} for ${what}${f.region ? ` in ${esc(f.region)}` : ""}` : `No results for ${what}${f.region ? ` in ${esc(f.region)}` : ""}`;
    $("#res").innerHTML = grid(all, `<div class="empty"><p>No ads match that yet.</p><p>Try fewer filters, or <a href="#/post">post an ad</a> for what you have.</p></div>`);
    $("#more").innerHTML = rows.length === args.limit ? `<button class="btn ghost" id="moreb">Show more results</button>` : "";
    if ($("#moreb")) $("#moreb").onclick = () => { args.offset += args.limit; $("#moreb").disabled = true; load().catch(e => toast(e.message)); };
  };
  try { await load(); } catch (e) { $("#res").innerHTML = `<p class="empty">${esc(e.message)}</p>`; $("#rcount").textContent = ""; }
}

/* ---------------- one ad ---------------- */
async function viewAd(v, id) {
  v.innerHTML = `<div class="wrap"><p class="muted center pad">Loading ad…</p></div>`;
  let a;
  try { a = await rpc("pm_ad", { p_id: id }); } catch (e) { v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; return; }
  if (!a) { v.innerHTML = `<div class="wrap"><div class="empty"><p>This ad has been taken down or no longer exists.</p><p><a href="#/browse">See other ads</a></p></div></div>`; return; }
  remember([a]);
  document.title = `${a.title} · Papsy's Market Place`;
  const s = a.seller, ph = a.photos || [], sold = a.status === "sold";
  const ev = isEvent(a);
  const facts = ev ? [["Date", evDay(a.event_at)], ["Time", evTime(a.event_at)], ["Venue", a.venue], ["Area", place(a)], ["Entry", evPrice(a)]] : [["Category", a.category], a.condition && ["Condition", a.condition === "new" ? "Brand new" : "Used"], ["Location", place(a)], ["Posted", ago(a.created_at)], ["Ad ID", a.id.slice(0, 8).toUpperCase()]].filter(Boolean);
  v.innerHTML = `<div class="wrap"><div class="adpage">
    <nav class="crumbs"><a href="#/">Home</a><span>›</span><a href="#/browse?${qs({ cat: a.category })}">${esc(a.category)}</a><span>›</span><a href="#/browse?${qs({ cat: a.category, region: a.region })}">${esc(a.region)}</a></nav>
    <div class="adgrid">
      <div class="gallery">
        <div class="slides" id="slides">${ph.length ? ph.map((u, i) => `<img src="${esc(u)}" alt="Photo ${i + 1} of ${esc(a.title)}"${i ? ' loading="lazy"' : ""}>`).join("") : `<span class="noph">${icon(catIcon(a.category))}</span>`}</div>
        ${ph.length > 1 ? `<span class="count" id="count">1 / ${ph.length}</span><div class="thumbs">${ph.map((u, i) => `<button data-i="${i}" class="${i ? "" : "on"}" aria-label="Photo ${i + 1}"><img src="${esc(u)}" alt=""></button>`).join("")}</div>` : ""}
        ${sold ? `<span class="sold big">Sold</span>` : ""}
      </div>
      <div class="adinfo">
        <h1>${esc(a.title)}</h1>
        <p class="byline">Sold by <a href="#/shop/${esc(s.slug || s.id)}">${esc(s.name)}</a>${s.verified ? `<span class="vf">${icon("check")}Verified seller</span>` : `<span class="nvf">ID not checked</span>`}</p>
        <p class="small dim">${a.views.toLocaleString()} people viewed this ad</p>
        <hr>
        ${priceHtml(a, true)}${a.negotiable ? ` <span class="neg">Negotiable</span>` : ""}
        <hr>
        ${ev ? `<div class="evbox">${icon("cal")}<div><b>${esc(evDay(a.event_at))} at ${esc(evTime(a.event_at))}</b><span>${esc(a.venue)}, ${esc(place(a))}</span></div><button class="btn ghost small" id="ics">Add to calendar</button></div>` : ""}
        <dl class="facts">${facts.map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join("")}</dl>
        ${a.description ? `<hr><h2>About this item</h2><p class="desc">${esc(a.description)}</p>` : ""}
      </div>
      <aside class="buybox">
        ${priceHtml(a, true)}
        <p class="row">${icon("pin")}${esc(place(a))}</p>
        <p class="instock">${sold ? `<span class="dim">Sold</span>` : a.stock != null ? `${a.stock} in stock` : "Available"}</p>
        <a href="#/shop/${esc(s.slug || s.id)}" class="who">${logoOf(s)}
          <span><b>${esc(s.name)}</b><small>On Papsy's since ${since(s.since)} · ${s.ads} ad${s.ads === 1 ? "" : "s"}</small><span class="vs">Visit shop</span></span></a>
        <div id="contact">${sold ? `<p class="dim small">The seller marked this as sold.</p>` :
          `<button class="btn gold" id="show">${icon("call")}${isEvent(a) ? "Contact the host" : "Show contact"}</button>${s.whatsapp ? `<button class="btn wa" data-show="wa">${WA}Chat on WhatsApp</button>` : ""}`}</div>
        <div class="acts">
          <button class="iconbtn${isSaved(a.id) ? " on" : ""}" data-save="${a.id}" aria-pressed="${isSaved(a.id)}">${icon("heart")}Save</button>
          <button class="iconbtn" id="share">${icon("share")}Share</button>
          <button class="iconbtn" id="report">${icon("flag")}Report</button>
        </div>
        <section class="safety"><b>Stay safe</b><p>Meet in a busy public place. Check the item before you pay. Never send money or MoMo before you see it.</p></section>
      </aside>
    </div>
    <section class="similar"><div class="head"><h2>Similar ads</h2><a href="#/browse?${qs({ cat: a.category })}">See more in ${esc(a.category)}</a></div><div id="similar">${skel(4)}</div></section>
    ${sold ? "" : `<div class="stick" id="stick"><button class="btn gold" data-show>${icon("call")}Call seller</button>${s.whatsapp ? `<button class="btn wa" data-show="wa">${WA}WhatsApp</button>` : ""}</div>`}
  </div></div>`;
  const slides = $("#slides");
  if (ph.length > 1) {
    slides.addEventListener("scroll", () => { const i = Math.round(slides.scrollLeft / slides.clientWidth);
      $("#count").textContent = `${i + 1} / ${ph.length}`; $$(".thumbs button").forEach((b, j) => b.classList.toggle("on", i === j)); }, { passive: true });
    $$(".thumbs button").forEach(b => { const go = () => slides.scrollTo({ left: slides.clientWidth * b.dataset.i, behavior: "smooth" }); b.onclick = go; b.onmouseenter = go; });
  }
  const url = location.href.split("?")[0];
  let phone = null;
  const msg = () => `Hello ${s.name}, I saw your ad "${a.title}" (${money(a.price)}) on Papsy's Market Place. Is it still available? ${url}`;
  const reveal = async () => {
    if (phone) return phone;
    try { phone = await rpc("pm_contact", { p_id: a.id }); } catch (e) { toast(e.message); return; }
    if (!phone) { toast("This ad is no longer available"); return; }
    const wa = `https://wa.me/${intl(phone)}?text=${encodeURIComponent(msg())}`;
    $("#contact").innerHTML = `<p class="num">${esc(nicePhone(phone))}</p>
      <a class="btn gold" href="tel:+${intl(phone)}">${icon("call")}Call now</a>
      ${s.whatsapp ? `<a class="btn wa" href="${wa}" target="_blank" rel="noopener">${WA}Chat on WhatsApp</a>` : ""}
      <p class="dim small">Tell the seller you found them on Papsy's Market Place.</p>`;
    if ($("#stick")) $("#stick").innerHTML = `<a class="btn gold" href="tel:+${intl(phone)}">${icon("call")}${esc(nicePhone(phone))}</a>${s.whatsapp ? `<a class="btn wa" href="${wa}" target="_blank" rel="noopener">${WA}WhatsApp</a>` : ""}`;
    return phone;
  };
  if ($("#show")) $("#show").onclick = reveal;
  $$("[data-show]").forEach(b => b.onclick = async () => {
    const p = await reveal(); if (!p) return;
    if (b.dataset.show === "wa") location.href = `https://wa.me/${intl(p)}?text=${encodeURIComponent(msg())}`;
    else location.href = `tel:+${intl(p)}`;
  });
  if ($("#ics")) $("#ics").onclick = () => {
    const f = t => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const end = new Date(new Date(a.event_at).getTime() + 3 * 3600e3);
    const txt = x => String(x || "").replace(/[\\,;]/g, m => "\\" + m).replace(/\n/g, "\\n");
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Papsy's Market Place//EN", "BEGIN:VEVENT", `UID:${a.id}@papsys`, `DTSTAMP:${f(Date.now())}`,
      `DTSTART:${f(a.event_at)}`, `DTEND:${f(end)}`, `SUMMARY:${txt(a.title)}`, `LOCATION:${txt(`${a.venue}, ${place(a)}`)}`, `DESCRIPTION:${txt(url)}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" })); link.download = "event.ics"; link.click();
  };
  $("#share").onclick = async () => {
    const text = `${a.title} · ${money(a.price)} on Papsy's Market Place`;
    if (navigator.share) { try { await navigator.share({ title: a.title, text, url }); } catch {} return; }
    try { await navigator.clipboard.writeText(url); toast("Link copied. Paste it in WhatsApp or anywhere."); } catch { prompt("Copy this link", url); }
  };
  $("#report").onclick = () => {
    openSheet(`<h2>Report this ad</h2><p class="dim">Tell us what's wrong. We check every report.</p><form id="rf" class="form">
      <div class="picklist radio">${["Scam or fraud", "Item already sold", "Wrong price or category", "Fake or stolen item", "Offensive content"].map((r, i) =>
        `<label><input type="radio" name="r" value="${r}"${i ? "" : " checked"}> ${r}</label>`).join("")}</div>
      <label>More details (optional)<textarea name="more" maxlength="200" rows="2"></textarea></label>
      <button class="btn pepper wide">Send report</button></form>`);
    $("#rf").addEventListener("submit", async e => { e.preventDefault(); const d = new FormData(e.target);
      try { await rpc("pm_report", { p_id: a.id, p_reason: [d.get("r"), d.get("more")].filter(Boolean).join(": ") }); closeSheet(); toast("Report sent. Thank you."); }
      catch (err) { toast(err.message); } });
  };
  rpc("pm_search", { p: { category: a.category, limit: 13 } }).then(l => {
    $("#similar").innerHTML = grid(l.filter(x => x.id !== a.id).slice(0, 12), `<p class="empty">No other ads in ${esc(a.category)} yet.</p>`); }).catch(() => ($("#similar").innerHTML = ""));
}

/* ---------------- events ---------------- */
async function viewEvents(v, p) {
  const reg = p.has("region") ? p.get("region") : region();
  v.innerHTML = `<div class="wrap">
    <section class="shopshero ev"><h1>Events in Ghana</h1><p>Parties, concerts, festivals, church programmes and workshops. Find what's on and contact the host for tickets.</p>
      <form id="ef" class="shopsearch"><select name="region" aria-label="Region">${opts(REGIONS, reg, "All Ghana")}</select>
        <a class="btn coral" href="#/post?${qs({ cat: EVENTS })}">Post your event</a></form></section>
    <div id="evlist">${skel(4)}</div></div>`;
  $("#ef").region.onchange = e => { location.hash = `#/events?${qs({ region: e.target.value || "all" })}`; };
  let l;
  try { l = await rpc("pm_search", { p: { events: true, limit: 60, region: reg && reg !== "all" ? reg : undefined } }); }
  catch (e) { $("#evlist").innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const day = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const today = day(Date.now()), week = today + 7 * 864e5;
  const groups = [["Today", l.filter(a => day(a.event_at) <= today)], ["This week", l.filter(a => day(a.event_at) > today && day(a.event_at) < week)],
    ["Coming up", l.filter(a => day(a.event_at) >= week)]].filter(g => g[1].length);
  $("#evlist").innerHTML = groups.length ? groups.map(([h, g]) => `<section class="box"><div class="head"><h2>${h}</h2></div>${grid(g, "")}</section>`).join("")
    : `<div class="empty"><p>No upcoming events${reg && reg !== "all" ? ` in ${esc(reg)}` : ""} yet.</p><p><a href="#/post?${qs({ cat: EVENTS })}">Post your event</a>. It's free.</p></div>`;
}

/* ---------------- shops ---------------- */
const logoOf = (s, cls = "av") => `<span class="${cls}">${s.logo_url ? `<img src="${esc(s.logo_url)}" alt="">` : esc((s.name || "?").trim()[0].toUpperCase())}</span>`;
async function viewShops(v, p) {
  const q = p.get("q") || "", reg = p.get("region") || "", type = p.get("type") || "";
  v.innerHTML = `<div class="wrap">
    <section class="shopshero"><h1>Shops and vendors on Papsy's</h1><p>Shops, food vendors, services, event hosts and farms. Go straight to one and see everything they offer.</p>
      <form id="sf" class="shopsearch" role="search"><input name="q" type="search" value="${esc(q)}" placeholder="Search shops by name or town" aria-label="Search shops">
        <select name="region" aria-label="Region">${opts(REGIONS, reg, "All Ghana")}</select><button class="btn gold">Find shops</button></form></section>
    <div class="chips show typechips"><a href="#/shops?${qs({ q, region: reg })}" class="chip${type ? "" : " on"}">All</a>${STORE_TYPES.map(([k, l]) => `<a href="#/shops?${qs({ q, region: reg, type: k })}" class="chip${type === k ? " on" : ""}">${l}</a>`).join("")}</div>
    <div id="shoplist" class="shopgrid">${Array.from({ length: 6 }, () => `<div class="shopcard sk"><div class="ph"></div></div>`).join("")}</div></div>`;
  $("#sf").addEventListener("submit", e => { e.preventDefault(); const d = new FormData(e.target);
    location.hash = `#/shops?${qs({ q: d.get("q").trim(), region: d.get("region"), type })}`; });
  let list;
  try { list = await rpc("pm_shops", { p: { q: q || undefined, region: reg || undefined, type: type || undefined } }); }
  catch (e) { $("#shoplist").outerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  $("#shoplist").innerHTML = list.length ? list.map(s => `<a class="shopcard" href="#/shop/${esc(s.slug)}">
      <div class="sc-top">${logoOf(s)}<div><b>${esc(s.name)}</b>${s.verified ? `<span class="vf">${icon("check")}Verified</span>` : ""}
        <small>${esc(storeType(s.store_type))} · ${esc([s.city, s.region].filter(Boolean).join(", "))}</small></div></div>
      ${s.bio ? `<p class="sc-bio">${esc(s.bio)}</p>` : ""}
      <div class="sc-ph">${[0, 1, 2].map(i => s.photos[i] ? `<img src="${esc(s.photos[i])}" alt="" loading="lazy">` : `<span></span>`).join("")}</div>
      <div class="sc-foot"><span>${s.ads} item${s.ads === 1 ? "" : "s"} · ${esc((s.cats || []).slice(0, 2).join(", "))}</span><span class="go">Visit shop</span></div></a>`).join("")
    : `<div class="empty" style="grid-column:1/-1"><p>No shops found${q ? ` for “${esc(q)}”` : ""}.</p><p><a href="#/post">Open your own shop</a>. It's free.</p></div>`;
}

async function viewShop(v, slug, p) {
  v.innerHTML = `<div class="wrap">${skel(4)}</div>`;
  let s;
  try { s = await rpc("pm_shop", { p_slug: slug }); } catch (e) { v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; return; }
  if (!s) { v.innerHTML = `<div class="wrap"><div class="empty"><p>This shop isn't open right now.</p><p><a href="#/shops">See other shops</a></p></div></div>`; return; }
  document.title = `${s.name} · Papsy's Market Place`;
  const cat = p.get("cat") || "", q = p.get("q") || "";
  v.innerHTML = `<div class="wrap">
    <section class="shophead">
      <div class="sh-band"></div>
      <div class="sh-body">${logoOf(s, "av huge")}
        <div class="sh-info"><h1>${esc(s.name)}${s.verified ? ` <span class="vf">${icon("check")}Verified</span>` : ` <span class="nvf">ID not checked</span>`}</h1>
          <p class="dim">${esc(storeType(s.store_type))} · ${icon("pin")}${esc([s.city, s.region].filter(Boolean).join(", "))} · On Papsy's since ${since(s.since)} · ${s.ads} item${s.ads === 1 ? "" : "s"}${s.sold ? ` · ${s.sold} sold` : ""}</p>
          ${s.bio ? `<p class="sh-bio">${esc(s.bio)}</p>` : ""}</div>
        <div class="sh-acts" id="shc"><button class="btn gold" id="shshow">${icon("call")}Contact shop</button><button class="btn ghost" id="shshare">${icon("share")}Share shop</button></div>
      </div>
    </section>
    <form class="psearch" id="shs" role="search"><input name="q" type="search" value="${esc(q)}" placeholder="Search in ${esc(s.name)}" aria-label="Search this shop"><button class="btn gold">Search</button></form>
    <div class="chips show" id="shcats"></div>
    <div id="shads">${skel(8)}</div></div>`;
  const url = `${location.origin}${location.pathname}#/shop/${s.slug}`;
  $("#shs").addEventListener("submit", e => { e.preventDefault(); location.hash = `#/shop/${s.slug}?${qs({ q: new FormData(e.target).get("q").trim(), cat })}`; });
  $("#shshare").onclick = async () => { if (navigator.share) { try { await navigator.share({ title: s.name, text: `${s.name} on Papsy's Market Place`, url }); } catch {} return; }
    try { await navigator.clipboard.writeText(url); toast("Shop link copied"); } catch { prompt("Copy this link", url); } };
  $("#shshow").onclick = async () => {
    let ph; try { ph = await rpc("pm_contact_shop", { p_id: s.id }); } catch (e) { return toast(e.message); }
    if (!ph) return toast("This shop can't be contacted right now");
    const msg = `Hello ${s.name}, I found your shop on Papsy's Market Place. ${url}`;
    $("#shc").innerHTML = `<a class="btn gold" href="tel:+${intl(ph)}">${icon("call")}${esc(nicePhone(ph))}</a>${s.whatsapp ? `<a class="btn wa" href="https://wa.me/${intl(ph)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">${WA}WhatsApp</a>` : ""}`;
  };
  let all = [];
  try { all = await rpc("pm_search", { p: { seller: s.id, limit: 60, q: q || undefined } }); } catch (e) { $("#shads").innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  const cats = [...new Set(all.map(a => a.category))];
  $("#shcats").innerHTML = cats.length > 1 ? [["", "Everything"], ...cats.map(c => [c, c])].map(([c, l]) =>
    `<a class="chip${c === cat ? " on" : ""}" href="#/shop/${esc(s.slug)}?${qs({ q, cat: c })}">${esc(l)}</a>`).join("") : "";
  $("#shads").innerHTML = grid(all.filter(a => !cat || a.category === cat), `<p class="empty">${q ? `Nothing matches “${esc(q)}” in this shop.` : "This shop has nothing up right now."}</p>`);
}

/* ---------------- saved ---------------- */
function viewSaved(v) {
  const l = savedList();
  v.innerHTML = `<div class="wrap"><h1 class="ptitle">Saved ads<small> on this phone</small></h1>
    ${grid(l, `<div class="empty"><p>Tap the heart on any ad to keep it here.</p><p><a href="#/browse">Browse ads</a></p></div>`)}</div>`;
}

/* ---------------- sign in / sign up ---------------- */
// Google sign-in shows only once Google is switched on in Supabase (Authentication > Providers).
let googleOn = null;
async function googleEnabled() {
  if (DEMO) return false;
  if (googleOn !== null) return googleOn;
  try { const r = await fetch(`${API}/auth/v1/settings`, { headers: { apikey: KEY } }); googleOn = !!(await r.json()).external?.google; }
  catch { googleOn = false; }
  return googleOn;
}
function startGoogle(role) {
  sessionStorage.setItem("pm.googleRole", role || "buyer");
  sessionStorage.setItem("pm.googleNext", location.hash.includes("/post") ? "#/post" : "#/me");
  const back = location.origin + location.pathname;
  location.href = `${API}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(back)}`;
}
// Back from Google: the address ends with #access_token=…; trade it for a market session.
async function finishGoogle() {
  const h = new URLSearchParams(location.hash.slice(1));
  const at = h.get("access_token"), err = h.get("error_description");
  if (!at && !err) return false;
  history.replaceState(null, "", location.pathname + location.search + (sessionStorage.getItem("pm.googleNext") || "#/me"));
  if (err) { toast(err); return true; }
  try {
    const r = await fetch(`${API}/rest/v1/rpc/pm_google`, { method: "POST",
      headers: { apikey: KEY, Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_role: sessionStorage.getItem("pm.googleRole") || "buyer" }) });
    const t = await r.json();
    if (!r.ok || typeof t !== "string") throw new Error((t && t.message) || "Google sign-in didn't finish. Try again.");
    localStorage.setItem(TOKEN_KEY, t); await loadMe(true); paintNav(); toast("Signed in with Google");
  } catch (e) { toast(e.message); }
  return true;
}
const G_LOGO = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

// Accounts are made with Google. Phone number + PIN stays only for shop staff, whose shop owner sets it up in the seller app.
function authForm(mode, role) {
  const up = mode === "up"; role = role || "buyer";
  const seller = role === "seller";
  if (mode === "staff") return `<form id="af" class="form auth">
    <h2>Staff sign-in</h2><p class="dim">Use the phone number and PIN your shop owner gave you.</p>
    <label>Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 123 4567" required></label>
    <label>6-digit PIN<input name="pin" type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="current-password" required></label>
    <button class="btn gold wide" data-submit>Sign in</button>
    <p class="center"><a href="#" data-mode="in">Back to Google sign-in</a></p></form>`;
  return `<div class="form auth">
    <h2>${up ? "Create your free account" : "Sign in"}</h2>
    <p class="dim">${up ? "Sign up with your Google account. It's free, and there's no PIN to remember." : "Sign in with the Google account you used to sign up."}</p>
    <button type="button" class="btn ghost wide big gbtn">${G_LOGO}${up ? "Sign up with Google" : "Continue with Google"}</button>
    <p class="dim small gwait" hidden>Google sign-in is being switched on. Please check back soon.</p>
    ${up && seller ? `<p class="dim small">Want to sell? After you sign up, you'll fill in a short form to open your store.</p>` : ""}
    <p class="center">${up ? `Already have an account? <a href="#" data-mode="in">Sign in</a>` : `New here? <a href="#" data-mode="up">Create a free account</a>`}</p>
    ${up ? "" : `<p class="center small">Shop staff? <a href="#" data-mode="staff">Sign in with phone and PIN</a></p>`}</div>`;
}
function bindAuth(root, mode, done, role) {
  const paint = () => {
    root.innerHTML = authForm(mode, role);
    if (!DEMO) googleEnabled().then(on => { const b = $(".gbtn", root), w = $(".gwait", root); if (b && !on) { b.disabled = true; w.hidden = false; } });
  };
  paint();
  root.addEventListener("click", async e => {
    if (e.target.closest(".gbtn")) {
      const r = "buyer";
      if (!DEMO) return startGoogle(r);
      const t = await rpc("pm_google", { p_role: r }); localStorage.setItem(TOKEN_KEY, t); await loadMe(true); paintNav();
      toast("Signed in (preview)"); return done();
    }
    const m = e.target.closest("[data-mode]"); if (!m) return; e.preventDefault(); mode = m.dataset.mode; paint();
  });
  root.addEventListener("submit", async e => {
    if (e.target.id !== "af") return; e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target)), btn = $("[data-submit]", e.target);
    btn.disabled = true;
    try {
      const t = await rpc("pm_login", { p_phone: d.phone, p_pin: d.pin });
      if (!t) throw new Error("That phone number and PIN don't match. Check them and try again.");
      localStorage.setItem(TOKEN_KEY, t); await loadMe(true); paintNav(); toast("Signed in"); done();
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
}
const authBox = (v, mode, role) => { v.innerHTML = `<div class="wrap narrow"><div class="card-plain" id="authbox"></div></div>`; bindAuth($("#authbox"), mode, () => route(), role); };

// Every account starts as a buyer. To sell, the person fills in this form to open a store.
function openShopForm(v) {
  v.innerHTML = `<div class="wrap narrow"><form id="osf" class="form card-plain">
    <h2>Open your store</h2><p class="dim">Fill this in once to start selling. Your store gets its own page with all your goods, and you get the seller app to track stock and sales.</p>
    <label>What kind of vendor are you?<select name="store_type" required>${typeOpts(me.store_type || "shop")}</select></label>
    <label>Store name<input name="name" maxlength="50" required placeholder="e.g. Ama's Fabrics or Auntie Akos Waakye" value="${esc(me.role === "seller" ? me.name : "")}"></label>
    <label>What do you sell?<textarea name="bio" maxlength="600" rows="3" placeholder="e.g. Waakye and kelewele, open 6am to 2pm, delivery around Madina."></textarea></label>
    ${me.phone ? "" : `<label>Contact number for buyers<input name="phone" type="tel" inputmode="tel" placeholder="024 123 4567" required>
      <small class="dim">Buyers call and WhatsApp you on this. It shows on your store page. You don't use it to sign in.</small></label>`}
    <label class="check"><input type="checkbox" name="whatsapp" checked> Buyers can WhatsApp me on this number</label>
    ${me.ghana_card ? "" : `<label>Ghana Card number<input name="ghana_card" required autocomplete="off" autocapitalize="characters" placeholder="GHA-123456789-0" pattern="[Gg][Hh][Aa][\\s-]*\\d{9}[\\s-]*\\d">
      <small class="dim">To stop fraud, every store's ID is checked before it gets the Verified badge. Only your number is kept, privately. We never keep a photo of your card.</small></label>`}
    <div class="row2"><label>Region<select name="region" required>${opts(REGIONS, me.region || "Greater Accra")}</select></label>
      <label>Town or area<input name="city" maxlength="60" placeholder="e.g. Madina" value="${esc(me.city)}"></label></div>
    <label class="check"><input type="checkbox" required> I agree to sell honestly and follow the <a href="#/safety" target="_blank">safety rules</a></label>
    <button class="btn gold wide">Open my store</button></form></div>`;
  $("#osf").addEventListener("submit", async e => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); const btn = $("button", e.target); btn.disabled = true;
    try {
      await rpc("pm_become_seller", { p_token: token(), p: d });
      await rpc("pm_save_profile", { p_token: token(), p: { name: d.name, bio: d.bio || "", region: d.region, city: d.city || "", whatsapp: !!d.whatsapp } });
      await loadMe(true); toast("Your store is open. Post your first item."); route();
    } catch (err) { toast(err.message); btn.disabled = false; } });
}

/* ---------------- post / edit an ad ---------------- */
async function viewPost(v, id, fromApp, preCat) {
  await loadMe().catch(() => {});
  if (!me) return authBox(v, "up", "seller");
  if (me.role !== "seller" || !me.phone) return openShopForm(v);
  const old = id ? (me.ads || []).find(a => a.id === id) : null;
  if (id && !old) { v.innerHTML = `<div class="wrap"><p class="empty">That ad isn't one of yours.</p></div>`; return; }
  const ad = old ? { ...old } : { category: CAT_NAMES.includes(preCat) ? preCat : "", title: "", description: "", price: null, negotiable: false, condition: "", region: me.region || "", city: me.city || "", photos: [] };
  const photos = (ad.photos || []).map(u => ({ url: u }));
  v.innerHTML = `<div class="wrap narrow"><h1 class="ptitle">${old ? "Edit your ad" : "Post an ad"}</h1>
    <form id="pf" class="form card-plain" novalidate>
      <label>Category<select name="category" required>${opts(CAT_NAMES, ad.category, "Choose a category")}</select></label>
      <label>Title<input name="title" maxlength="80" required value="${esc(ad.title)}" placeholder="e.g. iPhone 12 Pro 128GB, black"></label>
      <div class="field"><span class="lab">Photos <small>Up to 8. The first one is the cover. Ads with clear photos get more calls.</small></span>
        <div class="phs" id="phs"></div></div>
      <div class="row2"><label>Price (GH₵)<input name="price" inputmode="decimal" value="${ad.price ?? ""}" placeholder="Leave empty to ask for offers"></label>
        <label class="tick"><input type="checkbox" name="negotiable"${ad.negotiable ? " checked" : ""}> Price is negotiable</label></div>
      <div id="evf" class="evfields"><div class="row2"><label>Event date<input name="evdate" type="date" value="${ad.event_at ? new Date(ad.event_at).toLocaleDateString("en-CA") : ""}"></label>
        <label>Starts at<input name="evtime" type="time" value="${ad.event_at ? new Date(ad.event_at).toTimeString().slice(0, 5) : ""}"></label></div>
        <label>Venue<input name="venue" maxlength="120" value="${esc(ad.venue || "")}" placeholder="e.g. Independence Square"></label></div>
      <label><span id="stocklab">How many do you have? <small>Leave empty if you don't count stock. It goes down by itself when you record a sale in the seller app.</small></span> <small>Leave empty if you don't count stock. It goes down by itself when you record a sale in the seller app.</small><input name="stock" inputmode="numeric" value="${ad.stock ?? ""}" placeholder="e.g. 10"></label>
      <fieldset class="seg" id="condf"><legend>Condition</legend>
        ${[["new", "Brand new"], ["used", "Used"], ["", "Doesn't apply"]].map(([val, l]) => `<label><input type="radio" name="condition" value="${val}"${ad.condition === val ? " checked" : ""}><span>${l}</span></label>`).join("")}</fieldset>
      <div class="row2"><label>Region<select name="region" required>${opts(REGIONS, ad.region, "Choose")}</select></label>
        <label>Town or area<input name="city" maxlength="60" value="${esc(ad.city)}" placeholder="e.g. Kumasi, Adum"></label></div>
      <label>Description<textarea name="description" rows="6" maxlength="3000" placeholder="Size, colour, model, what's included, any faults…">${esc(ad.description)}</textarea></label>
      <p class="dim small">Buyers will contact you on ${esc(nicePhone(me.phone))}${me.whatsapp ? " by call or WhatsApp" : " by call"}. <a href="#/me">Change</a></p>
      <button class="btn gold wide big" id="pub">${old ? "Save changes" : "Post ad"}</button>
    </form></div>`;
  const form = $("#pf");
  const drawPhotos = () => {
    $("#phs").innerHTML = photos.map((p, i) => `<div class="pth">${p.url ? `<img src="${esc(p.url)}" alt="">` : `<img src="${p.preview}" alt="">`}
        ${i === 0 ? `<span class="cov">Cover</span>` : `<button type="button" class="mk" data-first="${i}">Make cover</button>`}
        <button type="button" class="rm" data-rm="${i}" aria-label="Remove photo">×</button></div>`).join("")
      + (photos.length < 8 ? `<label class="add">${icon("camera")}<span>Add photos</span><input type="file" accept="image/*" multiple hidden id="pick"></label>` : "");
    const pick = $("#pick");
    if (pick) pick.onchange = async () => {
      for (const f of [...pick.files].slice(0, 8 - photos.length)) {
        try { const blob = await shrink(f); photos.push({ blob, preview: URL.createObjectURL(blob) }); } catch (e) { toast(e.message); }
      }
      drawPhotos();
    };
  };
  $("#phs").addEventListener("click", e => {
    const r = e.target.closest("[data-rm]"), m = e.target.closest("[data-first]");
    if (r) { photos.splice(+r.dataset.rm, 1); drawPhotos(); }
    if (m) { photos.unshift(photos.splice(+m.dataset.first, 1)[0]); drawPhotos(); }
  });
  const condToggle = () => {
    const ev = form.category.value === EVENTS;
    $("#condf").hidden = NO_CONDITION.includes(form.category.value); $("#evf").hidden = !ev;
    $("#stocklab").innerHTML = ev ? "Tickets available <small>Leave empty if there's no limit</small>"
      : "How many do you have? <small>Leave empty if you don't count stock. It goes down by itself when you record a sale in the seller app.</small>";
    form.price.placeholder = ev ? "0 for free entry" : "Leave empty to ask for offers";
    form.title.placeholder = ev ? "e.g. Accra Food Festival 2027" : "e.g. iPhone 12 Pro 128GB, black";
  };
  form.category.addEventListener("change", condToggle); condToggle(); drawPhotos();
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const d = new FormData(form);
    const price = String(d.get("price")).replace(/[^\d.]/g, "");
    if (!d.get("category")) return toast("Choose a category");
    if (String(d.get("title")).trim().length < 3) return toast("Give your ad a title");
    if (!d.get("region")) return toast("Choose the region");
    const isEv = d.get("category") === EVENTS;
    if (isEv && (!d.get("evdate") || !d.get("evtime"))) return toast("Choose the date and time of the event");
    if (isEv && String(d.get("venue")).trim().length < 2) return toast("Enter the venue");
    const evAt = isEv ? new Date(`${d.get("evdate")}T${d.get("evtime")}`).toISOString() : "";
    if (!photos.length && !confirm("Post without photos? Ads with photos get many more calls.")) return;
    const btn = $("#pub"); btn.disabled = true;
    try {
      for (let i = 0; i < photos.length; i++) if (!photos[i].url) { btn.textContent = `Uploading photo ${i + 1} of ${photos.length}…`; photos[i].url = await uploadPhoto(photos[i].blob); }
      btn.textContent = "Posting…";
      const newId = await rpc("pm_save_ad", { p_token: token(), p: { id: old ? old.id : undefined, category: d.get("category"),
        title: d.get("title"), description: d.get("description"), price, negotiable: !!d.get("negotiable"),
        condition: NO_CONDITION.includes(d.get("category")) ? "" : d.get("condition") || "", region: d.get("region"), city: d.get("city"),
        photos: photos.map(p => p.url), stock: String(d.get("stock") || "").replace(/\D/g, ""), event_at: evAt, venue: isEv ? d.get("venue") : "" } });
      await loadMe(true);
      toast(old ? "Changes saved" : "Your ad is live");
      if (fromApp) location.href = "seller/#/goods"; else location.hash = `#/ad/${newId}`;
    } catch (err) { toast(err.message); btn.disabled = false; btn.textContent = old ? "Save changes" : "Post ad"; }
  });
}

/* ---------------- my ads / account ---------------- */
async function viewMe(v) {
  try { await loadMe(true); } catch (e) { v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; return; }
  if (!me) return authBox(v, "in");
  if (me.role === "seller" && !me.phone) return openShopForm(v);
  const seller = me.role === "seller", staff = me.staff;
  const ads = me.ads || [];
  const live = ads.filter(a => a.status === "active");
  const stat = (n, l) => `<div><b>${Number(n).toLocaleString()}</b><span>${l}</span></div>`;
  const label = { active: "Live", sold: "Sold", closed: "Closed" };
  const signout = `<p class="center pad"><button class="linkbtn" id="out">Sign out</button></p>`;
  const who = [me.phone ? nicePhone(me.phone) : me.email, [me.city, me.region].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
  if (!seller) {
    v.innerHTML = `<div class="wrap">
      <section class="sellerhead"><span class="av big">${esc(me.name.trim()[0].toUpperCase())}</span><div>
        <h1>${esc(me.name)}</h1><p class="dim">${esc(who)} · Buyer account</p></div></section>
      <div class="opencta"><div><b>Want to sell?</b><p>Open a free store. You get your own store page, and a seller app to track stock and sales.</p></div><a class="btn coral" href="#/post">Open a store</a></div>
      <div class="head"><h2>Saved ads</h2><a href="#/saved">See all</a></div>${grid(savedList().slice(0, 8), `<p class="empty">Tap the heart on any ad to save it.</p>`)}
      ${signout}</div>`;
  } else {
    v.innerHTML = `<div class="wrap">
      <section class="sellerhead"><span class="av big">${me.logo_url ? `<img src="${esc(me.logo_url)}" alt="">` : esc(me.name.trim()[0].toUpperCase())}</span><div>
        <h1>${esc(me.name)}</h1><p class="dim">${staff ? `Signed in as ${esc(staff.name)} (staff)` : esc(who)}</p></div>
        <div class="hb">${me.slug ? `<a class="btn ghost small" href="#/shop/${esc(me.slug)}">View my store</a>` : ""}${staff ? "" : `<button class="btn ghost small" id="editp">Edit store</button>`}</div></section>
      ${!staff && seller && !me.verified ? `<div class="idnote">${icon("shield")}<div><b>ID check pending</b><p>Your store is open, but shows "ID not checked" until your Ghana Card${me.ghana_card ? ` (${esc(me.ghana_card)})` : ""} is checked. We'll do this soon.</p></div></div>` : ""}
      <a class="appband" href="seller/"><span>${icon("chart")}<span><b>Seller app</b><small>Today's sales, record a sale, stock${staff ? "" : ", staff"}</small></span></span><span class="btn gold small">Open</span></a>
      <div class="stats">${stat(live.length, "live ads")}${stat(ads.reduce((s, a) => s + (a.views || 0), 0), "views")}${stat(ads.reduce((s, a) => s + (a.contacts || 0), 0), "buyers who asked for your number")}</div>
      <div class="head"><h2>My ads</h2><a href="#/post" class="btn gold small">Post an ad</a></div>
      ${ads.length ? `<div class="mylist">${ads.map(a => `<div class="myrow">
          <a href="#/ad/${a.id}" class="thumb">${cover(a)}</a>
          <div class="mi"><a href="#/ad/${a.id}" class="t">${esc(a.title)}</a><span class="p">${esc(money(a.price))}${a.stock != null ? ` <span class="dim small">· ${a.stock} in stock</span>` : ""}</span>
            <span class="dim small"><span class="st ${a.status}">${label[a.status] || a.status}</span> ${icon("eye")} ${a.views || 0} · ${icon("call")} ${a.contacts || 0} · ${ago(a.created_at)}</span></div>
          <div class="ma">
            <a class="btn ghost small" href="#/post/${a.id}">Edit</a>
            ${a.status === "active" ? `<button class="btn ghost small" data-st="sold" data-id="${a.id}">Mark sold</button>` : `<button class="btn ghost small" data-st="active" data-id="${a.id}">Put back up</button>`}
            ${staff ? "" : `<button class="btn ghost small danger" data-st="delete" data-id="${a.id}">Delete</button>`}</div></div>`).join("")}</div>`
        : `<div class="empty"><p>You have no ads yet.</p><p><a href="#/post">Post your first ad</a>. It's free.</p></div>`}
      ${signout}</div>`;
  }
  $$("[data-st]").forEach(b => b.onclick = async () => {
    if (b.dataset.st === "delete" && !confirm("Delete this ad for good?")) return;
    try { await rpc("pm_set_ad", { p_token: token(), p_id: b.dataset.id, p_status: b.dataset.st });
      toast({ sold: "Marked as sold", active: "Your ad is live again", delete: "Ad deleted" }[b.dataset.st]); viewMe(v); }
    catch (e) { toast(e.message); }
  });
  $("#out").onclick = async () => { try { await rpc("pm_logout", { p_token: token() }); } catch {} localStorage.removeItem(TOKEN_KEY); me = null; paintNav(); route(); };
  if ($("#editp")) $("#editp").onclick = () => {
    let logo = me.logo_url;
    openSheet(`<form id="prf" class="form"><h2>Your shop</h2>
      <div class="logorow"><span class="av big" id="lg">${logo ? `<img src="${esc(logo)}" alt="">` : esc(me.name.trim()[0].toUpperCase())}</span>
        <label class="btn ghost small">Change logo<input type="file" accept="image/*" hidden id="lgf"></label></div>
      <label>Store name<input name="name" maxlength="50" value="${esc(me.name)}" required></label>
      <label>Kind of vendor<select name="store_type">${typeOpts(me.store_type)}</select></label>
      <label>About your shop <small>What you sell, opening hours, delivery</small><textarea name="bio" rows="3" maxlength="600">${esc(me.bio)}</textarea></label>
      <div class="row2"><label>Region<select name="region">${opts(REGIONS, me.region)}</select></label><label>Town or area<input name="city" maxlength="60" value="${esc(me.city)}"></label></div>
      <label class="tick"><input type="checkbox" name="whatsapp"${me.whatsapp ? " checked" : ""}> Buyers can reach me on WhatsApp</label>
      <button class="btn gold wide">Save</button></form>`);
    $("#lgf").onchange = async e => { const f = e.target.files[0]; if (!f) return;
      try { $("#lg").innerHTML = "…"; logo = await uploadPhoto(await shrink(f, 400)); $("#lg").innerHTML = `<img src="${esc(logo)}" alt="">`; } catch (err) { toast(err.message); } };
    $("#prf").addEventListener("submit", async e => { e.preventDefault(); const d = new FormData(e.target);
      try { await rpc("pm_save_profile", { p_token: token(), p: { name: d.get("name"), bio: d.get("bio"), region: d.get("region"), city: d.get("city"), whatsapp: !!d.get("whatsapp"), logo_url: logo, store_type: d.get("store_type") } });
        closeSheet(); toast("Shop saved"); viewMe(v); } catch (err) { toast(err.message); } });
  };
}

/* ---------------- admin ---------------- */
async function viewAdmin(v, tab) {
  await loadMe().catch(() => {});
  if (!me) return authBox(v, "in");
  if (!me.is_admin) {
    v.innerHTML = `<div class="wrap narrow"><form id="cf" class="form card-plain"><h2>Admin</h2><p class="dim">Enter your one-time admin code.</p>
      <label>Admin code<input name="code" autocomplete="off" required></label><button class="btn gold wide">Continue</button></form></div>`;
    $("#cf").addEventListener("submit", async e => { e.preventDefault();
      try { await rpc("pm_claim_admin", { p_token: token(), p_code: new FormData(e.target).get("code") }); await loadMe(true); route(); } catch (err) { toast(err.message); } });
    return;
  }
  let o;
  try { o = await rpc("pm_admin_overview", { p_token: token() }); } catch (e) { v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; return; }
  tab = tab || "reports";
  v.innerHTML = `<div class="wrap"><h1 class="ptitle">Admin</h1>
    <div class="stats">${[["waiting", "stores waiting for ID check"], ["ads", "live ads"], ["users", "accounts"], ["contacts", "contact taps"]].map(([k, l]) => `<div><b>${Number(o.totals[k]).toLocaleString()}</b><span>${l}</span></div>`).join("")}</div>
    <div class="tabs"><a href="#/admin/reports" class="${tab === "reports" ? "on" : ""}">Reports (${o.reports.length})</a><a href="#/admin/users" class="${tab === "users" ? "on" : ""}">Accounts${o.totals.waiting ? ` (${o.totals.waiting} to check)` : ""}</a></div>
    ${tab === "reports" ? (o.reports.length ? `<div class="mylist">${o.reports.map(r => `<div class="myrow"><a class="thumb" href="#/ad/${r.ad.id}">${r.ad.photo ? `<img src="${esc(r.ad.photo)}" alt="">` : ""}</a>
        <div class="mi"><a class="t" href="#/ad/${r.ad.id}">${esc(r.ad.title)}</a><span>${esc(r.reason)}</span><span class="dim small">by ${esc(r.ad.seller)} · ${ago(r.created_at)}</span></div>
        <div class="ma"><button class="btn ghost small danger" data-rmad="${r.ad.id}">Take ad down</button><button class="btn ghost small" data-clear="${r.id}">Ignore</button></div></div>`).join("")}</div>`
      : `<p class="empty">No reports. All quiet.</p>`)
    : `<div class="mylist">${o.users.map(u => `<div class="myrow"><span class="av">${esc(u.name[0].toUpperCase())}</span>
        <div class="mi"><b>${esc(u.name)}${u.verified ? " ✓" : ""}</b><span class="dim small">${esc(u.phone.includes("@") ? u.phone : nicePhone(u.phone))} · ${esc(u.region)} · ${u.ads} ads · ${u.status}</span>
          ${u.ghana_card ? `<span class="small">Ghana Card: <b>${esc(u.ghana_card)}</b>${u.waiting ? ` <span class="nvf">Waiting for ID check</span>` : ""}</span>` : ""}</div>
        <div class="ma"><button class="btn ghost small" data-ver="${u.id}" data-v="${!u.verified}" data-s="${u.status}">${u.verified ? "Unverify" : "Verify"}</button>
          <button class="btn ghost small${u.status === "active" ? " danger" : ""}" data-blk="${u.id}" data-s="${u.status === "active" ? "blocked" : "active"}" data-v="${u.verified}">${u.status === "active" ? "Block" : "Unblock"}</button></div></div>`).join("")}</div>`}</div>`;
  const act = async (fn, args, msg) => { try { await rpc(fn, { p_token: token(), ...args }); toast(msg); viewAdmin(v, tab); } catch (e) { toast(e.message); } };
  $$("[data-rmad]").forEach(b => b.onclick = () => act("pm_admin_set_ad", { p_id: b.dataset.rmad, p_status: "removed" }, "Ad taken down"));
  $$("[data-clear]").forEach(b => b.onclick = () => act("pm_admin_clear_report", { p_report: +b.dataset.clear }, "Report cleared"));
  $$("[data-ver]").forEach(b => b.onclick = () => act("pm_admin_set_user", { p_id: b.dataset.ver, p_status: b.dataset.s, p_verified: b.dataset.v === "true" }, "Saved"));
  $$("[data-blk]").forEach(b => b.onclick = () => act("pm_admin_set_user", { p_id: b.dataset.blk, p_status: b.dataset.s, p_verified: b.dataset.v === "true" }, "Saved"));
}

function viewSafety(v) {
  v.innerHTML = `<div class="wrap narrow prose"><h1 class="ptitle">Staying safe on Papsy's</h1>
    <p>Papsy's Market Place connects buyers and sellers. We don't hold money or deliver items, so a few habits keep you safe.</p>
    <h2>If you're buying</h2><ul><li>Meet the seller in a busy public place, in daylight.</li><li>Check the item well. Test phones and electronics before you pay.</li>
    <li>Don't send money or MoMo before you have seen the item.</li><li>A price far below everyone else's is a warning sign.</li></ul>
    <h2>If you're selling</h2><ul><li>Take payment before you hand over the item. Confirm MoMo has arrived in your own app, not from a screenshot.</li>
    <li>Never share your MoMo PIN or a code sent to your phone.</li></ul>
    <h2>Something wrong?</h2><p>Tap <b>Report</b> on the ad. We check every report and take down scams.</p></div>`;
}

/* ---------------- routing ---------------- */
function paintNav() {
  $("#hello").textContent = me ? `Hello, ${me.name.split(" ")[0]}` : "Hello, sign in";
  $("#locname").textContent = region() || "All Ghana";
}
$("#hcat").innerHTML += CAT_NAMES.map(c => `<option>${esc(c)}</option>`).join("");
$("#subnav").innerHTML = `<a href="#/browse" class="all" data-sub="">All ads</a><a href="#/shops" class="all" data-nav="shops">${icon("store")} Shops</a><a href="#/events" class="all" data-nav="events">${icon("ticket")} Events</a>` + CAT_NAMES.map(c => `<a href="#/browse?${qs({ cat: c })}" data-sub="${esc(c)}">${esc(c)}</a>`).join("");
$("#loc").onclick = () => {
  openSheet(`<h2>Show ads near</h2><div class="picklist">${[["", "All Ghana"], ...REGIONS.map(r => [r, r])].map(([val, lab]) =>
    `<button data-v="${esc(val)}" class="${val === region() ? "on" : ""}">${esc(lab)}${val === region() ? icon("check") : ""}</button>`).join("")}</div>`);
  $$(".picklist button").forEach(b => b.onclick = () => { setRegion(b.dataset.v); closeSheet(); route(); });
};
async function route() {
  closeSheet(); window.scrollTo(0, 0);
  document.title = "Papsy's Market Place";
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const parts = path.split("/").filter(Boolean);
  const p = new URLSearchParams(query || "");
  const v = $("#view");
  const nav = parts[0] || "home";
  $$("[data-nav]").forEach(a => a.classList.toggle("on", a.dataset.nav === nav || (nav === "ad" && a.dataset.nav === "browse") || (nav === "shop" && a.dataset.nav === "shops")));
  document.body.dataset.page = nav;
  $("#hsearch").q.value = nav === "browse" ? p.get("q") || "" : "";
  $("#hcat").value = nav === "browse" ? p.get("cat") || "" : "";
  $$("[data-sub]").forEach(a => a.classList.toggle("on", nav === "browse" && a.dataset.sub === (p.get("cat") || "")));
  if (nav === "home") return viewHome(v);
  if (nav === "browse") return viewBrowse(v, p);
  if (nav === "ad") return viewAd(v, parts[1]);
  if (nav === "seller") return viewShop(v, parts[1], p);
  if (nav === "shops") return viewShops(v, p);
  if (nav === "events") return viewEvents(v, p);
  if (nav === "shop") return viewShop(v, decodeURIComponent(parts[1] || ""), p);
  if (nav === "saved") return viewSaved(v);
  if (nav === "post") return viewPost(v, parts[1], p.has("app"), p.get("cat"));
  if (nav === "me") return viewMe(v);
  if (nav === "admin") return viewAdmin(v, parts[1]);
  if (nav === "safety") return viewSafety(v);
  v.innerHTML = `<div class="wrap"><div class="empty"><p>That page doesn't exist.</p><p><a href="#/">Go to the home page</a></p></div></div>`;
}
$("#hsearch").addEventListener("submit", e => { e.preventDefault(); location.hash = `#/browse?${qs({ q: e.target.q.value.trim(), cat: e.target.cat.value })}`; });
addEventListener("hashchange", route);
if (DEMO) { const n = $("#notice"); n.hidden = false; n.innerHTML = `Preview: these are sample ads kept on this device. Nothing you post here is public yet.`; }
(async () => {
  if (!DEMO) await finishGoogle().catch(() => {});
  loadMe().catch(() => {}).then(paintNav);
  route();
})();
if ("serviceWorker" in navigator && !DEMO) navigator.serviceWorker.register("sw.js").catch(() => {});

/* ---------------- preview mode: the same functions, on sample ads in this browser ---------------- */
const DEMO_KEY = "pm.demo.v2";
function demoPhoto(blob) {
  return new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
}
function demoDb() {
  try { const d = JSON.parse(localStorage.getItem(DEMO_KEY)); if (d && d.ads) return d; } catch {}
  const H = 3600e3, now = Date.now();
  const users = [
    { id: "u1", bio: "Phones, laptops and gaming. Original items only. Come and test before you pay. Open Mon to Sat, 8am to 7pm.", name: "Kofi Gadgets", phone: "233241234567", region: "Greater Accra", city: "Circle", verified: true, whatsapp: true, since: "2025-03-02" },
    { id: "u2", name: "Ama Mensah", phone: "233201112233", region: "Ashanti", city: "Kumasi, Adum", verified: false, whatsapp: true, since: "2026-06-14" },
    { id: "u3", name: "Prime Autos Gh", phone: "233554445566", region: "Greater Accra", city: "Spintex", verified: true, whatsapp: true, since: "2024-11-20" },
    { id: "u4", name: "Homes by Yaw", phone: "233277778899", region: "Greater Accra", city: "East Legon", verified: true, whatsapp: false, since: "2025-08-09" },
    { id: "u5", name: "Efua's Closet", phone: "233249990000", region: "Central", city: "Cape Coast", verified: false, whatsapp: true, since: "2026-09-01" },
    { id: "u6", name: "Tamale Agro Supplies", store_type: "farm", phone: "233208887766", region: "Northern", city: "Tamale", verified: false, whatsapp: true, since: "2026-02-17" }];
  const A = (id, u, category, title, price, condition, photos, hrs, extra = {}) => ({ id, user_id: u, category, title, price, condition,
    photos: photos.map(p => `demo/${p}.webp`), negotiable: false, status: "active", views: 20 + (id.charCodeAt(1) * 7) % 400, contacts: (id.charCodeAt(1) * 3) % 30,
    created_at: new Date(now - hrs * H).toISOString(), description: "", region: users.find(x => x.id === u).region, city: users.find(x => x.id === u).city, ...extra });
  const ads = [
    A("a1", "u1", "Phones & tablets", "iPhone 12 Pro 128GB, graphite", 5200, "used", ["iphone-12"], 1.2, { negotiable: true, description: "Battery health 88%. Face ID works, no scratches on the screen. Comes with charger and a free case.\n\nCome to Circle and test it before you pay." }),
    A("a2", "u3", "Vehicles", "Ford Mustang 2018 GT, dark grey", 385000, "used", ["mustang"], 3, { negotiable: true, description: "Foreign used, cleared at Tema. 5.0 V8, automatic, leather seats, reverse camera. 41,000 miles.\n\nInspection welcome at our Spintex yard." }),
    A("a3", "u4", "Property", "2-bedroom apartment for rent, East Legon", 6500, "", ["apartment", "living-room"], 5, { description: "Per month. Fully furnished, 24h security, water and backup power. One year advance.\n\nViewing by appointment." }),
    A("a4", "u1", "Computers", "MacBook Pro 14\" M1 Pro, 16GB / 512GB", 14500, "used", ["macbook-pro", "macbook-air"], 7, { description: "Very clean. Battery cycles 120. Charger included." }),
    A("a5", "u2", "Home & furniture", "3-seater velvet sofa, emerald green", 4200, "new", ["sofa"], 9, { negotiable: true, description: "Made to order in Kumasi. Hardwood frame, foam seats. Delivery within Kumasi possible." }),
    A("a6", "u5", "Fashion", "Nike Air Zoom running shoes, size 43", 650, "new", ["nike"], 11, { description: "Original, in the box. Size 43 (UK 9)." }),
    A("a7", "u1", "Electronics", "Sony PlayStation 5, disc edition", 7800, "used", ["ps5"], 14, { description: "Two controllers, FIFA and Spider-Man. Works perfectly." }),
    A("a8", "u4", "Property", "4-bedroom house for sale, Oyarifa", 1850000, "", ["house"], 20, { negotiable: true, description: "Detached, all rooms en suite, boys' quarters, walled and gated. Land title registered." }),
    A("a9", "u1", "Electronics", "Samsung 55\" smart TV, 4K", 5600, "new", ["smart-tv"], 26, { description: "Sealed in box with one year warranty." }),
    A("b1", "u2", "Animals & pets", "French bulldog puppy, 10 weeks", 9000, "", ["bulldog"], 30, { description: "Vaccinated and dewormed. Very playful." }),
    A("b2", "u6", "Food & agriculture", "Grain, 50 kg bags (bulk available)", 680, "", ["grain"], 34, { negotiable: true, description: "Per 50 kg bag. Clean and dry. Discount on 20 bags and above. We can arrange transport to Kumasi and Accra." }),
    A("b3", "u3", "Vehicles", "Porsche Panamera 2017, black", 690000, "used", ["porsche"], 40, { description: "Full option. Accident free." }),
    A("b4", "u1", "Phones & tablets", "iPhone 11, 64GB", 3100, "used", ["iphone-11"], 46, {}),
    A("b5", "u5", "Fashion", "Men's suede brogues, teal", 420, "new", ["suede-shoes"], 52, { description: "Sizes 41 to 45." }),
    A("b6", "u2", "Home & furniture", "Retro fridge, mint green, 200L", null, "used", ["fridge"], 60, { description: "Works well. Make an offer." }),
    A("b7", "u1", "Electronics", "Polaroid instant camera, OneStep 2", 1300, "used", ["polaroid"], 70, {}),
    A("b8", "u1", "Electronics", "Wireless headphones, noise cancelling", 950, "new", ["headphones", "sony-headphones"], 80, {}),
    A("e1", "u2", "Events & tickets", "Kumasi Christmas Food Bazaar", 0, "", ["living-room"], 2, { event_at: new Date(now + 4 * 864e5 + 6 * H).toISOString(), venue: "Rattray Park", description: "Local food, music and kids' corner. Free entry." }),
    A("e2", "u5", "Events & tickets", "Cape Coast Beach Party", 80, "", ["polaroid"], 6, { event_at: new Date(now + 12 * 864e5).toISOString(), venue: "Oasis Beach Resort", description: "DJs all night. Tickets at the gate or call to book." }),
    A("b9", "u1", "Computers", "MacBook Air 13\", 8GB / 256GB", 6900, "used", ["macbook-air"], 96, {})];
  return { users, ads, sessions: {}, reports: [], seq: 1 };
}
async function demoRpc(name, a) {
  await new Promise(r => setTimeout(r, 120));
  const d = demoDb(), save = () => localStorage.setItem(DEMO_KEY, JSON.stringify(d));
  const user = id => d.users.find(u => u.id === id);
  const pub = ad => { const u = user(ad.user_id); const { user_id, contacts, ...rest } = ad;
    return { ...rest, boosted: false, seller: { id: u.id, name: u.name, slug: u.id, logo_url: "", verified: u.verified, since: u.since, whatsapp: u.whatsapp } }; };
  const meU = () => { const u = user(d.sessions[a.p_token]); if (!u) { const e = new Error("Please sign in again"); throw e; } return u; };
  const err = m => { throw new Error(m); };
  switch (name) {
    case "pm_search": {
      const p = a.p || {}, q = (p.q || "").toLowerCase();
      const evs = p.events || p.category === "Events & tickets";
      let l = d.ads.filter(x => x.status === "active" && (!x.event_at || new Date(x.event_at) > Date.now() - 216e5) && (!evs || x.event_at) && (!p.category || x.category === p.category) && (!p.region || x.region === p.region)
        && (!p.condition || x.condition === p.condition) && (!p.min || (x.price ?? -1) >= +p.min) && (!p.max || (x.price != null && x.price <= +p.max))
        && (!p.seller || x.user_id === p.seller) && (!q || `${x.title} ${x.description} ${x.category} ${x.city}`.toLowerCase().includes(q)));
      if (evs && (p.sort || "new") === "new") l.sort((x, y) => new Date(x.event_at) - new Date(y.event_at)); else l.sort((x, y) => p.sort === "cheap" ? (x.price ?? 1e15) - (y.price ?? 1e15) : p.sort === "dear" ? (y.price ?? -1) - (x.price ?? -1) : new Date(y.created_at) - new Date(x.created_at));
      return l.slice(p.offset || 0, (p.offset || 0) + (p.limit || 40)).map(pub);
    }
    case "pm_shops": { const q = ((a.p || {}).q || "").toLowerCase(), r = (a.p || {}).region, ty = (a.p || {}).type;
      return d.users.map(u => { const l = d.ads.filter(x => x.user_id === u.id && x.status === "active");
        return { id: u.id, name: u.name, slug: u.id, bio: u.bio || "", logo_url: "", region: u.region, city: u.city, verified: u.verified, since: u.since, store_type: u.store_type || "shop",
          ads: l.length, cats: [...new Set(l.map(x => x.category))], photos: l.slice(0, 3).map(x => x.photos[0]).filter(Boolean) }; })
        .filter(x => x.ads && (!r || x.region === r) && (!ty || x.store_type === ty) && (!q || `${x.name} ${x.city}`.toLowerCase().includes(q))).sort((x, y) => y.verified - x.verified || y.ads - x.ads); }
    case "pm_shop": { const u = user(a.p_slug); if (!u) return null;
      return { id: u.id, name: u.name, slug: u.id, bio: u.bio || "", logo_url: "", region: u.region, city: u.city, verified: u.verified, since: u.since, whatsapp: u.whatsapp, store_type: u.store_type || "shop",
        ads: d.ads.filter(x => x.user_id === u.id && x.status === "active").length, sold: d.ads.filter(x => x.user_id === u.id && x.status === "sold").length }; }
    case "pm_contact_shop": return (user(a.p_id) || {}).phone || null;
    case "pm_become_seller": { const u = meU(); if (!u.ghana_card && !/^GHA[\s-]*\d{9}[\s-]*\d$/i.test(a.p.ghana_card || "")) err("Enter your Ghana Card number, like GHA-123456789-0");
      Object.assign(u, { role: "seller", store_type: a.p.store_type || "shop", ghana_card: u.ghana_card || "GHA-•••••" + String(a.p.ghana_card).replace(/\D/g, "").slice(-5).replace(/(\d{4})(\d)/, "$1-$2"), phone: u.phone || intl(a.p.phone), name: a.p.name, region: a.p.region || u.region, city: a.p.city || u.city }); save(); return null; }
    case "pm_counts": return d.ads.filter(x => x.status === "active").reduce((o, x) => (o[x.category] = (o[x.category] || 0) + 1, o), {});
    case "pm_ad": { const ad = d.ads.find(x => x.id === a.p_id && ["active", "sold"].includes(x.status)); if (!ad) return null;
      ad.views++; save(); const r = pub(ad); r.seller.ads = d.ads.filter(x => x.user_id === ad.user_id && x.status === "active").length; return r; }
    case "pm_contact": { const ad = d.ads.find(x => x.id === a.p_id && x.status === "active"); if (!ad) return null; ad.contacts++; save(); return user(ad.user_id).phone; }
    case "pm_report": d.reports.push({ id: d.seq++, ad_id: a.p_id, reason: a.p_reason, created_at: new Date().toISOString() }); save(); return null;
    case "pm_signup": {
      const ph = intl(a.p_phone); if (!/^\d{11,15}$/.test(ph)) err("Enter a valid phone number");
      if (!/^\d{6}$/.test(a.p_pin || "")) err("Your PIN must be 6 digits"); if ((a.p_name || "").trim().length < 2) err("Enter your name or shop name");
      if (d.users.some(u => u.phone === ph)) err("This number already has an account. Sign in instead.");
      const u = { id: "u" + Date.now(), name: a.p_name.trim(), phone: ph, pin: a.p_pin, region: a.p_region, city: a.p_city || "", role: a.p_role === "buyer" ? "buyer" : "seller", verified: false, whatsapp: true, since: new Date().toISOString(), is_admin: d.users.length < 7 };
      d.users.push(u); const t = "t" + Math.random().toString(36).slice(2); d.sessions[t] = u.id; save(); return t;
    }
    case "pm_google": { const u = { id: "u" + Date.now(), name: "Preview user", phone: null, region: "Greater Accra", city: "", role: a.p_role === "seller" ? "seller" : "buyer", verified: false, whatsapp: true, since: new Date().toISOString(), is_admin: false };
      d.users.push(u); const t = "t" + Math.random().toString(36).slice(2); d.sessions[t] = u.id; save(); return t; }
    case "pm_login": { const u = d.users.find(x => x.phone === intl(a.p_phone) && x.pin && x.pin === a.p_pin); if (!u) return null;
      const t = "t" + Math.random().toString(36).slice(2); d.sessions[t] = u.id; save(); return t; }
    case "pm_logout": delete d.sessions[a.p_token]; save(); return null;
    case "pm_me": { const u = meU(); return { ...u, role: u.role || "seller", slug: u.id, bio: u.bio || "", logo_url: "", is_admin: !!u.is_admin, ads: d.ads.filter(x => x.user_id === u.id && x.status !== "removed").sort((x, y) => new Date(y.created_at) - new Date(x.created_at)) }; }
    case "pm_save_profile": { const u = meU(); Object.assign(u, { name: a.p.name, region: a.p.region, city: a.p.city, whatsapp: a.p.whatsapp, bio: a.p.bio ?? u.bio, store_type: a.p.store_type || u.store_type }); save(); return null; }
    case "pm_save_ad": {
      const u = meU(), p = a.p; let ad = p.id && d.ads.find(x => x.id === p.id);
      if (ad && ad.user_id !== u.id) err("That ad is not yours");
      const fields = { category: p.category, title: p.title.trim(), description: p.description || "", price: p.price === "" ? null : +p.price,
        negotiable: !!p.negotiable, condition: p.condition || "", region: p.region, city: p.city || "", photos: p.photos || [],
        stock: p.stock === "" || p.stock == null ? null : +p.stock, event_at: p.event_at || null, venue: p.venue || "" };
      if (ad) Object.assign(ad, fields);
      else { ad = { id: "n" + Date.now().toString(36), user_id: u.id, status: "active", views: 0, contacts: 0, created_at: new Date().toISOString(), ...fields }; d.ads.unshift(ad); }
      try { save(); } catch { err("This preview is out of space for photos. Delete an ad and try again."); }
      return ad.id;
    }
    case "pm_set_ad": { const u = meU();
      if (a.p_status === "delete") d.ads = d.ads.filter(x => !(x.id === a.p_id && x.user_id === u.id));
      else d.ads.filter(x => x.id === a.p_id && x.user_id === u.id).forEach(x => (x.status = a.p_status)); save(); return null; }
    case "pm_claim_admin": err("That admin code is not valid");
    case "pm_admin_overview": { meU();
      return { totals: { waiting: d.users.filter(u => u.ghana_card && !u.verified).length, ads: d.ads.filter(x => x.status === "active").length, users: d.users.length, contacts: d.ads.reduce((s, x) => s + x.contacts, 0) },
        reports: d.reports.map(r => { const ad = d.ads.find(x => x.id === r.ad_id) || {}; return { ...r, ad: { id: ad.id, title: ad.title, photo: (ad.photos || [])[0], seller: (user(ad.user_id) || {}).name } }; }),
        users: d.users.map(u => ({ ...u, status: u.status || "active", waiting: !!u.ghana_card && !u.verified, ads: d.ads.filter(x => x.user_id === u.id && x.status === "active").length })) }; }
    case "pm_admin_set_ad": d.ads.filter(x => x.id === a.p_id).forEach(x => (x.status = a.p_status)); d.reports = d.reports.filter(r => r.ad_id !== a.p_id); save(); return null;
    case "pm_admin_set_user": d.users.filter(u => u.id === a.p_id).forEach(u => { u.status = a.p_status; u.verified = a.p_verified; }); save(); return null;
    case "pm_admin_clear_report": d.reports = d.reports.filter(r => r.id !== a.p_report); save(); return null;
  }
  return null;
}
