// Keeps the app working with no internet: the app files come from the phone's cache.
const CACHE = "shopsales-v23";
const FILES = ["./", "index.html", "style.css", "app.js", "fonts/outfit.woff2", "fonts/figtree.woff2", "icon.svg", "img/lamat-logo.webp", "img/lamat-mark.webp", "icon-192.png", "icon-512.png",
               "icon-180.png", "manifest.webmanifest"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // sync calls go straight to the network
  // network first so updates arrive, the cache when offline
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match("index.html"))));
});
