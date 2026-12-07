"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@/lib/useToast";
import { tabKeyDown } from "@/lib/tabKeys";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Award,
  BarChart3,
  BookOpen,
  Bookmark,
  Check,
  ChevronRight,
  CreditCard,
  Download,
  FileText,
  Gift,
  Heart,
  Layers,
  Library,
  LogOut,
  Mail,
  MessageCircle,
  Play,
  Save,
  Settings,
  Share2,
  ShieldCheck,
  Smartphone,
  UserRound,
  Wrench,
  Zap,
} from "lucide-react";
import { apiUrl, del, get, getToken, patch, post } from "@/lib/api";
import type { TelegramLinkStatus, UserProfile, UserStats } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import Modal from "@/components/Modal";
import { CoverImage } from "@/components/CoverImage";
import { MobileHeader } from "@/components/Nav";
import { SkCards, SkEntityPage } from "@/components/Skeleton";
import { LoadError } from "@/components/LoadError";
import { Toast } from "@/components/Toast";

type Tab = "library" | "stats" | "subscription" | "settings";

interface CertificateRow {
  serial: string;
  issuedAt: string;
  courseTitle: string;
  courseSlug: string;
  thumbnailUrl: string | null;
  verifyUrl: string;
}

interface ReceiptRow {
  id: string;
  planName: string;
  amount: number;
  currency: string;
  method: string;
  periodStart: string | null;
  periodEnd: string | null;
  reference: string | null;
  createdAt: string;
  number: string;
}

interface Perks {
  premiumActive: boolean;
  planExpiresAt: string | null;
  telegramRoomUrl: string | null;
  supportEmail: string | null;
  aiQuota: { free: number; premium: number };
  perks: { id: string; label: string; detail: string }[];
}

interface PlanQuote {
  planId: string;
  kind: "new" | "upgrade" | "blocked";
  amountEtb: number;
  creditEtb: number;
  targetExpiry: string | null;
  blockedReason: string | null;
}

interface PlanStatus {
  active: { planId: string; planName: string; expiresAt: string } | null;
  quotes: PlanQuote[];
}

const PLAN_LABEL: Record<string, string> = {
  "1m": "1 Month",
  "3m": "3 Months",
  "6m": "6 Months",
};

/* ---------------- small chart/panel helpers ---------------- */

function BarList({ rows, max }: { rows: { label: string; count: number }[]; max: number }) {
  if (rows.length === 0) {
    return <div className="muted" style={{ fontSize: 12, padding: "14px 0", textAlign: "center" }}>Fills in as you learn — nothing here yet.</div>;
  }
  return (
    <div className="bar-list">
      {rows.map((r) => (
        <div className="bar-row" key={r.label}>
          <span className="bar-label">{r.label}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${Math.max((r.count / Math.max(max, 1)) * 100, 3)}%` }} />
          </div>
          <span className="bar-count">{r.count}</span>
        </div>
      ))}
    </div>
  );
}

function MonthBars({ data }: { data: { month: string; count: number }[] }) {
  const max = Math.max(...data.map((d) => d.count), 1);
  return (
    <div className="month-bars">
      {data.map((d) => {
        // Month keys arrive as `2026-11`; weekday keys as `Mon`. The old
        // `slice(5)` turned every weekday label into an empty string, so the
        // "Your week" chart had bars with no days under them.
        const label = d.month.length > 3 ? d.month.slice(5) : d.month;
        return (
          <div className="mb-col" key={d.month} title={`${d.month}: ${d.count}`}>
            <div
              className={`mb-bar ${d.count === 0 ? "empty" : ""}`}
              style={{ height: `${Math.max((d.count / max) * 100, d.count > 0 ? 6 : 2)}%` }}
            />
            <span className="mb-label">{label}</span>
          </div>
        );
      })}
    </div>
  );
}

function Ring({ pct, label }: { pct: number; label: string }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring">
      <div className="ring-svg">
        <svg width="84" height="84">
          <circle cx="42" cy="42" r={r} fill="none" stroke="hsl(var(--border))" strokeWidth="7" />
          <circle
            cx="42" cy="42" r={r} fill="none"
            stroke="hsl(var(--accent))" strokeWidth="7" strokeLinecap="round"
            strokeDasharray={`${(pct / 100) * c} ${c}`}
          />
        </svg>
        <span className="ring-pct">{pct}%</span>
      </div>
      <h4>{label}</h4>
    </div>
  );
}

function PctBars({ rows }: { rows: { label: string; count: number; pct: number }[] }) {
  if (rows.length === 0) {
    return <div className="muted" style={{ fontSize: 12, padding: "14px 0", textAlign: "center" }}>Fills in as you learn — nothing here yet.</div>;
  }
  return (
    <div className="bar-list">
      {rows.map((r) => (
        <div className="bar-row" key={r.label}>
          <span className="bar-label">{r.label}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${r.pct}%` }} />
          </div>
          <span className="bar-count">{r.pct}%</span>
        </div>
      ))}
    </div>
  );
}

/* ---------------- main page ---------------- */

export default function MePage() {
  const { user, token, loading, isPremium, logout, refresh } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("library");
  const [stats, setStats] = useState<UserStats | null>(null);
  /* The Stats tab renders its skeleton whenever `stats` is null, so a failed
     request used to shimmer there for as long as the tab stayed open. */
  const [statsFailed, setStatsFailed] = useState(false);
  const [tgLink, setTgLink] = useState<TelegramLinkStatus | null>(null);
  const [tgWaiting, setTgWaiting] = useState(false);
  const [tgBusy, setTgBusy] = useState(false);
  const { toast, setToast } = useToast();
  const [saving, setSaving] = useState(false);

  // edit-profile modal state
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editUsername, setEditUsername] = useState("");
  const [editGender, setEditGender] = useState("");
  const [editAvatar, setEditAvatar] = useState("");
  const [uploading, setUploading] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // study profile modal (year/department/university)
  const [studyOpen, setStudyOpen] = useState(false);
  const [studyYear, setStudyYear] = useState("0");
  const [studyDept, setStudyDept] = useState("");
  const [studyUni, setStudyUni] = useState("");
  const [studyBusy, setStudyBusy] = useState(false);

  // interests modal — the same topic slugs onboarding saves, editable later
  const [interestsOpen, setInterestsOpen] = useState(false);
  const [interestOptions, setInterestOptions] = useState<{ slug: string; name: string }[]>([]);
  const [interestPicked, setInterestPicked] = useState<string[]>([]);
  const [interestsBusy, setInterestsBusy] = useState(false);

  // change-password modal
  const [pwOpen, setPwOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");

  // certificates, receipts and Premium perks (loaded with the tab)
  const [certs, setCerts] = useState<CertificateRow[] | null>(null);
  const [receipts, setReceipts] = useState<ReceiptRow[] | null>(null);
  const [perks, setPerks] = useState<Perks | null>(null);
  const [planStatus, setPlanStatus] = useState<PlanStatus | null>(null);
  const [gift, setGift] = useState("");
  const [redeeming, setRedeeming] = useState(false);

  useEffect(() => {
    if (!loading && !token) router.push("/auth?next=/me");
  }, [loading, token, router]);

  // The bot's "Connect Telegram" button lands here; open the settings tab so
  // the card is visible instead of hidden behind the library tab.
  useEffect(() => {
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("connect") === "telegram") {
      setTab("settings");
    }
  }, []);

  const loadStats = useCallback(() => {
    setStatsFailed(false);
    get<UserStats>("/users/me/stats")
      .then(setStats)
      .catch(() => setStatsFailed(true));
  }, []);

  const loadTelegram = useCallback(async () => {
    try {
      setTgLink(await get<TelegramLinkStatus>("/telegram/link"));
    } catch {
      /* the card stays in its loading state; the rest of the page works */
    }
  }, []);

  useEffect(() => {
    if (token && tab === "stats" && !stats && !statsFailed) loadStats();
  }, [token, tab, stats, statsFailed, loadStats]);

  // The connect card reads the numeric link state, then polls for a short
  // while after the button is tapped: the deep link opens Telegram, the bot
  // binds the account, and the page flips to "Connected" without a reload.
  useEffect(() => {
    if (token) void loadTelegram();
  }, [token, loadTelegram]);

  useEffect(() => {
    if (!tgWaiting || !token) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      if (Date.now() - started > 3 * 60 * 1000) {
        setTgWaiting(false);
        window.clearInterval(id);
        return;
      }
      void get<TelegramLinkStatus>("/telegram/link")
        .then((next) => {
          setTgLink(next);
          if (next.linked) {
            setTgWaiting(false);
            window.clearInterval(id);
            setToast("Telegram connected — bot downloads are unlocked");
            void refresh();
          }
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(id);
  }, [tgWaiting, token, refresh, setToast]);

  useEffect(() => {
    if (!token || tab !== "subscription") return;
    get<CertificateRow[]>("/certificates/me").then(setCerts).catch(() => setCerts([]));
    get<ReceiptRow[]>("/payments/receipts").then(setReceipts).catch(() => setReceipts([]));
    get<Perks>("/payments/perks").then(setPerks).catch(() => undefined);
    // Which longer plan, if any, the current pass can move up to. The quote
    // already carries the credit for the unused part of the live pass.
    get<PlanStatus>("/payments/plan-status").then(setPlanStatus).catch(() => undefined);
  }, [token, tab]);

  if (loading) {
    return (
      <main className="page">
        <SkEntityPage label="Loading your profile" rows={3} />
      </main>
    );
  }
  if (!token) return null;
  // A token without a profile means the /users/me request failed (a dropped
  // connection, a 5xx). Returning null here left the whole page blank with no
  // explanation; offer the retry instead.
  if (!user) {
    return (
      <main className="page">
        <LoadError
          title="We couldn't load your profile"
          body="You are still signed in — the connection dropped on the way to our servers."
          onRetry={() => void refresh()}
        />
      </main>
    );
  }

  const upgradeQuote = planStatus?.quotes.find((q) => q.kind === "upgrade") ?? null;
  const activePlanName = planStatus?.active?.planName ?? null;

  const onShareProfile = () => {
    if (navigator.share) {
      void navigator.share({ title: `${user?.name} on Syncourse`, url: window.location.href });
    } else {
      void navigator.clipboard?.writeText(window.location.href);
      setToast("Profile link copied");
    }
  };

  const openEdit = () => {
    setEditName(user.name);
    setEditUsername(user.username ?? "");
    setEditGender(user.gender ?? "");
    setEditAvatar(user.avatarUrl ?? "");
    setEditing(true);
  };

  const uploadAvatar = async (file: File) => {
    setUploading(true);
    try {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = async () => {
        try {
          const r = await post<{ url: string }>("/images/upload", { dataUrl: reader.result });
          setEditAvatar(r.url);
          setToast("Image uploaded");
        } catch (e: any) {
          setToast(e.message ?? "Upload failed");
        } finally {
          setUploading(false);
        }
      };
    } catch {
      setUploading(false);
    }
  };

  const saveProfile = async () => {
    setSaving(true);
    try {
      await patch("/users/me", {
        name: editName.trim() || undefined,
        username: editUsername.trim().replace(/^@/, "") || undefined,
        gender: editGender.trim() || null,
        avatarUrl: editAvatar.trim() || undefined,
      });
      setEditing(false);
      setToast("Profile updated");
      await refresh();
    } catch (e: any) {
      setToast(e.message ?? "Could not save profile");
    } finally {
      setSaving(false);
    }
  };

  const saveSettings = async (patchBody: Record<string, unknown>) => {
    try {
      await patch("/users/me", patchBody);
      setToast("Saved");
      await refresh();
    } catch (e: any) {
      setToast(e.message ?? "Could not save");
    }
  };

  const toggleAutoplay = () => {
    const next = !(user.settings?.autoplayNext ?? false);
    void saveSettings({ settings: { ...(user.settings ?? {}), autoplayNext: next } });
  };

  const setPrivacy = (key: string, value: string) => {
    void saveSettings({ privacy: { ...(user.privacy ?? {}), [key]: value } });
  };

  const connectTelegram = async () => {
    // Mint on the tap, never on the poll: a new token invalidates the previous
    // unused one, so generating it while waiting would break the link already
    // open in Telegram.
    setTgBusy(true);
    try {
      const minted = await post<{ link: string; expiresInMinutes: number }>("/telegram/link");
      window.open(minted.link, "_blank", "noopener,noreferrer");
      setTgWaiting(true);
    } catch (e: any) {
      setToast(e.message);
    } finally {
      setTgBusy(false);
    }
  };

  const disconnectTelegram = async () => {
    setTgBusy(true);
    try {
      await del("/telegram/link");
      setTgLink((prev) => (prev ? { ...prev, linked: false, telegramId: null, username: null } : prev));
      setToast("Telegram disconnected — bot downloads are paused for that account");
      await refresh();
    } catch (e: any) {
      setToast(e.message);
    } finally {
      setTgBusy(false);
    }
  };

  const openStudy = () => {
    setStudyYear(String(user?.yearOfStudy ?? 0));
    setStudyDept(user?.department ?? "");
    setStudyUni(user?.university ?? "");
    setStudyOpen(true);
  };

  const saveStudy = async () => {
    setStudyBusy(true);
    try {
      await patch("/users/me", {
        yearOfStudy: Number(studyYear) || 0,
        department: studyDept.trim(),
        university: studyUni.trim(),
      });
      await refresh();
      setStudyOpen(false);
      setToast("Study profile saved — your year shelf will use it");
    } catch (e: any) {
      setToast(e.message);
    } finally {
      setStudyBusy(false);
    }
  };

  const openInterests = async () => {
    setInterestPicked(user?.interests ?? []);
    setInterestsOpen(true);
    if (interestOptions.length === 0) {
      try {
        const rows = await get<{ slug: string; name: string }[]>("/categories");
        setInterestOptions(rows.map((c) => ({ slug: c.slug, name: c.name })));
      } catch {
        setInterestOptions([]);
      }
    }
  };

  const toggleInterest = (slug: string) =>
    setInterestPicked((current) =>
      current.includes(slug)
        ? current.filter((s) => s !== slug)
        : current.length >= 8
          ? current
          : [...current, slug],
    );

  const saveInterests = async () => {
    setInterestsBusy(true);
    try {
      await patch("/users/me", { interests: interestPicked });
      await refresh();
      setInterestsOpen(false);
      setToast("Interests saved — the home shelves will use them");
    } catch (e: any) {
      setToast(e.message);
    } finally {
      setInterestsBusy(false);
    }
  };

  const unlinkGithub = async () => {
    try {
      await post("/users/me/unlink-github");
      setToast("GitHub unlinked");
      await refresh();
    } catch (e: any) {
      setToast(e.message);
    }
  };

  const unlinkGoogle = async () => {
    try {
      await post("/users/me/unlink-google");
      setToast("Google unlinked");
      await refresh();
    } catch (e: any) {
      setToast(e.message);
    }
  };

  const changePassword = async () => {
    try {
      await post("/users/me/change-password", { currentPassword: pwCurrent, newPassword: pwNew });
      setPwOpen(false);
      setPwCurrent("");
      setPwNew("");
      setToast("Password updated");
      await refresh();
    } catch (e: any) {
      setToast(e.message ?? "Could not change password");
    }
  };

  const downloadReceipt = async (r: ReceiptRow) => {
    try {
      const token = getToken();
      const res = await fetch(`${apiUrl()}/api/payments/receipts/${r.id}/pdf`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Could not build the receipt");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${r.number}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not download the receipt");
    }
  };

  const redeemCode = async () => {
    const code = gift.trim();
    if (!code) return;
    setRedeeming(true);
    try {
      const r = await post<{ redeemed: boolean; already: boolean; planExpiresAt: string }>("/payments/redeem", { code });
      setGift("");
      setToast(r.already ? "That code is already on this account" : "Gift code applied — Premium extended");
      await refresh();
      if (token) {
        get<Perks>("/payments/perks").then(setPerks).catch(() => undefined);
      }
    } catch (e) {
      setToast(e instanceof Error ? e.message : "That code could not be redeemed");
    } finally {
      setRedeeming(false);
    }
  };

  const statsGrid: [string, number][] = [
    ["DOWNLOADED", user.stats.downloaded],
    ["SAVED", user.stats.saved],
    ["LIKED", user.stats.liked],
    ["LISTS", user.stats.lists],
    ["REVIEWS", user.stats.reviews],
  ];

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "library", label: "Library", icon: <Library size={14} /> },
    { id: "stats", label: "Stats", icon: <BarChart3 size={14} /> },
    { id: "subscription", label: "Subscription", icon: <CreditCard size={14} /> },
    { id: "settings", label: "Settings", icon: <Settings size={14} /> },
  ];
  const tabValues = tabs.map((t) => t.id);

  const privacyDefaults: { key: string; label: string; desc: string }[] = [
    { key: "downloadHistory", label: "Download history", desc: "Courses you've downloaded, on your public page and in the activity feed" },
    { key: "reviews", label: "Reviews", desc: "Ratings and written reviews, on your public page and in the activity feed" },
    { key: "watchlist", label: "Saved", desc: "Courses you've saved, on your public page and in the activity feed" },
    { key: "likes", label: "Likes", desc: "Courses you've liked, on your public page and in the activity feed" },
  ];

  return (
    <main className="page me-page">
      <MobileHeader title="Me" />

      {/* profile card — a smoky amber cover with the identity sitting on its
          lower edge, exactly the shape phono uses for YOUR PHONOFILM. */}
      <div className="profile-card">
        <div className="profile-cover">
          <span className="profile-kicker">Your Syncourse</span>
          <div className="profile-actions">
            <button className="profile-action" onClick={openEdit} title="Edit profile" aria-label="Edit profile">
              <Settings size={14} /> Edit
            </button>
            <button className="profile-action" onClick={onShareProfile} title="Share profile" aria-label="Share profile">
              <Share2 size={14} /> Share
            </button>
            {/* The privacy switches below are only meaningful if the reader can
                see the page they control. This is the exact view others get. */}
            {user.username && (
              <Link
                href={`/u/${user.username}`}
                className="profile-action"
                title="See your public page"
                aria-label="See your public page"
              >
                <UserRound size={14} /> Public page
              </Link>
            )}
            {/* The console used to be a rail at the foot of Settings — behind a
                tab, below privacy switches, four screens down on a phone. It is
                the thing staff open most, so it sits with the other identity
                actions instead. */}
            {user.isStaff && (
              <Link href="/admin" className="profile-action" title="Admin console" aria-label="Admin console">
                <Wrench size={14} /> Admin
              </Link>
            )}
            {/* Sign out belongs here on every width, not just a phone: the top
                bar carries the Me menu on a desktop, but the only other copy was
                at the foot of Settings, behind a tab that scrolls off a 360px
                screen. One place, always reachable. */}
            <button
              className="profile-action profile-action--danger"
              title="Sign out"
              aria-label="Sign out"
              onClick={() => {
                logout();
                router.push("/");
              }}
            >
              <LogOut size={14} /> Sign out
            </button>
          </div>
        </div>
        <div className="profile-head">
          <div className="profile-row">
            <div className="avatar">
              {/* Initial always, photo over it — see CoverImage. */}
              {(user.name || "?").charAt(0).toUpperCase()}
              <CoverImage src={user.avatarUrl} eager />
            </div>
            <div className="profile-id">
              <h1 className="display">
                {user.name} {user.isVerified && <Check size={16} className="rating" style={{ display: "inline" }} />}
              </h1>
              <p className="profile-meta">
                <span>@{user.username}</span>
                <span className="profile-meta__sep" aria-hidden>·</span>
                <span className="profile-meta__joined">Member since {formatDate(user.memberSince)}</span>
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* stat grid */}
      <div className="stats">
        {statsGrid.map(([label, value]) => (
          <div className="stat" key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>

      {/* phonofilm-style tabs (pill container) */}
      <div className="profile-tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            className={`tab ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
            onKeyDown={tabKeyDown(tabValues, tab, setTab)}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {/* ============ LIBRARY ============ */}
      {tab === "library" && (
        <>
          <div className="rail">
            <div className="section-head"><h2>Your library</h2></div>
            <div className="dark-panel dark-panel--rows">
              <Link href="/my-learning" className="lesson">
                <span className="icon-badge icon-badge--amber"><BookOpen size={15} /></span>
                <span className="lesson__main">
                  <span className="lesson__title">My Library</span>
                  <span className="lesson__sub">Everything you&apos;ve saved and downloaded</span>
                </span>
                <ChevronRight size={16} className="row-chevron" />
              </Link>
              <Link href="/certificates" className="lesson">
                <span className="icon-badge icon-badge--purple"><Award size={15} /></span>
                <span className="lesson__main">
                  <span className="lesson__title">Certificates</span>
                  <span className="lesson__sub">View, download or verify a certificate</span>
                </span>
                <ChevronRight size={16} className="row-chevron" />
              </Link>
              <Link href="/premium" className="lesson">
                <span className="icon-badge icon-badge--purple"><CreditCard size={15} /></span>
                <span className="lesson__main">
                  <span className="lesson__title">Premium plans</span>
                  <span className="lesson__sub">
                    {isPremium
                      ? upgradeQuote
                        ? "Active — a longer pass is available"
                        : "Active — manage your plan"
                      : "Unlock premium courses and downloads"}
                  </span>
                </span>
                <ChevronRight size={16} className="row-chevron" />
              </Link>
            </div>
          </div>

          {/* activity row — phonofilm: Watchlist / Watched / Liked */}
          <div className="rail">
            <div className="section-head"><h2>Activity</h2></div>
            <div className="activity-row">
              {/* Was /search?scope=watchlist — /search has never read `scope`, so both
                  of these landed on an empty search box. */}
              <Link href="/my-learning?tab=saved" className="activity-card">
                <span className="activity-icon"><Bookmark size={16} /></span>
                <span>
                  <strong>{user.stats.saved}</strong>
                  <span className="muted">Saved</span>
                </span>
                <ChevronRight size={15} style={{ marginLeft: "auto", color: "hsl(var(--muted-foreground))" }} />
              </Link>
              <Link href="/my-learning?tab=downloaded" className="activity-card">
                <span className="activity-icon"><Download size={16} /></span>
                <span>
                  <strong>{user.stats.downloaded}</strong>
                  <span className="muted">Downloaded</span>
                </span>
                <ChevronRight size={15} style={{ marginLeft: "auto", color: "hsl(var(--muted-foreground))" }} />
              </Link>
              <Link href="/my-learning?tab=liked" className="activity-card">
                <span className="activity-icon"><Heart size={16} /></span>
                <span>
                  <strong>{user.stats.liked}</strong>
                  <span className="muted">Liked</span>
                </span>
                <ChevronRight size={15} style={{ marginLeft: "auto", color: "hsl(var(--muted-foreground))" }} />
              </Link>
            </div>
          </div>

          {/* created — my lists */}
          <div className="rail">
            <div className="section-head"><h2>Created</h2></div>
            <div className="dark-panel dark-panel--rows">
              <Link href="/lists" className="lesson">
                <span className="icon-badge icon-badge--blue"><Layers size={15} /></span>
                <span className="lesson__main">
                  <span className="lesson__title">My Lists</span>
                  <span className="lesson__sub">{user.stats.lists} {user.stats.lists === 1 ? "list" : "lists"} built</span>
                </span>
                <ChevronRight size={16} className="row-chevron" />
              </Link>
            </div>
          </div>

          {/* native app builds — the footer that links here is desktop-only */}
          <div className="rail">
            <div className="section-head"><h2>Get the app</h2></div>
            <div className="dark-panel dark-panel--rows">
              <Link href="/download" className="lesson">
                <span className="icon-badge icon-badge--amber"><Smartphone size={15} /></span>
                <span className="lesson__main">
                  <span className="lesson__title">Syncourse for your device</span>
                  <span className="lesson__sub">Android APK · Windows · Linux · macOS</span>
                </span>
                <ChevronRight size={16} className="row-chevron" />
              </Link>
            </div>
          </div>

          {/* saved learning paths */}
          <div className="rail">
            <div className="section-head"><h2>Saved learning paths</h2></div>
            {stats && stats.pathProgress.length > 0 ? (
              <div className="dark-panel dark-panel--pad-xs">
                {stats.pathProgress.map((p) => (
                  <div className="lesson" key={p.id}>
                    <span>🛤️</span>
                    <span>
                      {p.title}
                      <br />
                      <small className="muted">{p.downloaded}/{p.total} courses · {p.pct}%</small>
                    </span>
                    <ChevronRight size={16} className="row-chevron" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <div className="empty-icon">🗺️</div>
                <h3 style={{ margin: "0 0 6px" }}>No saved paths yet</h3>
                <p>Paths stitch several courses into one order worth following. Save one and it waits here.</p>
                <Link href="/paths" className="btn" style={{ marginTop: 14 }}>
                  Browse learning paths
                </Link>
              </div>
            )}
          </div>
        </>
      )}

      {/* ============ STATS ============ */}
      {tab === "stats" && (
        <>
          {statsFailed ? (
            <LoadError title="We couldn't load your stats" onRetry={loadStats} />
          ) : !stats ? (
            <SkCards n={4} label="Loading your stats" />
          ) : (
            <>
              {/* progress rings — curated paths */}
              <div className="rail">
                <div className="section-head"><h2>Curated path completion</h2></div>
                {stats.pathProgress.length > 0 ? (
                  <div className="rings">
                    {stats.pathProgress.map((p) => (
                      <Ring key={p.id} pct={p.pct} label={p.title} />
                    ))}
                  </div>
                ) : (
                  <div className="empty-state">
                    <div className="empty-icon">🔄</div>
                    <p>Progress against curated learning paths fills in as you download the courses inside them.</p>
                    <Link href="/paths" className="btn" style={{ marginTop: 14 }}>
                      Browse learning paths
                    </Link>
                  </div>
                )}
              </div>

              <div className="panel-grid">
                {/* your ratings */}
                <div className="stat-panel">
                  <h3>Your ratings</h3>
                  <BarList rows={stats.ratingDistribution.map((r) => ({ label: `${r.stars}★`, count: r.count }))} max={Math.max(...stats.ratingDistribution.map((r) => r.count), 1)} />
                </div>

                {/* learning rhythm */}
                <div className="stat-panel">
                  <h3>Your learning rhythm</h3>
                  <MonthBars data={stats.monthlyDownloads} />
                  <p className="muted" style={{ fontSize: 10, margin: "8px 0 0" }}>Courses downloaded per month</p>
                </div>

                {/* categories */}
                <div className="stat-panel">
                  <h3>Categories</h3>
                  <BarList rows={stats.categoryCounts} max={stats.categoryCounts[0]?.count ?? 1} />
                </div>

                {/* instructors */}
                <div className="stat-panel">
                  <h3>Instructors</h3>
                  <BarList rows={stats.instructorCounts} max={stats.instructorCounts[0]?.count ?? 1} />
                </div>

                {/* languages */}
                <div className="stat-panel">
                  <h3>Languages</h3>
                  <BarList rows={stats.languageCounts} max={stats.languageCounts[0]?.count ?? 1} />
                </div>

                {/* instructors avatar grid */}
                <div className="stat-panel">
                  <h3>Instructors you learn from most</h3>
                  {stats.topInstructors.length > 0 ? (
                    <div className="avatar-grid">
                      {stats.topInstructors.map((i) => (
                        <div className="avatar-cell" key={i.name}>
                          <div className="avatar-sm">
                            {i.name.charAt(0)}
                            <CoverImage src={i.photoUrl} transform={{ width: 96, height: 96 }} alt={i.name} className="absolute inset-0 h-full w-full object-cover" />
                          </div>
                          <span className="avatar-name">{i.name}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="muted" style={{ fontSize: 12, textAlign: "center", padding: "14px 0" }}>Fills in as you learn.</div>
                  )}
                </div>

                {/* content type */}
                <div className="stat-panel">
                  <h3>What you learn <b>(by type)</b></h3>
                  <PctBars rows={stats.contentTypeBreakdown} />
                </div>

                {/* difficulty */}
                <div className="stat-panel">
                  <h3>By difficulty</h3>
                  <PctBars rows={stats.difficultyBreakdown} />
                </div>

                {/* your week */}
                <div className="stat-panel">
                  <h3>Your week</h3>
                  <MonthBars data={stats.yourWeek.map((d) => ({ month: d.day, count: d.count }))} />
                  <p className="muted" style={{ fontSize: 10, margin: "8px 0 0" }}>Activity by weekday</p>
                </div>

                {/* watchlist growth */}
                <div className="stat-panel">
                  <h3>Watchlist growth</h3>
                  <MonthBars data={stats.watchlistGrowth} />
                  <p className="muted" style={{ fontSize: 10, margin: "8px 0 0" }}>Courses saved per month</p>
                </div>

                {/* top tags */}
                <div className="stat-panel">
                  <h3>Top tags</h3>
                  <BarList rows={stats.topTags} max={stats.topTags[0]?.count ?? 1} />
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* ============ SUBSCRIPTION ============ */}
      {tab === "subscription" && (
        <>
          {/* plan status */}
          <div className="rail">
            <div className="section-head"><h2>Subscription</h2></div>
            <div className="dark-panel dark-panel--pad">
              <p style={{ margin: 0, fontSize: 13 }}>
                {isPremium
                  ? <>You're on <strong className="rating">Premium{activePlanName ? ` · ${activePlanName}` : ""}</strong>{user.planExpiresAt ? ` until ${formatDate(user.planExpiresAt)}.` : "."} You can browse every premium course and resource, with two course downloads every 30 days.</>
                  : <>Browsing, lists and tracking are yours. <strong>Premium courses, resources and their files need a pass.</strong></>}
              </p>
              {isPremium && upgradeQuote ? (
                <>
                  <p className="muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
                    A longer pass is available. The unused part of your current pass is credited, so you
                    only pay the difference.
                  </p>
                  <Link
                    href="/premium"
                    className="btn primary"
                    style={{ marginTop: 12, whiteSpace: "nowrap" }}
                  >
                    Upgrade to {PLAN_LABEL[upgradeQuote.planId] ?? upgradeQuote.planId}{" "}
                    <ArrowRight size={13} />
                  </Link>
                </>
              ) : isPremium ? (
                <Link href="/premium" className="btn" style={{ marginTop: 12 }}>
                  Manage plan <ArrowRight size={13} />
                </Link>
              ) : null}
            </div>
          </div>

          {/* pending payment banner */}
          {user.pendingPayment && (
            <div className="pending-banner">
              <div>
                <strong>Payment pending — {user.pendingPayment.planName.replace("_", " ")} via {user.pendingPayment.paymentMethod}</strong>
                <span className="muted">We're confirming your payment of {user.pendingPayment.amount} ETB. It usually takes a few minutes.</span>
              </div>
              <Link href="/premium" className="btn primary" style={{ whiteSpace: "nowrap" }}>
                Finish your payment <ArrowRight size={13} />
              </Link>
            </div>
          )}

          {/* what Premium actually unlocks, read from the server */}
          <div className="rail">
            <div className="section-head"><h2>What Premium unlocks</h2></div>
            <div className="activity-row">
              {(perks?.perks ?? [
                { id: "downloads", label: "2 course downloads a month", detail: "Any 2 premium courses every 30 days, with member prices after that." },
                { id: "certificates", label: "Certificates of completion", detail: "A numbered certificate with a public verification page per finished course." },
                { id: "ai", label: "Bigger AI quota", detail: "A much larger daily assistant allowance." },
                { id: "early", label: "Early access", detail: "New courses open to members 7 days first." },
              ]).map((p) => (
                <div className="activity-card" key={p.id}>
                  <span className="activity-icon"><Zap size={16} /></span>
                  <span>
                    <strong>{p.label}</strong>
                    <span className="muted">{p.detail}</span>
                  </span>
                </div>
              ))}
            </div>
            {perks?.telegramRoomUrl && (
              <a href={perks.telegramRoomUrl} target="_blank" rel="noreferrer" className="btn" style={{ width: "100%", marginTop: 12 }}>
                <MessageCircle size={13} style={{ display: "inline", verticalAlign: "middle" }} /> Open the Premium members&apos; room
              </a>
            )}
            <p className="muted" style={{ fontSize: 11, marginTop: 10 }}>
              Support: <Link href="/support" style={{ textDecoration: "underline" }}>{perks?.supportEmail || "Contact the team"}</Link>
              {" "}· assistant allowance: {perks?.aiQuota.premium ?? 1000} questions/day on Premium.
            </p>
            {!isPremium && (
              <Link href="/premium" className="btn primary" style={{ width: "100%", marginTop: 14 }}>
                Go Premium <ArrowRight size={13} />
              </Link>
            )}
          </div>

          {/* certificates */}
          <div className="rail">
            <div className="section-head">
              <h2><Award size={16} style={{ display: "inline", verticalAlign: "middle" }} /> Certificates</h2>
              <Link href="/certificates" className="muted" style={{ fontSize: 11, textDecoration: "underline" }}>
                Verify a serial
              </Link>
            </div>
            {certs === null ? (
              <div className="dark-panel dark-panel--pad muted" style={{ fontSize: 12 }}>Loading your certificates…</div>
            ) : certs.length === 0 ? (
              <div className="dark-panel dark-panel--pad muted" style={{ fontSize: 12 }}>
                No certificates yet. Open a course, mark every lesson or module complete, then issue the
                certificate from the course page.
              </div>
            ) : (
              <div className="dark-panel dark-panel--rows">
                {certs.map((c) => (
                  <div className="lesson" key={c.serial}>
                    <span className="icon-badge icon-badge--amber"><Award size={15} /></span>
                    <span className="lesson__main">
                      <span className="lesson__title">{c.courseTitle}</span>
                      <span className="lesson__sub mono">{c.serial}</span>
                    </span>
                    <Link href={`/certificates/${c.serial}`} className="btn" style={{ fontSize: 11 }}>
                      View
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* receipts */}
          <div className="rail">
            <div className="section-head"><h2><FileText size={16} style={{ display: "inline", verticalAlign: "middle" }} /> Payment receipts</h2></div>
            {receipts === null ? (
              <div className="dark-panel dark-panel--pad muted" style={{ fontSize: 12 }}>Loading your receipts…</div>
            ) : receipts.length === 0 ? (
              <div className="dark-panel dark-panel--pad muted" style={{ fontSize: 12 }}>
                Receipts appear here after a payment is approved by the bank.
              </div>
            ) : (
              <div className="dark-panel dark-panel--rows">
                {receipts.map((r) => (
                  <div className="lesson" key={r.id}>
                    <span className="icon-badge icon-badge--amber"><FileText size={15} /></span>
                    <span className="lesson__main">
                      <span className="lesson__title">{r.number} · {r.planName}</span>
                      <span className="lesson__sub">
                        {r.amount.toLocaleString()} {r.currency} · {formatDate(r.createdAt)}
                      </span>
                    </span>
                    <button className="btn" style={{ fontSize: 11 }} onClick={() => void downloadReceipt(r)}>
                      <Download size={12} style={{ display: "inline", verticalAlign: "middle" }} /> PDF
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* gift code */}
          <div className="rail">
            <div className="section-head"><h2><Gift size={16} style={{ display: "inline", verticalAlign: "middle" }} /> Gift code</h2></div>
            <div className="dark-panel dark-panel--pad">
              <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
                Got a pass from a friend or a promotion? Redeeming it extends Premium on this account.
              </p>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  placeholder="SYN-XXXXXXXX"
                  value={gift}
                  onChange={(e) => setGift(e.target.value.toUpperCase())}
                  style={{ flex: 1 }}
                />
                <button className="btn primary" onClick={() => void redeemCode()} disabled={redeeming || gift.trim().length < 3}>
                  {redeeming ? "Checking…" : "Redeem"}
                </button>
              </div>
            </div>
          </div>

          <div className="rail">
            <div className="section-head"><h2>Certificate and receipt details</h2></div>
            <div className="dark-panel dark-panel--pad muted" style={{ fontSize: 11, lineHeight: 1.7 }}>
              <ShieldCheck size={14} style={{ display: "inline", verticalAlign: "middle" }} /> Certificates record that you
              marked every lesson or module complete. They are not exams or accreditation. Receipts are issued for
              approved payments only and carry the bank reference.
            </div>
          </div>
        </>
      )}

      {/* ============ SETTINGS ============ */}
      {tab === "settings" && (
        <>
          {/* contact support */}
          <div className="rail">
            <div className="section-head"><h2>Support</h2></div>
            <div className="dark-panel dark-panel--pad" style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <span className="activity-icon" style={{ width: 38, height: 38, borderRadius: "var(--r-sm)", display: "grid", placeItems: "center", background: "hsl(var(--accent) / .12)", color: "hsl(var(--accent))" }}>
                <MessageCircle size={16} />
              </span>
              <div style={{ flex: 1 }}>
                <strong style={{ fontSize: 13 }}>Contact support</strong>
                <span className="muted" style={{ display: "block", fontSize: 11, marginTop: 2 }}>Questions about billing, accounts or a course? We reply within 3 business days.</span>
              </div>
              <Link href="/support" className="btn">Message support</Link>
            </div>
          </div>

          {/* email block */}
          <div className="rail">
            <div className="section-head"><h2>Account</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              <div className="setting-row">
                <div className="setting-info">
                  <Mail size={13} style={{ display: "inline", verticalAlign: "middle", marginRight: 6, color: "hsl(var(--muted-foreground))" }} />
                  {user.email}
                  {user.isVerified ? <span className="rating" style={{ marginLeft: 8, fontSize: 11 }}>✓ Verified</span> : <span className="muted" style={{ marginLeft: 8, fontSize: 11 }}>Unverified</span>}
                  <span className="muted">Member since {formatDate(user.memberSince)}</span>
                </div>
              </div>
              <div className="setting-row">
                <div className="setting-info">
                  Sign-in provider
                  <span className="muted">
                    {[
                      user.hasGoogle ? "Google" : null,
                      user.hasGithub ? "GitHub" : null,
                      user.hasPassword ? "Password" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "None"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* sign-in methods */}
          <div className="rail">
            <div className="section-head"><h2>Sign-in methods</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              <div className="setting-row">
                <div className="setting-info">
                  Google
                  <span className="muted">{user.hasGoogle ? "Linked" : "Not linked"}</span>
                </div>
                {user.hasGoogle && (
                  <button className="btn ghost" style={{ padding: "7px 12px", fontSize: 11 }} onClick={unlinkGoogle}>Unlink</button>
                )}
              </div>
              <div className="setting-row">
                <div className="setting-info">
                  GitHub
                  <span className="muted">
                    {user.hasGithub
                      ? "Linked"
                      : "Not linked — link it by signing in with GitHub once"}
                  </span>
                </div>
                {user.hasGithub && (
                  <button className="btn ghost" style={{ padding: "7px 12px", fontSize: 11 }} onClick={unlinkGithub}>
                    Unlink
                  </button>
                )}
              </div>
              <div className="setting-row">
                <div className="setting-info">
                  Password
                  <span className="muted">{user.hasPassword ? "Set" : "Not set — add one to sign in without Google"}</span>
                </div>
                <button className="btn" style={{ padding: "7px 12px", fontSize: 11 }} onClick={() => setPwOpen(true)}>
                  {user.hasPassword ? "Change" : "Set password"}
                </button>
              </div>
            </div>
          </div>

          {/* study profile */}
          <div className="rail">
            <div className="section-head"><h2>Study profile</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              <div className="setting-row">
                <div className="setting-info">
                  Year, department and university
                  <span className="muted">
                    {[
                      user.yearOfStudy ? `Year ${user.yearOfStudy}` : null,
                      user.department,
                      user.university,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Not set — the “For your year” shelf uses this"}
                  </span>
                </div>
                <button className="btn" style={{ padding: "7px 12px", fontSize: 11 }} onClick={openStudy}>
                  {user.yearOfStudy || user.department || user.university ? "Edit" : "Set up"}
                </button>
              </div>
            </div>
          </div>

          {/* interests */}
          <div className="rail">
            <div className="section-head"><h2>Interests</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              <div className="setting-row">
                <div className="setting-info">
                  Topics for your home shelves
                  <span className="muted">
                    {(user.interests ?? []).length > 0
                      ? (user.interests ?? []).length + " selected — the “For you” rail uses them"
                      : "Not set — the home page falls back to what is popular"}
                  </span>
                </div>
                <button className="btn" style={{ padding: "7px 12px", fontSize: 11 }} onClick={openInterests}>
                  {(user.interests ?? []).length > 0 ? "Edit" : "Choose"}
                </button>
              </div>
            </div>
          </div>

          {/* telegram */}
          <div className="rail" id="telegram">
            <div className="section-head"><h2>Telegram delivery</h2></div>
            <div className="dark-panel dark-panel--pad">
              <p className="muted" style={{ fontSize: 12, margin: "0 0 10px" }}>
                Bot downloads — free and Premium — go only to a connected account. One tap links this login to your
                Telegram and unlocks the bot.
              </p>
              {tgLink?.linked ? (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13, color: "var(--success-ink)", fontWeight: 600 }}>
                      <Check size={13} style={{ display: "inline", verticalAlign: -2, marginRight: 4 }} />
                      Connected{tgLink.username ? ` as @${tgLink.username}` : ""}
                    </span>
                    <button
                      className="btn ghost"
                      style={{ padding: "7px 12px", fontSize: 11 }}
                      onClick={connectTelegram}
                      disabled={tgBusy || tgWaiting}
                    >
                      {tgWaiting ? "Waiting for Telegram…" : "Move Telegram"}
                    </button>
                    <button
                      className="btn ghost"
                      style={{ padding: "7px 12px", fontSize: 11 }}
                      onClick={disconnectTelegram}
                      disabled={tgBusy}
                    >
                      {tgBusy ? "Working…" : "Disconnect"}
                    </button>
                  </div>
                  <p className="muted" style={{ fontSize: 11, margin: "8px 0 0" }}>
                    {tgWaiting
                      ? "Tap Start in Telegram on the new account. The old link stops working the moment it connects."
                      : "Move Telegram switches the link to another Telegram account; the old one loses access immediately. Disconnecting pauses bot downloads."}
                  </p>
                </>
              ) : (
                <>
                  <button className="btn primary" onClick={connectTelegram} disabled={!tgLink || tgWaiting || tgBusy}>
                    {tgWaiting ? "Waiting for Telegram…" : "Connect Telegram"}
                  </button>
                  <p className="muted" style={{ fontSize: 11, margin: "8px 0 0" }}>
                    {tgWaiting
                      ? "Tap Start in Telegram and you will be returned here already connected."
                      : `Opens @${tgLink?.botUsername ?? "syncourse_bot"}. No username typing, no codes.`}
                  </p>
                </>
              )}
            </div>
          </div>

          {/* autoplay toggle */}
          <div className="rail">
            <div className="section-head"><h2>Playback</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              <div className="setting-row">
                <div className="setting-info">
                  Autoplay next lesson
                  <span className="muted">Automatically start the next lesson when one finishes</span>
                </div>
                <label className="switch">
                  <input type="checkbox" checked={user.settings?.autoplayNext ?? false} onChange={toggleAutoplay} />
                  <span className="slider" />
                </label>
              </div>
              <div className="setting-row">
                <div className="setting-info">
                  Autoplay previews
                  <span className="muted">Play course trailers when browsing</span>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={user.settings?.previewAutoplay ?? false}
                    onChange={() => void saveSettings({ settings: { ...(user.settings ?? {}), previewAutoplay: !(user.settings?.previewAutoplay ?? false) } })}
                  />
                  <span className="slider" />
                </label>
              </div>
            </div>
          </div>

          {/* privacy */}
          <div className="rail">
            <div className="section-head"><h2>What can others see</h2></div>
            <div className="dark-panel dark-panel--pad-xs">
              {privacyDefaults.map((p) => (
                <div className="setting-row" key={p.key}>
                  <div className="setting-info">
                    {p.label}
                    <span className="muted">{p.desc}</span>
                  </div>
                  <select value={user.privacy?.[p.key] ?? "everyone"} onChange={(e) => setPrivacy(p.key, e.target.value)}>
                    <option value="everyone">Everyone</option>
                    <option value="friends">Friends only</option>
                    <option value="nobody">Only me</option>
                  </select>
                </div>
              ))}
            </div>
          </div>

        </>
      )}

      {editing && (
        <Modal
          open
          onClose={() => setEditing(false)}
          title="Edit profile"
          subtitle="Your name and handle are what other members see."
          width={480}
          footer={
            <div className="sheet-foot__row">
              <button type="button" className="btn" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button type="button" className="btn primary btn--grow" onClick={saveProfile} disabled={saving || uploading}>
                <Save size={14} /> {saving ? "Saving…" : "Save"}
              </button>
            </div>
          }
        >
            <label className="field-label" htmlFor="me-name">Display name</label>
            <input id="me-name" className="form-input" value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Your name" />

            <label className="field-label" htmlFor="me-username">Username</label>
            <div className="input-prefix">
              <span className="input-prefix__at">@</span>
              <input
                id="me-username"
                className="form-input"
                value={editUsername}
                onChange={(e) => setEditUsername(e.target.value.replace(/[^a-zA-Z0-9_@]/g, ""))}
                placeholder="your-handle"
                autoComplete="username"
              />
            </div>
            <p className="muted" style={{ fontSize: 11, margin: "4px 0 0" }}>
              Your profile URL will be /@{editUsername.replace(/^@/, "") || "your-handle"}
            </p>

            <label className="field-label">Profile image</label>
            <div className="avatar-upload-row">
              <div className="nav-me__avatar" style={{ width: 48, height: 48 }}>
                {editAvatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={editAvatar} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-lg font-bold text-accent">{(editName || "?").charAt(0).toUpperCase()}</span>
                )}
              </div>
              <div>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void uploadAvatar(f);
                  }}
                />
                <button className="btn" onClick={() => avatarInputRef.current?.click()} disabled={uploading}>
                  {uploading ? "Uploading…" : "Upload image"}
                </button>
                <p className="muted" style={{ fontSize: 10, margin: "5px 0 0" }}>JPEG, PNG, WebP or GIF, up to 5MB.</p>
              </div>
            </div>

            <label className="field-label">Gender</label>
            <div className="segmented">
              {["", "Male", "Female", "Non-binary"].map((g) => (
                <button
                  key={g || "na"}
                  className={`segmented__opt ${editGender === g ? "active" : ""}`}
                  onClick={() => setEditGender(g)}
                >
                  {g || "Prefer not to say"}
                </button>
              ))}
            </div>

        </Modal>
      )}

      {interestsOpen && (
        <Modal
          open
          onClose={() => setInterestsOpen(false)}
          title="Your interests"
          subtitle="Pick up to eight topics. They seed the “For you” rail until your own activity takes over."
          width={480}
        >
          <div style={{ display: "grid", gap: 14 }}>
            {interestOptions.length === 0 ? (
              <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
                No topics are available right now. Try again in a moment.
              </p>
            ) : (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {interestOptions.map((topic) => {
                  const on = interestPicked.includes(topic.slug);
                  return (
                    <button
                      key={topic.slug}
                      type="button"
                      onClick={() => toggleInterest(topic.slug)}
                      className={`btn ${on ? "primary" : ""}`}
                      style={{ borderRadius: 999, padding: "8px 14px", fontSize: 12.5 }}
                      aria-pressed={on}
                    >
                      {on && <Check size={12} />} {topic.name}
                    </button>
                  );
                })}
              </div>
            )}
            <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
              {interestPicked.length}/8 selected
            </p>
            <button className="btn primary" onClick={saveInterests} disabled={interestsBusy}>
              {interestsBusy ? "Saving…" : "Save interests"}
            </button>
          </div>
        </Modal>
      )}

      {studyOpen && (
        <Modal
          open
          onClose={() => setStudyOpen(false)}
          title="Study profile"
          subtitle="Only used to choose what the “For your year” shelf shows."
          width={440}
        >
          <div style={{ display: "grid", gap: 12 }}>
            <label className="field-label" htmlFor="study-year">Year of study</label>
            <select
              id="study-year"
              className="form-input"
              value={studyYear}
              onChange={(e) => setStudyYear(e.target.value)}
            >
              <option value="0">Not set</option>
              {[1, 2, 3, 4, 5, 6, 7].map((y) => (
                <option key={y} value={y}>Year {y}</option>
              ))}
            </select>
            <label className="field-label" htmlFor="study-dept">Department or programme</label>
            <input
              id="study-dept"
              className="form-input"
              value={studyDept}
              onChange={(e) => setStudyDept(e.target.value)}
              placeholder="e.g. Electrical engineering"
            />
            <label className="field-label" htmlFor="study-uni">University or college</label>
            <input
              id="study-uni"
              className="form-input"
              value={studyUni}
              onChange={(e) => setStudyUni(e.target.value)}
              placeholder="e.g. Addis Ababa University"
            />
            <button className="btn primary" onClick={saveStudy} disabled={studyBusy}>
              {studyBusy ? "Saving…" : "Save study profile"}
            </button>
          </div>
        </Modal>
      )}

      {pwOpen && (
        /* A real <form>, so the browser offers to save the new password and Enter
           submits it. Google-only accounts get "Set a password" and no current
           field — there is nothing to confirm against. */
        <Modal
          open
          onClose={() => setPwOpen(false)}
          title={user.hasPassword ? "Change password" : "Set a password"}
          subtitle={
            user.hasPassword
              ? "You stay signed in on this device."
              : "You signed in with Google. A password lets you in without it."
          }
          width={420}
        >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void changePassword();
              }}
            >
              {/* Password managers key on the username field to know which login
                  they are updating; hidden, because /me already knows who you are. */}
              <input type="hidden" name="username" autoComplete="username" value={user.username ?? user.email} />
              {user.hasPassword && (
                <>
                  <label className="field-label" htmlFor="pw-current">Current password</label>
                  <input
                    id="pw-current"
                    className="form-input"
                    type="password"
                    autoComplete="current-password"
                    value={pwCurrent}
                    onChange={(e) => setPwCurrent(e.target.value)}
                    placeholder="Current password"
                  />
                </>
              )}
              <label className="field-label" htmlFor="pw-new">New password</label>
              <input
                id="pw-new"
                className="form-input"
                type="password"
                autoComplete="new-password"
                value={pwNew}
                onChange={(e) => setPwNew(e.target.value)}
                placeholder="Min 8 characters"
              />
              <button
                type="submit"
                className="btn primary"
                style={{ width: "100%", marginTop: 18 }}
                disabled={!pwNew || pwNew.length < 8 || (user.hasPassword && !pwCurrent)}
              >
                Save password
              </button>
            </form>
        </Modal>
      )}

      <Toast message={toast} />
    </main>
  );
}
