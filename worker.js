// The shop website is a static site (index.html, app.js, style.css...). Cloudflare serves those files directly.
// This small worker only answers the addresses that are not files:
//   /p/<name>-<id>  a product's own page: the shop page with that product's title, description, photo and price
//                   filled in, so Google and WhatsApp / Facebook link previews show the product. app.js then opens it.
//   /sitemap.xml    the home and help pages and every product page, for search engines.
const SUPA = "https://dkcbbdrlytsevnvlabdp.supabase.co";
const ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0.MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA";

// Must match slugify() in app.js.
const slugify = t => String(t || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";
// Same tidying as showCatalog() and tidyName() in app.js, so Google and link previews show the names the shop shows.
const tidyName = (n, cat) => { n = String(n || "").trim().replace(/\s+/g, " ").replace(/ ([a-z])(?=[a-z]*)/g, (m, c, i, s) => /^ (and|of|the|for|in|with|or|to)\b/.test(s.slice(i)) ? m : " " + c.toUpperCase());
  return /\bA\d$/.test(n) && /^paper bags?$/i.test(cat || "") ? n + " Paper Bag" : n; };
const tidyCat = c => { c = String(c || "").trim().replace(/\s+/g, " "); if (!c) return ""; c = /s$/i.test(c) ? c : c + (/x$/i.test(c) ? "es" : "s"); return c[0].toUpperCase() + c.slice(1).toLowerCase(); };
const pathOf = p => `/p/${slugify(p.name)}-${String(p.uid).slice(0, 8)}`;
const photo = u => typeof u === "string" && (u.startsWith(`${SUPA}/storage/v1/object/public/product-images/`) || /^https:\/\/lamatboxesanddecor\.com\/img\/products\/[\w-]+\.(jpg|webp)$/.test(u)) ? u : "";
const cents = t => { const m = String(t ?? "").trim().match(/^(\d+)(?:\.(\d{1,2}))?$/); return m ? Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0")) : null; };
const ghs = c => (c / 100).toFixed(2);
const sizesOf = p => (Array.isArray(p.sizes) ? p.sizes : []).filter(s => s && s.name && cents(s.price) !== null);

async function catalog(env) {
  const r = await fetch(`${env.CATALOG_URL || SUPA}/rest/v1/rpc/shop_catalog`, {
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}` },
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (!r.ok) throw new Error(`catalog ${r.status}`);
  const cat = await r.json();
  for (const p of cat.products || []) { p.category = tidyCat(p.category); p.name = tidyName(p.name, p.category); }
  return cat;
}
// A ready-made hamper's contents from the owner's extras setting (same as insideOf() in app.js).
const insideOf = (cat, p) => { const l = ((cat.extras || {}).inside || {})[p.uid]; return Array.isArray(l) ? l.map(x => String(x || "").trim()).filter(Boolean).slice(0, 40) : []; };
const blurb = (p, shop, inside = []) => {
  const sz = sizesOf(p), word = inside.length || /hamper|package/i.test(`${p.name} ${p.category || ""}`) ? "options" : "sizes";
  return `${p.name} from ${shop}${p.category ? `, part of our ${p.category.toLowerCase()} range` : ""}. `
    + (inside.length ? `Inside: ${inside.join(", ")}. ` : "")
    + (sz.length > 1 ? `Available in ${sz.length} ${word}: ${sz.map(s => s.name).join(", ")}. ` : "")
    + "Custom branding available. Order online and pay with MoMo, card or cash, then collect at our Tema Newtown shop or get it delivered in Tema and Accra.";
};

async function productPage(req, url, id, env) {
  const home = await env.ASSETS.fetch(new Request(new URL("/", url), req));
  let cat;
  try { cat = await catalog(env); } catch { return home; } // the page still works; app.js opens the product
  const p = (cat.products || []).find(x => String(x.uid).slice(0, 8) === id);
  if (!p) return Response.redirect(new URL("/", url).toString(), 302);
  const canon = pathOf(p);
  if (url.pathname !== canon) return Response.redirect(new URL(canon + url.search, url).toString(), 301);
  // The staff app keeps the name in capitals; product pages use the shop's normal spelling.
  const raw = String(cat.shop_name || "").trim(), shop = !raw || raw === raw.toUpperCase() ? "Lamat Boxes and Decor" : raw, link = url.origin + canon;
  const sz = sizesOf(p), prices = (sz.length ? sz.map(s => cents(s.price)) : [cents(p.price)]).filter(c => c !== null);
  const low = prices.length ? Math.min(...prices) : 0, high = prices.length ? Math.max(...prices) : 0;
  const img = photo(p.image_full) || photo(p.image), desc = blurb(p, shop, insideOf(cat, p));
  const title = `${p.name} · GHS ${ghs(low)}${high > low ? "+" : ""} · ${shop}`;
  const ld = {
    "@context": "https://schema.org", "@type": "Product", name: p.name, description: desc, sku: p.uid, url: link,
    ...(img ? { image: [img] } : {}), ...(p.category ? { category: p.category } : {}), brand: { "@type": "Brand", name: shop },
    offers: sz.length > 1
      ? { "@type": "AggregateOffer", priceCurrency: "GHS", lowPrice: ghs(low), highPrice: ghs(high), offerCount: sz.length, availability: "https://schema.org/InStock", url: link }
      : { "@type": "Offer", priceCurrency: "GHS", price: ghs(low), availability: "https://schema.org/InStock", url: link },
  };
  const revs = (cat.reviews || []).filter(r => r.product_uid === p.uid && r.rating >= 1 && r.rating <= 5);
  if (revs.length) {
    ld.aggregateRating = { "@type": "AggregateRating", ratingValue: (revs.reduce((a, r) => a + r.rating, 0) / revs.length).toFixed(1), reviewCount: revs.length, bestRating: 5, worstRating: 1 };
    ld.review = revs.slice(0, 10).map(r => ({ "@type": "Review", author: { "@type": "Person", name: r.name || "Customer" }, datePublished: String(r.created_at || "").slice(0, 10),
      reviewRating: { "@type": "Rating", ratingValue: r.rating, bestRating: 5 }, ...(r.text ? { reviewBody: r.text } : {}) }));
  }
  const crumbs = { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
    { "@type": "ListItem", position: 1, name: "Home", item: url.origin + "/" },
    ...(p.category ? [{ "@type": "ListItem", position: 2, name: p.category, item: url.origin + "/#products" }] : []),
    { "@type": "ListItem", position: p.category ? 3 : 2, name: p.name, item: link }] };
  const safe = o => JSON.stringify(o).replace(/</g, "\\u003c");
  const meta = (sel, v) => ({ element: e => e.setAttribute("content", v) });
  let rw = new HTMLRewriter()
    .on("title", { element: e => e.setInnerContent(title) })
    .on('meta[name="description"]', meta(0, desc))
    .on('meta[property="og:type"]', meta(0, "product"))
    .on('meta[property="og:title"]', meta(0, `${p.name} · GHS ${ghs(low)}${high > low ? "+" : ""}`))
    .on('meta[property="og:description"]', meta(0, desc))
    .on('link[rel="canonical"]', { element: e => e.setAttribute("href", link) })
    .on('meta[property="og:url"]', meta(0, link))
    .on("head", { element: e => e.append(`<script type="application/ld+json">${safe(ld)}</script><script type="application/ld+json">${safe(crumbs)}</script>`, { html: true }) });
  if (img) rw = rw.on('meta[property="og:image"]', meta(0, img)).on('meta[property="og:image:width"]', { element: e => e.remove() })
    .on('meta[property="og:image:height"]', { element: e => e.remove() });
  const out = rw.transform(home);
  const h = new Headers(out.headers);
  h.set("Content-Type", "text/html; charset=utf-8"); h.set("Cache-Control", "public, max-age=300");
  return new Response(out.body, { status: 200, headers: h });
}

async function sitemap(url, env) {
  let cat = { products: [] };
  try { cat = await catalog(env); } catch {}
  const loc = u => `<url><loc>${u.replace(/&/g, "&amp;")}</loc></url>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`
    + ["/", "/faq", "/delivery-and-refunds", "/privacy", "/terms"].map(u => loc(url.origin + u)).join("") + (cat.products || []).map(p => loc(url.origin + pathOf(p))).join("") + "</urlset>";
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

// The shop's own web address. The old workers.dev address and www. send customers and Google here,
// keeping the rest of the link. The staff app is left where it is, so staff phones stay signed in.
const HOME_HOST = "lamatboxesanddecor.com";
const OLD_HOSTS = ["lamat-boxes-and-packaging.lamatboxes.workers.dev", "www.lamatboxesanddecor.com"];

/* Website visit counting: the shop page posts small events here (same address, so no ad blocker or other site
   is involved). This adds only the visitor's country and passes the event to the shop's server, which keeps no IP,
   cookie or name. The answer comes straight away; the passing on finishes in the background. */
async function visit(req, ctx) {
  const text = await req.text();
  if (text.length > 2048) return new Response(null, { status: 204 });
  const send = fetch(`${SUPA}/functions/v1/shop-orders/visit`, {
    method: "POST",
    headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json",
      "x-visit-country": req.cf?.country || "", "x-visit-ua": (req.headers.get("user-agent") || "").slice(0, 300) },
    body: text,
  }).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(send); else await send;
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/api/v") return req.method === "POST" ? visit(req, ctx) : new Response(null, { status: 405 });
    if (OLD_HOSTS.includes(url.hostname) && !url.pathname.startsWith("/staff")) {
      url.hostname = HOME_HOST;
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/sitemap.xml") return sitemap(url, env);
    const m = url.pathname.match(/^\/p\/(?:.*-)?([A-Za-z0-9]{1,8})\/?$/);
    if (m && (req.method === "GET" || req.method === "HEAD")) return productPage(req, url, m[1], env);
    return env.ASSETS.fetch(req);
  },
};
