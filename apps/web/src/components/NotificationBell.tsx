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
 */
export default function NotificationBell({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const { token, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [feed, setFeed] = useState<Feed>({ unread: 0, notifications: [] });
  const [loading, setLoading] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    load();
    setLoading(false);
    const onClick = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open, load]);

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

      {open && (
        <div
          className="dark-panel"
          style={{
            position: "absolute",
            right: 0,
            top: "calc(100% + 8px)",
            width: 320,
            maxWidth: "86vw",
            zIndex: 70,
            boxShadow: "0 18px 50px -18px #000",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "10px 12px",
              borderBottom: "1px solid hsl(var(--border))",
            }}
          >
            <strong style={{ fontSize: 12.5 }}>Notifications</strong>
            {feed.unread > 0 && (
              <button type="button" className="btn ghost btn--sm" onClick={() => void markAll()}>
                <CheckCheck size={12} /> Read all
              </button>
            )}
          </div>
          <div style={{ maxHeight: 360, overflowY: "auto" }}>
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
            style={{ display: "block", padding: "9px 12px", fontSize: 11.5, borderTop: "1px solid hsl(var(--border))" }}
          >
            What&apos;s new →
          </Link>
        </div>
      )}
    </div>
  );
}
