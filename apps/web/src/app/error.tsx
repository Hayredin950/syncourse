"use client";

import { useEffect } from "react";

/**
 * Root client error boundary. When a page throws (e.g. a transient glitch right
 * after navigation), Next.js would otherwise show a bare "This page couldn't
 * load" screen. This keeps the brand and gives the visitor one-tap recovery.
 */
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error("syncourse error boundary caught:", error);
  }, [error]);

  return (
    <main className="page">
      <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center", maxWidth: 480, margin: "12vh auto" }}>
        <div style={{ fontSize: 40, marginBottom: 8 }}>⚠️</div>
        <h2 style={{ marginBottom: 8 }}>Something went wrong</h2>
        <p className="muted" style={{ margin: "0 0 20px" }}>
          A hiccup just happened. Your account is safe — try the page again, or head back home.
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
          <button className="btn primary" onClick={() => reset()}>
            Try again
          </button>
          <a className="btn ghost" href="/">
            Go home
          </a>
        </div>
      </div>
    </main>
  );
}