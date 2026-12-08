/*
 * Same-origin proxy + edge cache for the public API.
 *
 * The web app used to call `https://syncourse-api-wqif.onrender.com` from the
 * browser. That is a free Render instance: it sleeps when idle, and even awake
 * its single CPU serialises the ten catalogue calls the home page makes, so a
 * reader waited five to ten seconds per navigation. Sending `Content-Type` on
 * GETs also forced a CORS preflight for every read. A hard refresh was the only
 * reliable wake-up, and a phone has no hard refresh.
 *
 * Cloudflare Pages now answers `/api/*` from the same origin as the page and
 * caches catalogue reads at the edge. The first request in a colo still reaches
 * Render; every reader after that gets the cached copy in milliseconds. A
 * cached copy is served stale while it refreshes in the background, and is
 * kept as a fallback when Render is down.
 *
 * Anonymous reads are cached once per URL. Signed-in reads carry per-viewer
 * `saved`/rating/entitlement fields, so they are cached under a key that
 * includes a SHA-256 of the presented bearer token — never the token itself.
 * Only catalogue paths are eligible for that private cache; everything under
 * `/admin`, `/auth`, `/me`, `/payments`, `/telegram`, `/certificates` and any
 * download path always goes straight to the API. PDFs are never cached.
 *
 * `_routes.json` limits this worker to `/api/*`; every other path stays a
 * static asset.
 */
const ORIGIN = "https://syncourse-api-wqif.onrender.com";

/**
 * Catalogue reads whose response changes only by viewer (saved flags, ratings,
 * access). These are safe to cache per bearer token for a short window; the
 * API still enforces every entitlement on the actual download/payment request.
 */
const VIEWER_CACHEABLE =
  /^\/api\/(?:home|courses|lecturers|organizations|categories|levels|search|resources|lists|promotions|features|recommendations|updates)(?:\/|$)/i;
const NEVER_VIEWER_CACHE = /\/(?:download|file|files|media|stream)(?:\/|$)/i;

const ANON_TTL = { freshMs: 60_000, storeSeconds: 86_400, clientSeconds: 30 };
const VIEWER_TTL = { freshMs: 20_000, storeSeconds: 300, clientSeconds: 10 };

/**
 * Requests currently in flight in this isolate, keyed by cache key. A
 * cold-start burst (ten home calls, or several readers at once) must not fan
 * out into ten identical Render requests: the instance is the bottleneck.
 */
const inflight = new Map();

export async function onRequest(context) {
  const { request, params } = context;
  const waitUntil = (promise) => {
    try {
      context.waitUntil(promise);
    } catch {
      /* no waitUntil in local preview: the promise still runs */
    }
  };

  const incoming = new URL(request.url);
  const rest = Array.isArray(params.path) ? params.path.join("/") : params.path || "";
  const target = new URL(`/api/${rest}`, ORIGIN);
  target.search = incoming.search;

  const method = request.method.toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const isPdf = /\/pdf$/i.test(target.pathname);
  const auth = request.headers.get("authorization");

  // A signed-in catalogue read gets its own short-lived entry. Anything else
  // that carries a token (admin, payments, downloads) must never be cached.
  const viewerKey =
    auth && isRead && VIEWER_CACHEABLE.test(target.pathname) && !NEVER_VIEWER_CACHE.test(target.pathname)
      ? await sha256(auth)
      : null;
  const cacheable = method === "GET" && !isPdf && (!auth || viewerKey !== null);
  const ttl = viewerKey ? VIEWER_TTL : ANON_TTL;

  const cache = caches.default;
  const cacheUrl = new URL(target.toString());
  // Never let a client choose its own cache key.
  cacheUrl.searchParams.delete("__syncourse_viewer");
  if (viewerKey) cacheUrl.searchParams.set("__syncourse_viewer", viewerKey);
  const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
  const isPrivate = Boolean(viewerKey);

  if (cacheable) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const cachedAt = Number(hit.headers.get("x-syncourse-cached-at") || 0);
      if (Date.now() - cachedAt < ttl.freshMs) return asClientResponse(hit, "hit", ttl, isPrivate);
      // Serve immediately, refresh in the background. This is the request that
      // makes repeat navigation feel instant even while Render is cold.
      waitUntil(refresh(cache, cacheKey, target, request, ttl));
      return asClientResponse(hit, "stale", ttl, isPrivate);
    }
  }

  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.delete("host");
  // Let the Worker negotiate (and transparently decode) compression itself;
  // forwarding the browser's list would leave us with bytes we cannot re-frame.
  upstreamHeaders.delete("accept-encoding");

  if (!cacheable) {
    try {
      const upstream = await fetch(target.toString(), {
        method,
        headers: upstreamHeaders,
        redirect: "manual",
        body: isRead ? undefined : request.body,
      });
      return withProxyHeader(upstream);
    } catch {
      return wakingResponse();
    }
  }

  const key = cacheKey.url;
  let job = inflight.get(key);
  if (!job) {
    job = load(target, upstreamHeaders, cache, cacheKey, ttl).finally(() => inflight.delete(key));
    inflight.set(key, job);
  }

  try {
    const loaded = await job;
    // A cookie-bearing or non-JSON read must reach the browser untouched.
    if (loaded.headers.get("x-syncourse-cache") === "bypass") {
      return withProxyHeader(loaded);
    }
    return asClientResponse(loaded, "miss", ttl, isPrivate);
  } catch {
    // The instance is cold or down. A copy left from an earlier visit is far
    // better than an error page, and the client keeps retrying anyway.
    const stale = await cache.match(cacheKey);
    if (stale) return asClientResponse(stale, "stale", ttl, isPrivate);
    return wakingResponse();
  }
}

/** Fetch a read, buffer it, and store it at the edge. */
async function load(target, headers, cache, cacheKey, ttl) {
  const upstream = await fetch(target.toString(), {
    method: "GET",
    headers,
    redirect: "manual",
  });
  // A 5xx means "the instance is cold or down": let the caller fall back to a
  // stale copy (or a retryable 503).
  if (upstream.status >= 500) throw new Error(`upstream ${upstream.status}`);

  const body = await upstream.arrayBuffer();
  const base = new Headers(upstream.headers);
  base.delete("content-encoding");
  base.delete("content-length");

  // A 4xx is the real answer — an unknown course must stay a 404 — so pass it
  // through unchanged and never cache it.
  if (!upstream.ok) {
    base.set("cache-control", "no-store");
    base.set("x-syncourse-cache", "bypass");
    return new Response(body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: base,
    });
  }

  const type = upstream.headers.get("content-type") || "";

  // Never store a response that depends on a cookie or is not JSON. Pass it
  // through untouched (including `Set-Cookie`) with no caching.
  const canStore = type.includes("application/json") && !upstream.headers.has("set-cookie");
  if (!canStore) {
    base.set("cache-control", "no-store");
    base.set("x-syncourse-cache", "bypass");
    return new Response(body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: base,
    });
  }

  const stored = cleanHeaders(upstream.headers);
  stored.set("cache-control", `public, max-age=${ttl.storeSeconds}`);
  stored.set("x-syncourse-cached-at", String(Date.now()));
  stored.set("x-syncourse-proxy", "pages");
  stored.set("x-syncourse-cache", "miss");

  try {
    // `cache.put` consumes the body it is given, so hand it its own response.
    await cache.put(cacheKey, new Response(body, { status: 200, headers: stored }));
  } catch {
    // A colo may refuse to store (header limits, quota). Serving the fresh
    // response is still correct; the next request simply misses again.
  }
  return new Response(body, { status: 200, headers: stored });
}

/** Background revalidation for a stale hit. */
async function refresh(cache, cacheKey, target, request, ttl) {
  try {
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("accept-encoding");
    await load(target, headers, cache, cacheKey, ttl);
  } catch {
    // Keep the stale copy; the next request tries again.
  }
}

function cleanHeaders(input) {
  const headers = new Headers(input);
  headers.delete("set-cookie");
  headers.delete("vary");
  // `fetch` decodes the body, so the original encoding/length no longer apply.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return headers;
}

/** Turn a cached/fresh response into the short-lived copy the browser sees. */
function asClientResponse(source, state, ttl, isPrivate) {
  const headers = new Headers(source.headers);
  headers.delete("x-syncourse-cached-at");
  headers.set("x-syncourse-proxy", "pages");
  headers.set("x-syncourse-cache", state);
  // Signed-in responses are private to one viewer, so no shared browser cache.
  headers.set(
    "cache-control",
    `${isPrivate ? "private" : "public"}, max-age=${ttl.clientSeconds}, stale-while-revalidate=${
      isPrivate ? 60 : 120
    }`,
  );
  return new Response(source.body, { status: 200, statusText: "OK", headers });
}

function withProxyHeader(response) {
  const headers = new Headers(response.headers);
  headers.delete("x-syncourse-cache");
  headers.set("x-syncourse-proxy", "pages");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function wakingResponse() {
  return new Response(
    JSON.stringify({
      statusCode: 503,
      message: "The server is waking up. This request was retried automatically.",
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "retry-after": "2",
        "x-syncourse-proxy": "pages",
      },
    },
  );
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
