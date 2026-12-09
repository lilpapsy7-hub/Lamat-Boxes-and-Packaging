// Help pages: fill in the shop's name, phone, WhatsApp, address and hours from the shop's price list.
// The copy the shop saved on this phone is used at once; the latest one is then fetched.
(function () {
  var KEY = "shopweb.catalog.v1";
  var URL = "https://dkcbbdrlytsevnvlabdp.supabase.co/rest/v1/rpc/shop_catalog";
  var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";
  var y = document.getElementById("year"); if (y) y.textContent = new Date().getFullYear();
  function nice(n) { n = String(n || "").trim(); if (!n || n !== n.toUpperCase() || !/[A-Z]/.test(n)) return n;
    return n.toLowerCase().replace(/\S+/g, function (w, i) { return i && /^(and|of|the|for|in|at)$/.test(w) ? w : w[0].toUpperCase() + w.slice(1); }); }
  function intl(n) { var d = String(n || "").replace(/\D/g, ""); return d.charAt(0) === "0" ? "233" + d.slice(1) : d; }
  function safe(u) { return /^https:\/\/[^\s"'<>]+$/i.test(String(u || "")) ? u : ""; }
  function fill(cat) {
    if (!cat) return;
    var c = cat.contact || {}, about = cat.about || {}, soc = about.social || {};
    var wa = intl(c.whatsapp || soc.whatsapp);
    var v = { shop: nice(cat.shop_name || about.name), phone: c.phone, address: c.address, hours: c.hours };
    var href = { wa: wa.length >= 11 ? "https://wa.me/" + wa : "", tel: c.phone ? "tel:" + String(c.phone).replace(/\s/g, "") : "", map: safe(c.map) };
    document.querySelectorAll("[data-c]").forEach(function (el) { var x = v[el.dataset.c]; if (x) el.textContent = x; });
    document.querySelectorAll("[data-href]").forEach(function (el) { var x = href[el.dataset.href]; if (x) { el.href = x; el.hidden = false; if (el.dataset.href === "wa") { el.target = "_blank"; el.rel = "noopener"; } } else el.hidden = true; });
    document.querySelectorAll("[data-need]").forEach(function (el) { el.hidden = !v[el.dataset.need]; });
  }
  var saved = null;
  try { saved = localStorage.getItem(KEY); fill(JSON.parse(saved)); } catch (e) {}
  fetch(URL, { method: "POST", headers: { apikey: ANON, Authorization: "Bearer " + ANON, "Content-Type": "application/json" }, body: "{}" })
    .then(function (r) { return r.ok ? r.text() : null; })
    .then(function (t) { if (!t) return; try { localStorage.setItem(KEY, t); } catch (e) {} if (t !== saved) fill(JSON.parse(t)); })
    .catch(function () {});
})();
