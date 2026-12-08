const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

/**
 * A free Render service sleeps when idle and spends up to a minute booting.
 * During that window its proxy answers 502/503 or the socket drops, so a
 * single `fetch` turned one cold start into a dead page until the reader did a
 * hard reload — on a phone there is no hard reload at all. Reads are
 * idempotent, so retry them briefly while the instance wakes. Writes are
 * deliberately not retried: a retried payment must never charge twice.
 */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
/** Six attempts, ~25 s of backoff in total, then the page shows its retry UI. */
const RETRY_DELAYS_MS = [700, 1_500, 3_000, 6_000, 10_000];
/** One attempt never hangs forever; a booting instance answers/aborts sooner. */
const READ_TIMEOUT_MS = 30_000;

export function apiUrl(): string {
  return API_URL;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelay(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] + Math.random() * 250;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("syncourse_token");
}

export function setToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem("syncourse_token", token);
  else localStorage.removeItem("syncourse_token");
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const method = (options.method ?? "GET").toUpperCase();
  const retryable = method === "GET" || method === "HEAD";

  let res: Response | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; ; attempt += 1) {
    const timeout = retryable ? AbortSignal.timeout(READ_TIMEOUT_MS) : null;
    // Keep the caller's own abort working (auth, uploads) while also capping a
    // single read so a socket that never answers cannot wedge the page.
    const signal =
      timeout && options.signal
        ? AbortSignal.any([options.signal, timeout])
        : (options.signal ?? timeout ?? undefined);
    try {
      res = await fetch(`${API_URL}/api${path}`, { ...options, method, headers, signal });
      if (!retryable || !RETRYABLE_STATUS.has(res.status) || attempt >= RETRY_DELAYS_MS.length) {
        break;
      }
      // Drain the failed body so the connection can be reused.
      try {
        await res.body?.cancel();
      } catch {
        /* already consumed */
      }
    } catch (err) {
      lastError = err;
      const callerAborted = options.signal?.aborted === true;
      if (!retryable || callerAborted || attempt >= RETRY_DELAYS_MS.length) {
        throw err;
      }
    }
    await sleep(retryDelay(attempt));
  }
  if (!res) throw lastError ?? new Error("The server did not answer");

  const text = await res.text();
  // A proxy or a hosting error page is HTML, not JSON. Parsing it blindly
  // turned a 502 into "Unexpected token '<'" instead of the real status.
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) throw new ApiError(res.status, "The server returned an unreadable response");
    }
  }
  // An expired/revoked token used to leave every page on "Something went wrong
  // (401)" with no way forward. If we sent a token and the server rejected it,
  // the session is over: drop it and send the reader to sign in, keeping the
  // current page as the return target. Login failures never reach this branch
  // because they carry no token.
  if (res.status === 401 && token && typeof window !== "undefined") {
    setToken(null);
    const here = window.location.pathname + window.location.search;
    if (!here.startsWith("/auth")) {
      window.location.assign(`/auth?next=${encodeURIComponent(here)}`);
    }
  }
  if (!res.ok) {
    const message =
      data?.message && typeof data.message === "string"
        ? data.message
        : Array.isArray(data?.message)
          ? data.message.join(", ")
          : `Something went wrong (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

// convenience helpers
export const get = <T>(path: string) => api<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
export const patch = <T>(path: string, body?: unknown) =>
  api<T>(path, { method: "PATCH", body: body ? JSON.stringify(body) : undefined });
export const del = <T>(path: string) => api<T>(path, { method: "DELETE" });
