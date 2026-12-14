// Papsy's seller app: opens from the phone's cache when the network is weak. Data always comes fresh from the network.
const CACHE = "papsys-seller-v1";
const FILES = ["./", "index.html", "app.js", "seller.css", "../style.css", "../icon.svg", "../fonts/outfit.woff2", "../fonts/figtree.woff2"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("papsys-seller") && x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(fetch(req).then(res => { const c = res.clone(); caches.open(CACHE).then(x => x.put(req, c)); return res; })
    .catch(() => caches.match(req).then(r => r || caches.match("index.html"))));
});
