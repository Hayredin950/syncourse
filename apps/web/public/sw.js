/*
 * A small service worker with one job beyond installability: make covers
 * instant on repeat visits and survive a flaky connection.
 *
 * Every course cover lives on res.cloudinary.com. Cloudinary answers a
 * *transformed* image (the sized/format-negotiated URL this site requests) with
 * `Cache-Control: private`, so the browser keeps it but intermediate caches do
 * not share it, and a transformed image that is not already derived costs the
 * CDN ~0.5 s of CPU before the first byte. On a slow or intermittent network
 * that reads as "the pictures never load until I refresh".
 *
 * So transformed cover requests are cached here with stale-while-revalidate:
 * a cached picture is returned immediately and refreshed in the background,
 * and a request that fails offline falls back to the cached copy. Everything
 * else still goes straight to the network — a new deploy must never be hidden
 * behind a stale page cache.
 */
const IMAGE_CACHE = "syncourse-images-v1";
const IMAGE_HOST = "res.cloudinary.com";
const MAX_ENTRIES = 160;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith("syncourse-images-") && name !== IMAGE_CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

function isCoverRequest(request) {
  if (request.method !== "GET") return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (url.hostname !== IMAGE_HOST) return false;
  // Never handle video (large, ranged) or raw downloads here.
  return url.pathname.includes("/image/upload/") || url.pathname.includes("/image/fetch/");
}

/** Keep the cache bounded without a metadata store: oldest insertions go first. */
async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_ENTRIES) return;
  await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map((key) => cache.delete(key)));
}

async function respondWithImageCache(request) {
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await cache.match(request);

  const refresh = fetch(request)
    .then(async (response) => {
      // An <img> request is no-cors, so the response is opaque: status 0 and
      // `ok` false, but it is still the picture the card displays. Skipping
      // opaque responses was why the cache stayed empty while every image was
      // already being routed through this worker. A real HTTP error is still
      // rejected for same-origin/CORS responses, where we can read the status.
      const usable = response && (response.type === "opaque" || response.ok);
      if (usable) {
        await cache.put(request, response.clone());
        await trim(cache);
      }
      return response;
    })
    .catch(() => null);

  if (cached) {
    // Do not await the refresh: the reader gets the cached picture now.
    return cached;
  }

  const fresh = await refresh;
  if (fresh) return fresh;
  return new Response("", { status: 504, statusText: "Image unavailable" });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  if (isCoverRequest(request)) {
    event.respondWith(respondWithImageCache(request));
    return;
  }

  event.respondWith(fetch(request));
});
