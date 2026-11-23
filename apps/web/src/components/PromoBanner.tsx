"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, X } from "lucide-react";
import { get, post } from "@/lib/api";
import { CoverImage } from "@/components/CoverImage";
import type { Promotion } from "@/lib/types";

const KEY = (id: string) => `syncourse:promo:${id}`;

function seenRecently(promo: Promotion): boolean {
  if (!promo.frequencyHours) return false;
  try {
    const at = Number(localStorage.getItem(KEY(promo.id)) ?? 0);
    return at > 0 && Date.now() - at < promo.frequencyHours * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

function remember(promo: Promotion) {
  try {
    localStorage.setItem(KEY(promo.id), String(Date.now()));
  } catch {
    // Private mode: the cap simply does not apply.
  }
}

/**
 * A house promotion or an in-house ad.
 *
 * There is no third-party network and no tracking pixel: the row comes from
 * Syncourse's own API, the view counter is a single POST to our own server, and
 * the browser remembers the frequency cap locally. `kind=ad` is labelled "Ad"
 * so a reader always knows which is which.
 */
export default function PromoBanner({ placement = "home" }: { placement?: string }) {
  const [promo, setPromo] = useState<Promotion | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    get<Promotion[]>(`/promotions?placement=${encodeURIComponent(placement)}`)
      .then((rows) => {
        if (cancelled) return;
        const next = rows.find((p) => !seenRecently(p)) ?? null;
        if (!next) return;
        setPromo(next);
        remember(next);
        void post(`/promotions/${next.id}/view`).catch(() => undefined);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [placement]);

  if (!promo || hidden) return null;

  const href = promo.linkUrl && /^(https?:\/\/|\/)/i.test(promo.linkUrl) ? promo.linkUrl : null;
  const external = Boolean(href && href.startsWith("http"));
  const body = (
    <>
      {promo.imageUrl && (
        <span style={{ flexShrink: 0, width: 74, height: 74, borderRadius: 10, overflow: "hidden", display: "block" }}>
          <CoverImage src={promo.imageUrl} transform={{ width: 148, height: 148 }} className="h-full w-full object-cover" />
        </span>
      )}
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="badge" style={{ fontSize: 9.5 }}>
            {promo.kind === "ad" ? "Ad" : "Promotion"}
          </span>
          <strong style={{ fontSize: 13.5 }}>{promo.title}</strong>
        </span>
        {promo.body && (
          <span className="muted" style={{ display: "block", fontSize: 12, lineHeight: 1.5, marginTop: 4 }}>
            {promo.body}
          </span>
        )}
        {promo.ctaLabel && (
          <span className="rating" style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12, marginTop: 6, fontWeight: 600 }}>
            {promo.ctaLabel} {external ? <ExternalLink size={11} /> : null}
          </span>
        )}
      </span>
    </>
  );

  const onClick = () => {
    void post(`/promotions/${promo.id}/click`).catch(() => undefined);
  };

  return (
    <div className="dark-panel dark-panel--pad" style={{ display: "flex", gap: 12, alignItems: "center", position: "relative", marginBottom: 16 }}>
      {href ? (
        external ? (
          <a href={href} target="_blank" rel="noreferrer" onClick={onClick} style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, color: "inherit", textDecoration: "none" }}>
            {body}
          </a>
        ) : (
          <Link href={href} onClick={onClick} style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, color: "inherit", textDecoration: "none" }}>
            {body}
          </Link>
        )
      ) : (
        <div style={{ display: "flex", gap: 12, alignItems: "center", flex: 1 }}>{body}</div>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => setHidden(true)}
        style={{ flexShrink: 0 }}
      >
        <X size={14} />
      </button>
    </div>
  );
}
