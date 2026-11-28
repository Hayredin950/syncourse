/*
 * A deliberately small service worker.
 *
 * Chrome only offers "Install app" when the page has a manifest and a worker
 * with a fetch handler; Safari's Add to Home Screen reads the manifest alone.
 * This worker exists for that install prompt, not for caching: it forwards
 * every request to the network so a new deploy is visible immediately and an
 * old page can never be served from a stale cache. Offline downloads are a
 * separate, explicit feature of the native app.
 */
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(fetch(event.request));
});
