// Customer shop offline mode: once a customer has opened the shop with internet, it opens again without it.
// Pages and app files: network first, so updates arrive whenever there is internet, the phone's copy when there isn't.
// Product photos: the phone's copy first, refreshed in the background, so the shop still shows them offline.
// Prices are not cached here: app.js keeps the last price list and says when it may be out of date.
// Orders, payments (Paystack) and every database call are POST or another site, so they always go to the network.
// /staff/ and /market/ have their own offline workers and are left alone.
const CACHE = "shopweb-v29";
const PHOTOS = "shopweb-photos-v1";
const MAX_PHOTOS = 250;
const FILES = ["/", "/app.js", "/style.css", "/fonts/outfit.woff2", "/fonts/figtree.woff2", "/icon.svg", "/icon-180.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest",
  "/img/lamat-mark.webp", "/img/lamat-logo.webp", "/faq", "/delivery-and-refunds", "/privacy", "/terms", "/legal.css", "/legal.js"];
const PHOTO_PREFIX = "https://dkcbbdrlytsevnvlabdp.supabase.co/storage/v1/object/public/product-images/";

// A copy is kept only of a good, direct answer: a redirected one can't be replayed for a page.
const keepable = res => res && res.ok && !res.redirected && res.type === "basic";

self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c =>
  // One file that fails to load must not stop the rest being saved.
  Promise.all(FILES.map(f => fetch(f, { cache: "no-cache" }).then(r => keepable(r) ? c.put(f, r) : null).catch(() => null))))
  .then(() => self.skipWaiting())));

self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("shopweb") && k !== CACHE && k !== PHOTOS).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

async function trimPhotos(c) {
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PHOTOS))) await c.delete(k);
}

async function photo(req) {
  const c = await caches.open(PHOTOS);
  const hit = await c.match(req.url);
  // Asked for with CORS, so the copy is a normal readable answer rather than a padded opaque one.
  const fresh = fetch(req.url, { mode: "cors", credentials: "omit" }).then(res => {
    if (res.ok) c.put(req.url, res.clone()).then(() => trimPhotos(c));
    return res;
  });
  if (hit) { fresh.catch(() => {}); return hit; }
  return fresh.catch(() => fetch(req));
}

async function fromNetwork(req, url) {
  try {
    const res = await fetch(req);
    if (keepable(res)) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(url.pathname === "/index.html" ? "/" : req, copy)); }
    return res;
  } catch (err) {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: req.mode === "navigate" });
    if (hit) return hit;
    // A page never opened before, such as a product link: the shop page opens it from the saved price list.
    if (req.mode === "navigate") { const home = await c.match("/"); if (home) return home; }
    throw err;
  }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (req.url.startsWith(PHOTO_PREFIX)) return e.respondWith(photo(req));
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/staff/") || url.pathname.startsWith("/market/") || url.pathname === "/sw.js" || url.pathname === "/sitemap.xml") return;
  e.respondWith(fromNetwork(req, url));
});
