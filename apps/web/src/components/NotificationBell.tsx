"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, CheckCheck, Inbox } from "lucide-react";
import { get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { AppNotification } from "@/lib/types";

interface Feed {
  unread: number;
  notifications: AppNotification[];
}

interface PanelBox {
  top: number;
  right: number;
  width: number;
  maxHeight: number;
}

function when(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * In-app notification bell.
 *
 * The API module already stored rows for reminders and system messages; there
 * was simply no way to see them. This is the one reader for both the desktop
 * bar and the phone header, so an unread count cannot disagree between them.
 *
 * The panel is positioned from the button's measured rect rather than by CSS
 * `top: 100%`: in the phone header the bell sits near the top-right corner, and
 * an absolutely-positioned 320px panel ran off the right edge and below the
 * viewport. Measured `fixed` placement keeps every edge inside the screen and
 * gives the list whatever height is actually left, so nothing is clipped.
 */
export default function NotificationBell({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const { token, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<Feed>({ unread: 0, notifications: [] });
  const [loading, setLoading] = useState(false);
  const [box, setBox] = useState<PanelBox | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const load = useCallback(() => {
    if (!token) return;
    get<Feed>("/notifications")
      .then(setFeed)
      .catch(() => undefined);
  }, [token]);

  useEffect(() => {
    if (!token || !user) {
      setFeed({ unread: 0, notifications: [] });
      return;
    }
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [token, user, load]);

  /**
   * Anchor the panel to the bell and keep it on screen. `right` is measured
   * from the viewport, so the panel's right edge lines up with the button's
   * right edge while `maxWidth` guarantees an 8px gutter on narrow phones.
   */
  const place = useCallback(() => {
    const el = button.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const margin = 8;
    const width = Math.min(340, vw - margin * 2);
    const right = Math.max(margin, Math.min(vw - r.right, vw - width - margin));
    // Never start lower than the button, and always leave a usable strip of
    // feed above the bottom edge of the screen.
    const top = Math.min(r.bottom + 8, Math.max(margin, vh - 180));
    setBox({ top, right, width, maxHeight: Math.max(160, vh - top - margin) });
  }, []);

  useEffect(() => {
    if (!open) {
      setBox(null);
      return;
    }
    setLoading(true);
    load();
    setLoading(false);
    place();
    const onClick = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const reposition = () => place();
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", reposition);
    // Capture phase catches the page scroller as well as inner panes.
    window.addEventListener("scroll", reposition, true);
    window.visualViewport?.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      window.visualViewport?.removeEventListener("resize", reposition);
    };
  }, [open, load, place]);

  useEffect(() => setOpen(false), [pathname]);

  if (!user) return null;

  const markAll = async () => {
    setFeed((f) => ({ unread: 0, notifications: f.notifications.map((n) => ({ ...n, read: true })) }));
    await post("/notifications/read").catch(() => undefined);
  };

  const openOne = async (n: AppNotification) => {
    setFeed((f) => ({
      unread: Math.max(0, f.unread - (n.read ? 0 : 1)),
      notifications: f.notifications.map((x) => (x.id === n.id ? { ...x, read: true } : x)),
    }));
    setOpen(false);
    await post(`/notifications/read/${n.id}`).catch(() => undefined);
    router.push(n.deepLink && n.deepLink.startsWith("/") ? n.deepLink : "/me");
  };

  return (
    <div className="notif-wrap" ref={wrap} style={{ position: "relative" }}>
      <button
        ref={button}
        type="button"
        className={compact ? "icon-btn" : `nav-pill ${open ? "active" : ""}`}
        aria-label={`Notifications${feed.unread ? ` (${feed.unread} unread)` : ""}`}
        title="Notifications"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Bell size={compact ? 19 : 18} strokeWidth={1.8} />
        {!compact && <span className="nav-label">Alerts</span>}
        {feed.unread > 0 && (
          <span
            aria-hidden
            style={{
              position: "absolute",
              top: compact ? 2 : -2,
              right: compact ? 2 : -2,
              minWidth: 15,
              height: 15,
              padding: "0 4px",
              borderRadius: 999,
              background: "hsl(var(--primary))",
              color: "hsl(var(--primary-foreground))",
              fontSize: 9.5,
              fontWeight: 800,
              lineHeight: "15px",
              textAlign: "center",
            }}
          >
            {feed.unread > 9 ? "9+" : feed.unread}
          </span>
        )}
      </button>

      {open && box && (
        <div
          className="dark-panel"
          style={{
            position: "fixed",
            top: box.top,
            right: box.right,
            width: box.width,
            maxHeight: box.maxHeight,
            display: "flex",
            flexDirection: "column",
            zIndex: 90,
            boxShadow: "0 18px 50px -18px #000",
            overflow: "hidden",
            paddingBottom: "env(safe-area-inset-bottom, 0px)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "10px 12px",
              borderBottom: "1px solid hsl(var(--border))",
              flexShrink: 0,
            }}
          >
            <strong style={{ fontSize: 12.5 }}>Notifications</strong>
            {feed.unread > 0 && (
              <button type="button" className="btn ghost btn--sm" onClick={() => void markAll()}>
                <CheckCheck size={12} /> Read all
              </button>
            )}
          </div>
          <div style={{ flex: "1 1 auto", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" }}>
            {loading && feed.notifications.length === 0 ? (
              <p className="muted" style={{ padding: 14, fontSize: 12 }}>
                Loading…
              </p>
            ) : feed.notifications.length === 0 ? (
              <div style={{ padding: 22, textAlign: "center" }}>
                <Inbox size={22} className="muted" />
                <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
                  Nothing yet. Replies, new courses and Premium reminders land here.
                </p>
              </div>
            ) : (
              feed.notifications.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => void openOne(n)}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 12px",
                    border: 0,
                    borderBottom: "1px solid hsl(var(--border) / .6)",
                    background: n.read ? "transparent" : "hsl(var(--primary) / .06)",
                    color: "inherit",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", gap: 6, alignItems: "baseline", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12.5, fontWeight: n.read ? 500 : 700 }}>{n.title}</span>
                    <span className="muted" style={{ fontSize: 10.5, flexShrink: 0 }}>
                      {when(n.createdAt)}
                    </span>
                  </div>
                  <p className="muted" style={{ fontSize: 11.5, margin: "3px 0 0", lineHeight: 1.45 }}>
                    {n.body}
                  </p>
                </button>
              ))
            )}
          </div>
          <Link
            href="/updates"
            onClick={() => setOpen(false)}
            style={{
              display: "block",
              padding: "9px 12px",
              fontSize: 11.5,
              borderTop: "1px solid hsl(var(--border))",
              flexShrink: 0,
            }}
          >
            What&apos;s new →
          </Link>
        </div>
      )}
    </div>
  );
}
