/* Papsy's seller app: a shop's back office on the phone.
 * Today: sales today and over time, best sellers, low stock.  Goods: stock up and down, add goods.
 * Sell: record a sale (stock goes down by itself).  Sales: the list, undo a sale, download as a spreadsheet.
 * Staff: the owner adds staff with their own phone + PIN; staff can add goods and record sales, but don't see totals.
 * Uses the same sign-in as the market website (owner or staff). */
"use strict";

const API = "https://vbvkwahmdckypmoczuhz.supabase.co";
const KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZidmt3YWhtZGNreXBtb2N6dWh6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcyMzkyODQsImV4cCI6MjExMjgxNTI4NH0.5otZapOjEbAUn39qZfjn0Dyv9sdKif7Ez1U2IChtKwI";
const TOKEN_KEY = "pm.token";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = n => "GH₵ " + Number(n || 0).toLocaleString("en-GH", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const intl = p => { let d = String(p || "").replace(/\D/g, ""); if (/^0\d{9}$/.test(d)) d = "233" + d.slice(1); return d; };
const nicePhone = p => { const d = intl(p); return d.startsWith("233") ? "0" + d.slice(3).replace(/(\d{2})(\d{3})(\d{4})/, "$1 $2 $3") : d; };
const token = () => localStorage.getItem(TOKEN_KEY);
const time = t => new Date(t).toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true });
const dayName = t => { const d = new Date(t), n = new Date(); const k = x => x.toDateString();
  if (k(d) === k(n)) return "Today"; n.setDate(n.getDate() - 1); if (k(d) === k(n)) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" }); };
const METHODS = { cash: "Cash", momo: "MoMo", bank: "Bank", other: "Other" };

function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3200); }
function openSheet(html) { $("#sheet-body").innerHTML = html; $("#sheet").hidden = false; }
const closeSheet = () => { $("#sheet").hidden = true; };
document.addEventListener("click", e => { if (e.target.closest("[data-close]")) closeSheet(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeSheet(); });

async function rpc(name, args) {
  let r;
  try { r = await fetch(`${API}/rest/v1/rpc/${name}`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(args || {}) }); }
  catch { throw new Error("No network right now. Check your data and try again."); }
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error((body && body.message) || "Something went wrong. Try again.");
    if (body && body.code === "28000") { localStorage.removeItem(TOKEN_KEY); me = null; e.signedOut = true; }
    if (body && body.code === "P0002") e.notSeller = true;
    throw e;
  }
  return body;
}

const ICON = {
  today: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  goods: '<path d="M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10"/>',
  sell: '<path d="M12 5v14M5 12h14"/>',
  sales: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
  staff: '<circle cx="9" cy="8" r="3.3"/><path d="M3 20c.6-3.6 3-5.2 6-5.2s5.4 1.6 6 5.2M16 5.2a3.2 3.2 0 0 1 0 6M18 14.8c1.8.6 2.8 2.2 3 5.2"/>',
};
const ic = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

let me = null;
async function loadMe() { if (!token()) return (me = null); try { me = await rpc("pm_me", { p_token: token() }); } catch (e) { if (e.signedOut) me = null; else throw e; } return me; }

function paintNav(tab) {
  const tabs = [["today", "Today"], ["goods", "Goods"], ["sell", "Sell"], ["sales", "Sales"], ...(me && !me.staff ? [["staff", "Staff"]] : [])];
  const html = !me || me.role !== "seller" ? "" : tabs.map(([k, l]) => `<a href="#/${k}" class="${k === tab ? "on" : ""}${k === "sell" ? " plus" : ""}">${k === "sell" ? `<span>${ic(k)}</span>` : ic(k)}${l}</a>`).join("");
  $("#bnav").innerHTML = html; $("#snav").innerHTML = html;
  $("#bnav").style.gridTemplateColumns = `repeat(${tabs.length}, 1fr)`;
  $("#shopname").textContent = me ? me.name : "Seller app";
  $("#whoami").textContent = me ? (me.staff ? `${me.staff.name} · staff` : "Owner") : "Papsy's Market Place";
}

/* ---------------- sign in ---------------- */
function viewSignIn(v) {
  v.innerHTML = `<div class="wrap narrow"><div class="form card-plain">
    <h2>Seller app</h2><p class="dim">Sellers sign in with their Google account.</p>
    <button type="button" class="btn ghost wide big gbtn" id="gbtn">${G_LOGO}Continue with Google</button>
    <p class="center small">No shop yet? <a href="../#/post">Create one with Google</a></p>
    <details class="staffin"><summary>Shop staff? Sign in with the phone number and PIN your shop owner gave you</summary>
    <form id="af" class="form" style="margin-top:12px">
    <label>Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="024 123 4567" required></label>
    <label>6-digit PIN<input name="pin" type="password" inputmode="numeric" maxlength="6" pattern="\\d{6}" autocomplete="current-password" required></label>
    <button class="btn gold wide">Sign in as staff</button></form></details></div></div>`;
  fetch(`${API}/auth/v1/settings`, { headers: { apikey: KEY } }).then(r => r.json()).then(j => { if (!j.external?.google) { $("#gbtn").disabled = true; $("#gbtn").insertAdjacentHTML("afterend", `<p class="dim small">Google sign-in is being switched on. Please check back soon.</p>`); } }).catch(() => {});
  $("#gbtn").onclick = () => { location.href = `${API}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(location.origin + location.pathname)}`; };
  $("#af").addEventListener("submit", async e => { e.preventDefault(); const d = new FormData(e.target); const b = $("button", e.target); b.disabled = true;
    try { const t = await rpc("pm_login", { p_phone: d.get("phone"), p_pin: d.get("pin") });
      if (!t) throw new Error("That phone number and PIN don't match."); localStorage.setItem(TOKEN_KEY, t); await loadMe(); route(); }
    catch (err) { toast(err.message); b.disabled = false; } });
}
const G_LOGO = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;
// Back from Google: trade the Google sign-in for a market session.
async function finishGoogle() {
  const h = new URLSearchParams(location.hash.slice(1)); const at = h.get("access_token"), err = h.get("error_description");
  if (!at && !err) return; history.replaceState(null, "", location.pathname + "#/today");
  if (err) return toast(err);
  try { const r = await fetch(`${API}/rest/v1/rpc/pm_google`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${at}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_role: "seller" }) });
    const t = await r.json(); if (!r.ok || typeof t !== "string") throw new Error((t && t.message) || "Google sign-in didn't finish. Try again.");
    localStorage.setItem(TOKEN_KEY, t); } catch (e) { toast(e.message); }
}

/* ---------------- today ---------------- */
let days = 30;
async function viewToday(v) {
  v.innerHTML = `<div class="wrap"><p class="muted center pad">Loading…</p></div>`;
  let d; try { d = await rpc("pm_dash", { p_token: token(), p_days: days }); } catch (e) { return fail(v, e); }
  const staff = d.staff;
  const max = Math.max(1, ...(d.daily || []).map(x => +x.total));
  const goodsCount = (me.ads || []).filter(a => a.status === "active").length;
  v.innerHTML = `<div class="wrap">
    <div class="sgreet"><h1>${greeting()}, ${esc((me.staff ? me.staff.name : me.name).split(" ")[0])}</h1>
      <a class="btn coral" href="#/sell">${ic("sell")}Record a sale</a></div>
    <div class="kpis">
      <div class="kpi main"><span>Sales today${staff ? " (yours)" : ""}</span><b>${money(d.today.total)}</b><small>${d.today.count} sale${d.today.count === 1 ? "" : "s"}</small></div>
      ${staff ? "" : `<div class="kpi"><span>Last ${d.period.days} days</span><b>${money(d.period.total)}</b><small>${d.period.count} sales · ${d.period.items} items</small></div>`}
      <div class="kpi"><span>People who viewed your ads</span><b>${Number(d.views).toLocaleString()}</b><small>${Number(d.contacts).toLocaleString()} asked for your number</small></div>
      <div class="kpi"><span>Goods for sale</span><b>${goodsCount}</b><small><a href="#/goods">Manage goods</a></small></div>
    </div>
    ${staff ? "" : `<section class="box"><div class="head"><h2>Sales per day</h2>
        <select id="days" aria-label="Period">${[7, 30, 90].map(n => `<option value="${n}"${n === days ? " selected" : ""}>Last ${n} days</option>`).join("")}</select></div>
      <div class="bars" role="img" aria-label="Sales per day">${d.daily.map(x => `<div class="dbar" title="${esc(dayName(x.day))}: ${money(x.total)}"><i style="height:${Math.max(2, (+x.total / max) * 100)}%"></i></div>`).join("")}</div>
      <div class="barlab"><span>${esc(new Date(d.daily[0].day).toLocaleDateString("en-GB", { day: "numeric", month: "short" }))}</span><span>Today</span></div></section>
    <div class="two">
      <section class="box"><h2>Best sellers</h2>${d.top.length ? `<ol class="toplist">${d.top.map(t => `<li><span>${esc(t.item)}<small>${t.qty} sold</small></span><b>${money(t.total)}</b></li>`).join("")}</ol>` : `<p class="dim">No sales in this period yet.</p>`}</section>
      <section class="box"><h2>How customers paid</h2>${Object.keys(d.methods).length ? `<ul class="paylist">${Object.entries(d.methods).sort((a, b) => b[1] - a[1]).map(([m, t]) =>
        `<li><span>${METHODS[m] || m}</span><i><em style="width:${(t / d.period.total) * 100}%"></em></i><b>${money(t)}</b></li>`).join("")}</ul>` : `<p class="dim">No sales in this period yet.</p>`}</section>
    </div>`}
    ${d.low.length ? `<section class="box warn"><h2>Running low</h2><ul class="lowlist">${d.low.map(x => `<li><span>${esc(x.title)}</span><b>${x.stock === 0 ? "Sold out" : `${x.stock} left`}</b></li>`).join("")}</ul><a href="#/goods">Update stock</a></section>` : ""}
    <section class="box"><div class="head"><h2>${staff ? "Your sales today" : "Latest sales"}</h2><a href="#/sales">See all</a></div>${saleRows(d.sales.slice(0, 6), false)}</section>
  </div>`;
  if ($("#days")) $("#days").onchange = e => { days = +e.target.value; viewToday(v); };
}
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };
const saleRows = (list, canUndo) => list.length ? `<div class="salelist">${list.map(s => `<div class="salerow">
    <div><b>${esc(s.item)}</b>${s.qty > 1 ? ` <span class="dim">× ${s.qty}</span>` : ""}
      <small>${time(s.created_at)} · ${METHODS[s.method] || s.method}${s.buyer_name ? ` · ${esc(s.buyer_name)}` : ""}${s.staff_name ? ` · by ${esc(s.staff_name)}` : ""}</small></div>
    <b class="amt">${money(s.total)}</b>${canUndo ? `<button class="linkbtn danger" data-undo="${s.id}" aria-label="Undo this sale">Undo</button>` : ""}</div>`).join("")}</div>`
  : `<p class="dim">No sales yet. Tap <b>Record a sale</b> when you sell something.</p>`;
const fail = (v, e) => { if (e.notSeller) { v.innerHTML = `<div class="wrap narrow"><div class="empty"><p>This account is a buyer account.</p><p><a href="../#/post">Open your shop</a> to use the seller app.</p></div></div>`; return; }
  if (e.signedOut) return route(); v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; };

/* ---------------- goods ---------------- */
async function viewGoods(v) {
  try { await loadMe(); } catch (e) { return fail(v, e); }
  const q = (viewGoods.q || "").toLowerCase();
  const ads = (me.ads || []).filter(a => !q || a.title.toLowerCase().includes(q));
  const lab = { active: "Live", sold: "Sold out", closed: "Hidden" };
  v.innerHTML = `<div class="wrap">
    <div class="sgreet"><h1>Goods</h1><a class="btn coral" href="../#/post?app">${ic("sell")}Add goods</a></div>
    <input id="gq" type="search" placeholder="Find an item" value="${esc(viewGoods.q || "")}" aria-label="Find an item" class="gsearch">
    ${ads.length ? `<div class="goods">${ads.map(a => `<div class="good">
        <a class="gph" href="../#/ad/${a.id}">${a.photos && a.photos[0] ? `<img src="${esc(a.photos[0])}" alt="" loading="lazy">` : ""}</a>
        <div class="gi"><b>${esc(a.title)}</b><span>${a.price == null ? "Ask for price" : money(a.price)} · <span class="gst is-${a.status}">${lab[a.status] || a.status}</span></span>
          <a class="small" href="../#/post/${a.id}?app">Edit</a></div>
        <div class="stock">${a.stock == null ? `<button class="btn ghost small" data-count="${a.id}">Count stock</button>`
          : `<button class="sbtn" data-d="-1" data-id="${a.id}" aria-label="One less">−</button><b>${a.stock}</b><button class="sbtn" data-d="1" data-id="${a.id}" aria-label="One more">+</button>`}</div>
      </div>`).join("")}</div>`
      : `<div class="empty"><p>${q ? "Nothing matches that." : "No goods yet."}</p><p><a href="../#/post?app">Add your first item</a></p></div>`}</div>`;
  $("#gq").addEventListener("input", e => { viewGoods.q = e.target.value; clearTimeout(viewGoods.t); viewGoods.t = setTimeout(() => { viewGoods(v).then(() => { const i = $("#gq"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); });
  const save = async (a, stock) => {
    await rpc("pm_save_ad", { p_token: token(), p: { id: a.id, category: a.category, title: a.title, description: a.description, price: a.price ?? "",
      negotiable: a.negotiable, condition: a.condition, region: a.region, city: a.city, photos: a.photos, stock: stock === null ? "" : String(stock),
      event_at: a.event_at || "", venue: a.venue || "" } });
  };
  $$("[data-d]").forEach(b => b.onclick = async () => { const a = me.ads.find(x => x.id === b.dataset.id); const n = Math.max(0, a.stock + +b.dataset.d);
    try { await save(a, n); toast(n === 0 ? "Marked sold out" : `Stock: ${n}`); viewGoods(v); } catch (e) { toast(e.message); } });
  $$("[data-count]").forEach(b => b.onclick = () => { const a = me.ads.find(x => x.id === b.dataset.count);
    openSheet(`<form id="cf" class="form"><h2>How many ${esc(a.title)} do you have?</h2><label>In stock<input name="n" inputmode="numeric" required></label>
      <p class="dim small">It goes down by itself when you record a sale. At 0 the ad shows as sold out.</p><button class="btn gold wide">Save</button></form>`);
    $("#cf").addEventListener("submit", async e => { e.preventDefault(); const n = parseInt(new FormData(e.target).get("n"), 10);
      if (!(n >= 0)) return toast("Enter a number");
      try { await save(a, n); closeSheet(); toast("Stock saved"); viewGoods(v); } catch (err) { toast(err.message); } }); });
}

/* ---------------- record a sale ---------------- */
async function viewSell(v) {
  try { await loadMe(); } catch (e) { return fail(v, e); }
  const ads = (me.ads || []).filter(a => a.status === "active");
  v.innerHTML = `<div class="wrap narrow"><h1 class="ptitle">Record a sale</h1>
    <form id="sf" class="form card-plain" autocomplete="off">
      <label>What did you sell?<input name="item" list="items" placeholder="Start typing an item from your goods" required></label>
      <datalist id="items">${ads.map(a => `<option value="${esc(a.title)}">`).join("")}</datalist>
      <p class="dim small" id="hint"></p>
      <div class="row2 keep"><label>Quantity<div class="qty"><button type="button" class="sbtn" data-q="-1" aria-label="Less">−</button><input name="qty" inputmode="numeric" value="1"><button type="button" class="sbtn" data-q="1" aria-label="More">+</button></div></label>
        <label>Price each (GH₵)<input name="price" inputmode="decimal" required></label></div>
      <fieldset class="seg"><legend>Paid by</legend>${Object.entries(METHODS).map(([k, l], i) => `<label><input type="radio" name="method" value="${k}"${i ? "" : " checked"}><span>${l}</span></label>`).join("")}</fieldset>
      <details><summary>Customer and note (optional)</summary><div class="form" style="margin-top:12px">
        <div class="row2"><label>Customer name<input name="buyer_name" maxlength="60"></label><label>Customer phone<input name="buyer_phone" type="tel" inputmode="tel" maxlength="20"></label></div>
        <label>Note<input name="note" maxlength="300" placeholder="e.g. Delivered to Spintex"></label></div></details>
      <div class="totalbox"><span>Total</span><b id="tot">GH₵ 0</b></div>
      <button class="btn gold wide big">Save sale</button></form></div>`;
  const f = $("#sf");
  const match = () => ads.find(a => a.title.toLowerCase() === f.item.value.trim().toLowerCase());
  const upd = () => { const t = (parseFloat(f.price.value) || 0) * (parseInt(f.qty.value, 10) || 0); $("#tot").textContent = money(t); };
  f.item.addEventListener("input", () => { const a = match();
    if (a) { if (a.price != null) f.price.value = a.price; $("#hint").textContent = a.stock != null ? `${a.stock} in stock. Saving takes this sale off the stock.` : "From your goods."; }
    else $("#hint").textContent = f.item.value ? "Not in your goods. It will still be saved as a sale." : "";
    upd(); });
  f.addEventListener("input", upd);
  $$("[data-q]").forEach(b => b.onclick = () => { f.qty.value = Math.max(1, (parseInt(f.qty.value, 10) || 1) + +b.dataset.q); upd(); });
  f.addEventListener("submit", async e => {
    e.preventDefault(); const d = Object.fromEntries(new FormData(f)); const a = match(); const btn = $("button.big", f); btn.disabled = true;
    try {
      await rpc("pm_record_sale", { p_token: token(), p: { ...d, ad_id: a ? a.id : "", item: d.item.trim(), price: String(d.price).replace(/[^\d.]/g, "") } });
      toast(`Sale saved: ${money((parseFloat(d.price) || 0) * (parseInt(d.qty, 10) || 1))}`); await loadMe(); viewSell(v);
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
}

/* ---------------- sales list ---------------- */
async function viewSales(v) {
  v.innerHTML = `<div class="wrap"><p class="muted center pad">Loading…</p></div>`;
  let d; try { d = await rpc("pm_dash", { p_token: token(), p_days: days }); } catch (e) { return fail(v, e); }
  const groups = {}; d.sales.forEach(s => { const k = new Date(s.created_at).toDateString(); (groups[k] = groups[k] || []).push(s); });
  v.innerHTML = `<div class="wrap">
    <div class="sgreet"><h1>Sales</h1>${d.staff ? "" : `<div class="hb"><select id="days" aria-label="Period">${[7, 30, 90, 365].map(n => `<option value="${n}"${n === days ? " selected" : ""}>Last ${n} days</option>`).join("")}</select>
      <button class="btn ghost" id="csv">Download</button></div>`}</div>
    ${d.staff ? `<p class="dim">You see the sales you recorded today.</p>` : `<p class="dim">${d.period.count} sales, ${money(d.period.total)} in the last ${d.period.days} days.</p>`}
    ${Object.keys(groups).length ? Object.entries(groups).map(([k, l]) => `<section class="box"><div class="head"><h2>${esc(dayName(k))}</h2><span class="dim">${money(l.reduce((s, x) => s + +x.total, 0))}</span></div>${saleRows(l, !d.staff)}</section>`).join("")
      : `<div class="empty"><p>No sales in this period.</p><p><a href="#/sell">Record a sale</a></p></div>`}</div>`;
  if ($("#days")) $("#days").onchange = e => { days = +e.target.value; viewSales(v); };
  if ($("#csv")) $("#csv").onclick = () => {
    const rows = [["Date", "Time", "Item", "Qty", "Price each", "Total", "Paid by", "Customer", "Customer phone", "Recorded by", "Note"],
      ...d.sales.map(s => [new Date(s.created_at).toLocaleDateString("en-GB"), time(s.created_at), s.item, s.qty, s.unit_price, s.total, METHODS[s.method] || s.method, s.buyer_name, s.buyer_phone, s.staff_name || "Owner", s.note])];
    const csv = rows.map(r => r.map(x => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" })); a.download = `sales-last-${days}-days.csv`; a.click();
  };
  $$("[data-undo]").forEach(b => b.onclick = async () => {
    if (!confirm("Undo this sale? Any stock it took will go back.")) return;
    try { await rpc("pm_delete_sale", { p_token: token(), p_id: b.dataset.undo }); toast("Sale undone"); viewSales(v); } catch (e) { toast(e.message); }
  });
}

/* ---------------- staff ---------------- */
async function viewStaff(v) {
  if (me.staff) { v.innerHTML = `<div class="wrap"><p class="empty">Only the shop owner can manage staff.</p></div>`; return; }
  let l; try { l = await rpc("pm_staff_list", { p_token: token() }); } catch (e) { return fail(v, e); }
  v.innerHTML = `<div class="wrap">
    <div class="sgreet"><h1>Staff</h1><button class="btn coral" id="add">${ic("staff")}Add staff</button></div>
    <p class="dim">Staff sign in to this app with their own phone number and PIN. They can add goods, change stock and record sales. They can't see your totals, delete goods or undo sales.</p>
    ${l.length ? `<div class="mylist">${l.map(s => `<div class="myrow staffrow"><span class="av">${esc(s.name[0].toUpperCase())}</span>
        <div class="mi"><b>${esc(s.name)}</b><span class="dim small">${esc(nicePhone(s.phone))} · ${s.active ? `Sold ${money(s.today)} today` : "Access off"}</span></div>
        <div class="ma"><button class="btn ghost small" data-pin="${s.id}">New PIN</button>
          <button class="btn ghost small${s.active ? " danger" : ""}" data-act="${s.id}" data-on="${!s.active}">${s.active ? "Turn off" : "Turn on"}</button>
          <button class="btn ghost small danger" data-rm="${s.id}">Remove</button></div></div>`).join("")}</div>`
      : `<div class="empty"><p>No staff yet.</p><p>Add the people who sell for you so each sale shows who made it.</p></div>`}</div>`;
  $("#add").onclick = () => {
    openSheet(`<form id="stf" class="form"><h2>Add staff</h2>
      <label>Name<input name="name" maxlength="50" required></label>
      <label>Their phone number<input name="phone" type="tel" inputmode="tel" required placeholder="024 123 4567"></label>
      <label>Give them a 6-digit PIN<input name="pin" inputmode="numeric" maxlength="6" pattern="\d{6}" required></label>
      <p class="dim small">Tell them to open this app and sign in with this number and PIN.</p>
      <button class="btn gold wide">Add staff</button></form>`);
    $("#stf").addEventListener("submit", async e => { e.preventDefault();
      try { await rpc("pm_staff_save", { p_token: token(), p: Object.fromEntries(new FormData(e.target)) }); closeSheet(); toast("Staff added"); viewStaff(v); } catch (err) { toast(err.message); } });
  };
  $$("[data-pin]").forEach(b => b.onclick = () => {
    openSheet(`<form id="pf" class="form"><h2>New PIN</h2><label>6-digit PIN<input name="pin" inputmode="numeric" maxlength="6" pattern="\d{6}" required></label><button class="btn gold wide">Save PIN</button></form>`);
    $("#pf").addEventListener("submit", async e => { e.preventDefault();
      try { await rpc("pm_staff_save", { p_token: token(), p: { id: b.dataset.pin, pin: new FormData(e.target).get("pin") } }); closeSheet(); toast("PIN changed"); } catch (err) { toast(err.message); } });
  });
  $$("[data-act]").forEach(b => b.onclick = async () => {
    try { await rpc("pm_staff_save", { p_token: token(), p: { id: b.dataset.act, active: b.dataset.on === "true" } }); toast(b.dataset.on === "true" ? "Access turned on" : "Access turned off"); viewStaff(v); } catch (e) { toast(e.message); } });
  $$("[data-rm]").forEach(b => b.onclick = async () => {
    if (!confirm("Remove this staff member? Their past sales stay.")) return;
    try { await rpc("pm_staff_remove", { p_token: token(), p_id: b.dataset.rm }); toast("Staff removed"); viewStaff(v); } catch (e) { toast(e.message); } });
}

/* ---------------- routing ---------------- */
async function route() {
  closeSheet(); window.scrollTo(0, 0);
  const v = $("#view");
  const tab = location.hash.replace(/^#\/?/, "").split(/[/?]/)[0] || "today";
  if (!me) { try { await loadMe(); } catch (e) { v.innerHTML = `<div class="wrap"><p class="empty">${esc(e.message)}</p></div>`; return; } }
  paintNav(tab);
  if (!me) return viewSignIn(v);
  if (me.role !== "seller") return fail(v, { notSeller: true });
  if (!me.phone) { v.innerHTML = `<div class="wrap narrow"><div class="empty"><p>Finish setting up your shop first.</p><p><a href="../#/me">Add your shop name and phone number</a></p></div></div>`; return; }
  document.body.dataset.tab = tab;
  if (tab === "goods") return viewGoods(v);
  if (tab === "sell") return viewSell(v);
  if (tab === "sales") return viewSales(v);
  if (tab === "staff") return viewStaff(v);
  return viewToday(v);
}
addEventListener("hashchange", route);
finishGoogle().finally(route);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
