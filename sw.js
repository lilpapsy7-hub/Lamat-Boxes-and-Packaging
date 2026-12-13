// The old Shop Sales app has moved to https://lamatboxesanddecor.com/staff/.
// This replaces the old offline worker: it clears the saved copy, removes itself and reloads open pages.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: "window" })) c.navigate(c.url);
})()));
