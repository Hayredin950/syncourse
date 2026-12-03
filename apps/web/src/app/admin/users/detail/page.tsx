"use client";

import { Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  BadgeCheck,
  Ban,
  BookOpen,
  CalendarDays,
  CircleDollarSign,
  Copy,
  Crown,
  Download,
  FileBadge,
  GraduationCap,
  History,
  LifeBuoy,
  LockKeyhole,
  Mail,
  MonitorSmartphone,
  PauseCircle,
  PlayCircle,
  ReceiptText,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Star,
  UserCheck,
  UserSearch,
  UserX,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { get, patch, post } from "@/lib/api";
import type {
  AdminUserCourseAccess,
  AdminUserCourseOrder,
  AdminUserHistoryEvent,
  AdminUserProfile,
  AdminUserSubscription,
} from "@/lib/types";
import { formatDate } from "@/lib/format";
import { relativeTime } from "@/lib/metrics";
import { useAuth } from "@/lib/auth";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminAvatar from "@/components/admin/AdminAvatar";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";
import ExpandableText from "@/components/admin/ExpandableText";
import Modal from "@/components/Modal";

/**
 * Account drill-down.
 *
 * A query-param route rather than /admin/users/[id]: the web app is a static
 * export, so a dynamic segment would need every user id enumerated at build
 * time. ?id= keeps the ids behind the admin API.
 *
 * One request (`GET /admin/users/:id`) returns the whole account: Premium and
 * where it came from, every plan payment and course purchase with the real
 * amount and reviewer, access grants, redeem codes, engagement, support,
 * sessions, moderation history and the actions staff can take. The list
 * endpoints used before were capped platform-wide.
 */
export default function AdminUserDetailPage() {
  return (
    <Suspense fallback={<div className="admin-skeleton" style={{ height: 220, display: "block" }} />}>
      <UserDetail />
    </Suspense>
  );
}

type Tab = "purchases" | "access" | "activity" | "support";
type PayTab = "subscriptions" | "orders" | "redeem";
type Receipt =
  | { kind: "subscription"; row: AdminUserSubscription }
  | { kind: "order"; row: AdminUserCourseOrder };

type ModerationKind =
  | "revoke-premium"
  | "restore-premium"
  | "suspend"
  | "restore-suspension"
  | "ban"
  | "unban";

interface PendingAction {
  kind: ModerationKind;
  path: string;
  title: string;
  lead: string;
  confirm: string;
  needsReason: boolean;
  tone: "danger" | "warn" | "good";
}

const ACTIONS: Record<ModerationKind, Omit<PendingAction, "kind" | "path">> = {
  "revoke-premium": {
    title: "Revoke Premium",
    lead: "The account drops to Free at once. The paid period is remembered, so this can be restored while it is still running.",
    confirm: "Revoke Premium",
    needsReason: true,
    tone: "danger",
  },
  "restore-premium": {
    title: "Restore Premium",
    lead: "Premium is switched back on for the remaining paid period. Access that was consumed by the revoked pass is not reissued.",
    confirm: "Restore Premium",
    needsReason: false,
    tone: "good",
  },
  suspend: {
    title: "Suspend account",
    lead: "The account cannot sign in and every existing session ends. The account, purchases and history are kept.",
    confirm: "Suspend account",
    needsReason: true,
    tone: "warn",
  },
  "restore-suspension": {
    title: "Lift suspension",
    lead: "The account can sign in again. It will need a fresh sign-in because its old sessions were ended.",
    confirm: "Lift suspension",
    needsReason: false,
    tone: "good",
  },
  ban: {
    title: "Ban account",
    lead: "The account is blocked from signing in and existing sessions end. Only another staff member can lift this.",
    confirm: "Ban account",
    needsReason: true,
    tone: "danger",
  },
  unban: {
    title: "Lift ban",
    lead: "The ban is removed. A separate suspension, if any, stays in place.",
    confirm: "Lift ban",
    needsReason: false,
    tone: "good",
  },
};

function UserDetail() {
  const id = useSearchParams().get("id");
  const { user: me } = useAuth();
  const toast = useAdminToast();
  const [profile, setProfile] = useState<AdminUserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("purchases");
  const [payTab, setPayTab] = useState<PayTab>("subscriptions");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [action, setAction] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [roleBusy, setRoleBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) {
      setLoading(false);
      return;
    }
    try {
      const data = await get<AdminUserProfile>(`/admin/users/${id}`);
      setProfile(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load this account");
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const openAction = (kind: ModerationKind) => {
    setReason("");
    setAction({ kind, path: `/admin/users/${id}/${kind}`, ...ACTIONS[kind] });
  };

  const runAction = async () => {
    if (!action || !profile) return;
    if (action.needsReason && reason.trim().length < 3) {
      toast.error("Write a short reason first — it is shown in the account history.");
      return;
    }
    setBusy(true);
    try {
      const res = await post<{ message?: string }>(
        action.path,
        action.needsReason ? { reason: reason.trim() } : {},
      );
      toast.success(res.message ?? "Done");
      setAction(null);
      setReason("");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That action did not go through");
    } finally {
      setBusy(false);
    }
  };

  const setRole = async (isStaff: boolean) => {
    if (!profile) return;
    setRoleBusy(true);
    try {
      const res = await patch<{ isStaff: boolean; message: string }>(
        `/admin/users/${profile.user.id}/role`,
        { isStaff },
      );
      toast.success(res.message);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change that role");
    } finally {
      setRoleBusy(false);
    }
  };

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${what} copied`);
    } catch {
      toast.error("The browser blocked clipboard access");
    }
  };

  if (!id) {
    return (
      <div>
        <Link href="/admin/users" className="admin-back">
          <ArrowLeft size={13} /> Users
        </Link>
        <div className="admin-card">
          <AdminEmpty
            icon={<UserSearch size={18} />}
            title="No account was specified"
            hint="This page needs an account id. Open one from the users list."
            action={{ label: "Browse users", href: "/admin/users" }}
          />
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div>
        <Link href="/admin/users" className="admin-back">
          <ArrowLeft size={13} /> Users
        </Link>
        <div className="admin-stack">
          <span className="admin-skeleton" style={{ height: 90, display: "block" }} />
          <span className="admin-skeleton" style={{ height: 150, display: "block" }} />
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div>
        <Link href="/admin/users" className="admin-back">
          <ArrowLeft size={13} /> Users
        </Link>
        <div className="admin-card">
          <AdminEmpty
            icon={<UserSearch size={18} />}
            title={error ? "This account could not be loaded" : "No account with that id"}
            hint={error ?? "It may have been removed since the link was made."}
            action={{ label: "Browse users", href: "/admin/users" }}
          />
        </div>
      </div>
    );
  }

  const { user, premium, counts, spend } = profile;
  const isSelf = user.id === me?.id;
  const premiumLabel = premium.active
    ? "Premium"
    : premium.revokedAt
      ? "Premium revoked"
      : user.planType === "premium"
        ? "Premium expired"
        : "Free";
  const canRestorePremium =
    Boolean(premium.revokedAt) && (!user.planExpiresAt || new Date(user.planExpiresAt) > new Date());
  const spendText = moneyText(spend.byCurrency);

  return (
    <div>
      <Link href="/admin/users" className="admin-back">
        <ArrowLeft size={13} /> Users
      </Link>

      {/* ---- Account header ---- */}
      <div className="admin-profile-hero">
        <div className="admin-profile-hero__main">
          <AdminAvatar src={user.avatarUrl} name={user.name} />
          <div style={{ minWidth: 0 }}>
            <h1 className="admin-inline" style={{ gap: 7 }}>
              {user.name}
              <AccountStateBadge state={user.state} />
              {user.isStaff && <span className="admin-badge admin-badge--blue">Staff</span>}
              {isSelf && <span className="admin-badge admin-badge--gray">You</span>}
            </h1>
            <p className="page-desc" style={{ margin: "3px 0 0", display: "block" }}>
              <Mail size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} /> {user.email} · @{user.username} · joined {formatDate(user.createdAt)}
            </p>
            <div className="admin-pill-row">
              <PremiumBadge label={premiumLabel} active={premium.active} revoked={Boolean(premium.revokedAt)} />
              {user.isVerified ? (
                <span className="admin-status admin-status--good">
                  <BadgeCheck size={12} /> Email verified
                </span>
              ) : (
                <span className="admin-status admin-status--warn">Email not verified</span>
              )}
              {user.telegramId && (
                <span className="admin-badge admin-badge--gray">
                  Telegram {user.telegramUsername ? `@${user.telegramUsername}` : user.telegramId}
                </span>
              )}
              {premium.expiresAt && (
                <span className="admin-badge admin-badge--gray">
                  <CalendarDays size={11} /> {formatDate(premium.expiresAt)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="admin-profile-actions">
          <button
            type="button"
            className="admin-btn admin-btn--ghost admin-btn--sm"
            onClick={() => copy(user.email, "Email address")}
          >
            <Copy size={13} /> Copy email
          </button>
          {!isSelf &&
            (user.isStaff ? (
              <ConfirmButton
                label="Revoke staff"
                question="Remove admin access?"
                confirmLabel="Yes, revoke"
                busy={roleBusy}
                icon={false}
                className="admin-btn admin-btn--danger admin-btn--sm"
                onConfirm={() => setRole(false)}
              />
            ) : (
              <button
                type="button"
                className="admin-btn admin-btn--sm"
                disabled={roleBusy}
                onClick={() => setRole(true)}
              >
                <ShieldCheck size={13} /> Make staff
              </button>
            ))}
          {!isSelf && premium.planType === "premium" && (
            <button
              type="button"
              className="admin-btn admin-btn--danger admin-btn--sm"
              onClick={() => openAction("revoke-premium")}
            >
              <LockKeyhole size={13} /> Revoke Premium
            </button>
          )}
          {!isSelf && canRestorePremium && (
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={() => openAction("restore-premium")}
            >
              <RotateCcw size={13} /> Restore Premium
            </button>
          )}
          {!isSelf && user.state === "active" && (
            <button
              type="button"
              className="admin-btn admin-btn--ghost admin-btn--sm"
              onClick={() => openAction("suspend")}
            >
              <PauseCircle size={13} /> Suspend
            </button>
          )}
          {!isSelf && user.state === "suspended" && (
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={() => openAction("restore-suspension")}
            >
              <PlayCircle size={13} /> Lift suspension
            </button>
          )}
          {!isSelf && user.state !== "banned" && (
            <button
              type="button"
              className="admin-btn admin-btn--danger admin-btn--sm"
              onClick={() => openAction("ban")}
            >
              <Ban size={13} /> Ban
            </button>
          )}
          {!isSelf && user.state === "banned" && (
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={() => openAction("unban")}
            >
              <UserCheck size={13} /> Lift ban
            </button>
          )}
        </div>
      </div>

      {/* ---- State banners ---- */}
      {user.bannedAt && (
        <div className="admin-alert admin-alert--bad" style={{ marginBottom: 14 }}>
          <strong>Banned {relativeTime(user.bannedAt)}</strong>
          {user.bannedReason ? ` — ${user.bannedReason}` : ""}
          {user.bannedByName ? ` · by ${user.bannedByName}` : ""}
          <span className="admin-alert__actions">
            <button type="button" className="admin-btn admin-btn--sm" onClick={() => openAction("unban")}>
              Lift ban
            </button>
          </span>
        </div>
      )}
      {!user.bannedAt && user.suspendedAt && (
        <div className="admin-alert admin-alert--warn" style={{ marginBottom: 14 }}>
          <strong>Suspended {relativeTime(user.suspendedAt)}</strong>
          {user.suspendedReason ? ` — ${user.suspendedReason}` : ""}
          {user.suspendedByName ? ` · by ${user.suspendedByName}` : ""}
          <span className="admin-alert__actions">
            <button
              type="button"
              className="admin-btn admin-btn--sm"
              onClick={() => openAction("restore-suspension")}
            >
              Lift suspension
            </button>
          </span>
        </div>
      )}
      {user.premiumRevokedAt && (
        <div className="admin-alert admin-alert--warn" style={{ marginBottom: 14 }}>
          <strong>Premium revoked {relativeTime(user.premiumRevokedAt)}</strong>
          {user.premiumRevokedReason ? ` — ${user.premiumRevokedReason}` : ""}
          {user.premiumRevokedByName ? ` · by ${user.premiumRevokedByName}` : ""}
          {canRestorePremium ? " The paid period is still running." : " The paid period has ended."}
          {canRestorePremium && (
            <span className="admin-alert__actions">
              <button type="button" className="admin-btn admin-btn--sm" onClick={() => openAction("restore-premium")}>
                Restore
              </button>
            </span>
          )}
        </div>
      )}

      {/* ---- At-a-glance tiles ---- */}
      <div className="admin-summary-grid">
        <SummaryTile
          icon={<Crown size={15} />}
          label="Premium"
          value={premium.active ? "Active" : premium.revokedAt ? "Revoked" : user.planType === "premium" ? "Expired" : "Free"}
          hint={
            premium.active && premium.expiresAt
              ? `until ${formatDate(premium.expiresAt)}`
              : premium.active
                ? "no end date"
                : premium.source?.label ?? "no pass on record"
          }
          tone={premium.active ? "violet" : premium.revokedAt ? "warn" : "plain"}
        />
        <SummaryTile
          icon={<Wallet size={15} />}
          label="Total paid"
          value={spendText}
          hint={`${counts.approvedSubscriptions + counts.approvedCourseOrders} approved payment${
            counts.approvedSubscriptions + counts.approvedCourseOrders === 1 ? "" : "s"
          }`}
          tone="good"
        />
        <SummaryTile
          icon={<CircleDollarSign size={15} />}
          label="Plan payments"
          value={String(profile.subscriptionCounts.approved)}
          hint={`${profile.subscriptionCounts.total} total · ${profile.subscriptionCounts.pending} pending`}
        />
        <SummaryTile
          icon={<BookOpen size={15} />}
          label="Course purchases"
          value={String(profile.orderCounts.approved)}
          hint={`${profile.orderCounts.total} total · ${profile.orderCounts.pending} pending`}
        />
        <SummaryTile
          icon={<Download size={15} />}
          label="Downloads"
          value={counts.downloads.toLocaleString("en-US")}
          hint={`${counts.activeCourseAccess} active access grant${counts.activeCourseAccess === 1 ? "" : "s"}`}
        />
        <SummaryTile
          icon={<FileBadge size={15} />}
          label="Certificates"
          value={counts.certificates.toLocaleString("en-US")}
          hint="Issued on course completion"
        />
      </div>

      <div className="admin-detail-grid">
        <div className="admin-stack">
          {/* ---- Premium source ---- */}
          <div className="admin-card admin-premium-card">
            <div className="admin-card__head">
              <h3>
                <Sparkles size={13} /> Premium &amp; how it was acquired
              </h3>
              {premium.source && (
                <span className="admin-badge admin-badge--violet">{sourceLabel(premium.source.kind)}</span>
              )}
            </div>
            <div className="admin-premium-grid">
              <div>
                <span className="admin-kv-label">Status</span>
                <strong>{premiumLabel}</strong>
                <p className="page-desc" style={{ margin: "3px 0 0" }}>
                  {premium.active
                    ? premium.expiresAt
                      ? `Runs until ${formatDate(premium.expiresAt)}`
                      : "Lifetime / no end date"
                    : premium.revokedAt
                      ? "Stopped by staff; the paid time is kept for a restore."
                      : user.planType === "premium"
                        ? "The paid period has ended."
                        : "No active Premium pass."}
                </p>
              </div>
              <div>
                <span className="admin-kv-label">Source</span>
                <strong>{premium.source?.label ?? "No pass on record"}</strong>
                <p className="page-desc" style={{ margin: "3px 0 0" }}>
                  {premium.source
                    ? `${premium.source.detail ?? ""}${premium.source.at ? ` · ${formatDate(premium.source.at)}` : ""}`
                    : "Nothing has granted Premium to this account yet."}
                </p>
              </div>
              <div>
                <span className="admin-kv-label">Lifetime value</span>
                <strong>{spendText}</strong>
                <p className="page-desc" style={{ margin: "3px 0 0" }}>
                  {spend.rows} approved payment{spend.rows === 1 ? "" : "s"} across plans and courses
                </p>
              </div>
            </div>
            {premium.revokedSubscription && (
              <div className="admin-notice admin-notice--warn">
                <ShieldAlert size={14} />
                <span>
                  <strong>Revoked pass:</strong> {planText(premium.revokedSubscription.planName)} ·{" "}
                  {premium.revokedSubscription.revokedByName ?? "staff"} ·{" "}
                  {formatDate(premium.revokedSubscription.revokedAt)}
                  {premium.revokedSubscription.revokeReason
                    ? ` — ${premium.revokedSubscription.revokeReason}`
                    : ""}
                </span>
              </div>
            )}
          </div>

          {/* ---- Account detail tabs ---- */}
          <div className="admin-card admin-card--flush">
            <div className="admin-tabs admin-tabs--flush" role="tablist" aria-label="Account detail">
              {(
                [
                  ["purchases", ReceiptText, "Purchases", profile.subscriptions.length + profile.courseOrders.length],
                  ["access", LockKeyhole, "Course access", profile.courseAccess.length],
                  ["activity", History, "Activity", profile.history.length],
                  ["support", LifeBuoy, "Support", profile.tickets.length],
                ] as [Tab, LucideIcon, string, number][]
              ).map(([key, Icon, label, count]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  className={tab === key ? "active" : ""}
                  onClick={() => setTab(key)}
                >
                  <Icon size={13} />
                  <strong>{label}</strong>
                  <small>{count}</small>
                </button>
              ))}
            </div>

            {tab === "purchases" && (
              <div>
                <div className="admin-toolbar" style={{ padding: "12px 14px 0" }}>
                  <div className="admin-seg" role="group" aria-label="Purchase type">
                    {(
                      [
                        ["subscriptions", "Premium payments", profile.subscriptions.length],
                        ["orders", "Course purchases", profile.courseOrders.length],
                        ["redeem", "Redeem codes", profile.redemptions.length],
                      ] as [PayTab, string, number][]
                    ).map(([key, label, count]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={payTab === key}
                        onClick={() => setPayTab(key)}
                      >
                        {label} ({count})
                      </button>
                    ))}
                  </div>
                </div>

                {payTab === "subscriptions" &&
                  (profile.subscriptions.length === 0 ? (
                    <AdminEmpty
                      icon={<CircleDollarSign size={18} />}
                      title="No Premium payments"
                      hint="This account has never opened a plan payment."
                    />
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Plan</th>
                            <th className="admin-table__num">Amount</th>
                            <th>Status</th>
                            <th>Reviewer</th>
                            <th>Date</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {profile.subscriptions.map((row) => (
                            <tr key={row.id}>
                              <td data-role="head">
                                <span className="admin-cell-title">{row.planLabel}</span>
                                <span className="admin-cell-sub" style={{ display: "block" }}>
                                  {row.paymentMethod}
                                  {row.paymentRail ? ` · ${row.paymentRail}` : ""}
                                </span>
                              </td>
                              <td className="admin-table__num" data-label="Amount">
                                <strong>{money(row.actualAmount ?? row.amount)} {row.actualCurrency ?? row.currency}</strong>
                                {row.actualAmount !== null && row.actualAmount !== row.amount && (
                                  <span className="admin-cell-sub" style={{ display: "block" }}>price {money(row.amount)}</span>
                                )}
                              </td>
                              <td data-label="Status">
                                <PaymentStatus status={row.status} revoked={Boolean(row.revokedAt)} />
                              </td>
                              <td className="admin-table__quiet" data-label="Reviewer">
                                {row.reviewedByName ?? "—"}
                              </td>
                              <td className="admin-table__quiet" data-label="Date">
                                {formatDate(row.createdAt)}
                              </td>
                              <td className="admin-table__actions">
                                <button
                                  type="button"
                                  className="admin-btn admin-btn--quiet admin-btn--sm"
                                  onClick={() => setReceipt({ kind: "subscription", row })}
                                >
                                  <ReceiptText size={13} /> Receipt
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}

                {payTab === "orders" &&
                  (profile.courseOrders.length === 0 ? (
                    <AdminEmpty
                      icon={<BookOpen size={18} />}
                      title="No course purchases"
                      hint="Single courses and extra downloads appear here."
                    />
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Course</th>
                            <th className="admin-table__num">Amount</th>
                            <th>Status</th>
                            <th>Reviewer</th>
                            <th>Date</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {profile.courseOrders.map((row) => (
                            <tr key={row.id}>
                              <td data-role="head">
                                <span className="admin-cell-title">{row.course.title}</span>
                                <span className="admin-cell-sub" style={{ display: "block" }}>
                                  {row.kind === "extra_download" ? "Extra download" : "Course purchase"}
                                  {row.access ? ` · access ${row.access.status}` : ""}
                                </span>
                              </td>
                              <td className="admin-table__num" data-label="Amount">
                                <strong>{money(row.actualAmount ?? row.amountEtb)} {row.actualCurrency ?? row.currency}</strong>
                                {row.actualAmount !== null && row.actualAmount !== row.amountEtb && (
                                  <span className="admin-cell-sub" style={{ display: "block" }}>price {money(row.amountEtb)}</span>
                                )}
                              </td>
                              <td data-label="Status">
                                <PaymentStatus status={row.status} />
                              </td>
                              <td className="admin-table__quiet" data-label="Reviewer">
                                {row.reviewedByName ?? "—"}
                              </td>
                              <td className="admin-table__quiet" data-label="Date">
                                {formatDate(row.createdAt)}
                              </td>
                              <td className="admin-table__actions">
                                <button
                                  type="button"
                                  className="admin-btn admin-btn--quiet admin-btn--sm"
                                  onClick={() => setReceipt({ kind: "order", row })}
                                >
                                  <ReceiptText size={13} /> Receipt
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}

                {payTab === "redeem" &&
                  (profile.redemptions.length === 0 ? (
                    <AdminEmpty
                      icon={<Sparkles size={18} />}
                      title="No redeem codes"
                      hint="Codes this account has redeemed appear here."
                    />
                  ) : (
                    <div className="admin-list">
                      {profile.redemptions.map((r) => (
                        <div key={r.id} className="admin-row">
                          <div className="admin-row__main">
                            <span className="admin-row__title">{r.planLabel}</span>
                            <span className="admin-row__meta">
                              Code {r.code} · used {r.usedCount}/{r.maxUses} · {formatDate(r.redeemedAt)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ))}
              </div>
            )}

            {tab === "access" &&
              (profile.courseAccess.length === 0 ? (
                <AdminEmpty
                  icon={<LockKeyhole size={18} />}
                  title="No course access grants"
                  hint="A purchase, Premium download or staff grant would appear here."
                />
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Course</th>
                        <th>Source</th>
                        <th>Status</th>
                        <th>Starts</th>
                        <th>Ends</th>
                      </tr>
                    </thead>
                    <tbody>
                      {profile.courseAccess.map((row) => (
                        <tr key={row.id}>
                          <td data-role="head">
                            <span className="admin-cell-title">{row.course.title}</span>
                            <span className="admin-cell-sub" style={{ display: "block" }}>
                              {row.downloadAllowed ? "Download allowed" : "Download blocked"}
                            </span>
                          </td>
                          <td className="admin-table__quiet" data-label="Source">
                            {sourceLabel(row.source)}
                          </td>
                          <td data-label="Status">
                            <AccessStatus row={row} />
                          </td>
                          <td className="admin-table__quiet" data-label="Starts">
                            {formatDate(row.startsAt)}
                          </td>
                          <td className="admin-table__quiet" data-label="Ends">
                            {row.expiresAt ? formatDate(row.expiresAt) : "No end date"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}

            {tab === "activity" && (
              <div>
                <div className="admin-activity-toolbar">
                  <span>
                    Newest first · {profile.history.length} events
                    {counts.downloads > profile.downloads.length
                      ? ` · ${profile.downloads.length} most recent downloads shown`
                      : ""}
                  </span>
                </div>
                <div className="admin-timeline">
                  {profile.history.map((event) => (
                    <HistoryRow key={event.id} event={event} />
                  ))}
                </div>
                {profile.reviews.length > 0 && (
                  <div className="admin-card__head" style={{ borderTop: "1px solid var(--adm-line)" }}>
                    <h3>
                      <Star size={13} /> Reviews
                    </h3>
                    <span className="admin-section-head__hint">{profile.reviews.length} shown</span>
                  </div>
                )}
                {profile.reviews.slice(0, 20).map((r) => (
                  <div key={r.id} className="admin-row admin-row--top">
                    <div className="admin-row__main">
                      <Link href={`/admin/courses/detail?slug=${r.course.slug}`} className="admin-row__title">
                        {r.course.title}
                      </Link>
                      <ExpandableText text={r.body} className="admin-row__body" />
                      <div className="admin-row__meta">
                        {relativeTime(r.createdAt)} · {r.upvoteCount} upvotes · {r.replyCount} replies
                        {r.containsSpoilers && " · flagged spoilers"}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {tab === "support" &&
              (profile.tickets.length === 0 ? (
                <AdminEmpty
                  icon={<LifeBuoy size={18} />}
                  title="No support tickets"
                  hint="Messages this account sent to support appear here."
                />
              ) : (
                <div className="admin-list">
                  {profile.tickets.map((t) => (
                    <div key={t.id} className="admin-row">
                      <div className="admin-row__main">
                        <span className="admin-row__title">
                          {t.subject || "Support conversation"}
                          {t.priority === "high" && (
                            <span className="admin-badge admin-badge--warn" style={{ marginLeft: 6 }}>
                              High
                            </span>
                          )}
                        </span>
                        <span className="admin-row__meta">
                          {t.status} · {t._count.messages} message{t._count.messages === 1 ? "" : "s"} · opened{" "}
                          {formatDate(t.createdAt)}
                          {t.repliedAt ? ` · replied ${formatDate(t.repliedAt)}` : ""}
                        </span>
                      </div>
                      <Link href="/admin/support" className="admin-btn admin-btn--quiet admin-btn--sm">
                        Open queue
                      </Link>
                    </div>
                  ))}
                </div>
              ))}
          </div>
        </div>

        {/* ---- Right column ---- */}
        <div className="admin-stack">
          <div className="admin-card">
            <h3>Account</h3>
            <dl className="admin-kv">
              <dt>Account state</dt>
              <dd>
                <AccountStateBadge state={user.state} />
              </dd>
              <dt>Plan</dt>
              <dd>{premiumLabel}</dd>
              <dt>Expiry</dt>
              <dd>{premium.expiresAt ? formatDate(premium.expiresAt) : premium.active ? "No end date" : "—"}</dd>
              <dt>Role</dt>
              <dd>
                {user.isStaff ? (
                  <span className="admin-status admin-status--good">
                    <ShieldCheck size={12} /> Staff
                  </span>
                ) : (
                  <span className="admin-status admin-status--idle">
                    <ShieldOff size={12} /> Member
                  </span>
                )}
              </dd>
              <dt>Email</dt>
              <dd>
                {user.isVerified ? (
                  <span className="admin-status admin-status--good">
                    <BadgeCheck size={12} /> Verified
                  </span>
                ) : (
                  <span className="admin-status admin-status--idle">Never verified</span>
                )}
              </dd>
              <dt>Joined</dt>
              <dd>{formatDate(user.createdAt)}</dd>
              <dt>Last update</dt>
              <dd>{formatDate(user.updatedAt)}</dd>
              <dt>Onboarding</dt>
              <dd>{user.onboardedAt ? `Finished ${formatDate(user.onboardedAt)}` : "Not finished"}</dd>
              {(user.department || user.university || user.yearOfStudy) && (
                <>
                  <dt>Study</dt>
                  <dd>
                    {[user.department, user.university, user.yearOfStudy ? `Year ${user.yearOfStudy}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </dd>
                </>
              )}
              <dt>Telegram</dt>
              <dd>
                {user.telegramId ? (
                  user.telegramUsername ? (
                    `@${user.telegramUsername}`
                  ) : (
                    user.telegramId
                  )
                ) : (
                  "Not connected"
                )}
              </dd>
              <dt>Sign-in links</dt>
              <dd>
                {[user.googleLinked ? "Google" : null, user.githubLinked ? "GitHub" : null]
                  .filter(Boolean)
                  .join(" · ") || "Email only"}
              </dd>
              <dt>User id</dt>
              <dd>
                <button
                  type="button"
                  className="admin-btn admin-btn--quiet admin-btn--sm"
                  onClick={() => copy(user.id, "User id")}
                  style={{ fontFamily: "var(--app-font-mono)", fontSize: 11 }}
                >
                  {user.id}
                </button>
              </dd>
            </dl>
          </div>

          <div className="admin-card">
            <h3>
              <MonitorSmartphone size={13} /> Sessions
            </h3>
            <p className="page-desc" style={{ marginTop: 0 }}>
              {profile.sessions.active} active of {profile.sessions.total} · banning or suspending ends all of them.
            </p>
            {profile.sessions.recent.length === 0 ? (
              <p className="admin-row__meta">No sessions recorded.</p>
            ) : (
              <div className="admin-list">
                {profile.sessions.recent.map((s) => (
                  <div key={s.id} className="admin-session-row">
                    <span className={`admin-dot ${s.active ? "admin-dot--good" : ""}`} />
                    <span style={{ minWidth: 0 }}>
                      <strong>{s.device || "Unknown device"}</strong>
                      <span className="admin-row__meta">
                        {s.active ? "active" : "ended"} · {relativeTime(s.createdAt)}
                        {s.ip ? ` · ${s.ip}` : ""}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="admin-card">
            <h3>
              <GraduationCap size={13} /> Engagement
            </h3>
            <dl className="admin-kv">
              <dt>Downloads</dt>
              <dd>{counts.downloads.toLocaleString("en-US")}</dd>
              <dt>Reviews</dt>
              <dd>{counts.reviews.toLocaleString("en-US")}</dd>
              <dt>Lists</dt>
              <dd>{counts.lists.toLocaleString("en-US")}</dd>
              <dt>Certificates</dt>
              <dd>{counts.certificates.toLocaleString("en-US")}</dd>
              <dt>Support tickets</dt>
              <dd>{counts.supportTickets.toLocaleString("en-US")}</dd>
              <dt>Access grants</dt>
              <dd>
                {counts.activeCourseAccess} active / {counts.courseAccess} total
              </dd>
            </dl>
          </div>

          <div className="admin-card">
            <h3>Recent downloads</h3>
            {profile.downloads.length === 0 ? (
              <p className="admin-row__meta">No downloads recorded.</p>
            ) : (
              <div className="admin-list">
                {profile.downloads.slice(0, 6).map((d) => (
                  <div key={d.id} className="admin-row">
                    <div className="admin-row__main">
                      <span className="admin-row__title">{d.course.title}</span>
                      <span className="admin-row__meta">
                        {[d.lesson?.title, d.method, d.quality, relativeTime(d.createdAt)]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ---- Receipt dialog: never expand the row ---- */}
      <Modal
        open={Boolean(receipt)}
        onClose={() => setReceipt(null)}
        title={
          receipt?.kind === "subscription"
            ? `${receipt.row.planLabel} — Premium payment`
            : receipt?.kind === "order"
              ? receipt.row.course.title
              : ""
        }
        subtitle={receipt ? `${receipt.kind === "order" ? "Course purchase" : "Plan payment"} · ${receipt.row.id}` : undefined}
        width={640}
        footer={
          <div className="sheet-foot__row">
            <button type="button" className="admin-btn" onClick={() => setReceipt(null)}>
              Close
            </button>
          </div>
        }
      >
        {receipt && <ReceiptBody receipt={receipt} />}
      </Modal>

      {/* ---- Moderation dialog: every action needs a reason when destructive ---- */}
      <Modal
        open={Boolean(action)}
        onClose={() => {
          if (!busy) setAction(null);
        }}
        title={action?.title}
        subtitle={action ? user.email : undefined}
        width={520}
        footer={
          <div className="sheet-foot__row">
            <button
              type="button"
              className={`admin-btn ${action?.tone === "danger" ? "admin-btn--danger-solid" : ""}`}
              disabled={busy}
              onClick={runAction}
            >
              {busy ? "Working…" : action?.confirm}
            </button>
            <button type="button" className="admin-btn admin-btn--quiet" disabled={busy} onClick={() => setAction(null)}>
              Cancel
            </button>
          </div>
        }
      >
        {action && (
          <div className="admin-stack">
            <p className="sheet-lead">{action.lead}</p>
            {action.needsReason ? (
              <label className="admin-label">
                Reason (shown in the account history)
                <textarea
                  className="admin-input"
                  rows={3}
                  value={reason}
                  autoFocus
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="What happened, and what did you check?"
                />
              </label>
            ) : (
              <p className="admin-notice">
                This is logged in the admin audit trail with your account and the current time.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

function ReceiptBody({ receipt }: { receipt: Receipt }) {
  if (receipt.kind === "subscription") {
    const r = receipt.row;
    return (
      <div className="admin-receipt">
        <div className="admin-receipt__amount">
          <span>{r.status === "approved" ? "Actually paid" : "Amount"}</span>
          <strong>
            {money(r.actualAmount ?? r.amount)} {r.actualCurrency ?? r.currency}
          </strong>
          {r.actualAmount !== null && r.actualAmount !== r.amount && (
            <small>
              Price charged {money(r.amount)} {r.currency}
            </small>
          )}
          {r.status !== "approved" && (
            <small>
              {r.actualAmount !== null
                ? "Reported received, but this payment is not settled."
                : "Requested amount — this payment is not settled."}
            </small>
          )}
        </div>
        <dl className="admin-kv">
          <dt>Status</dt>
          <dd>
            <PaymentStatus status={r.status} revoked={Boolean(r.revokedAt)} />
          </dd>
          <dt>Plan</dt>
          <dd>{r.planLabel}</dd>
          <dt>Rail</dt>
          <dd>{r.paymentRail ?? r.paymentMethod}</dd>
          <dt>Method</dt>
          <dd>{r.paymentMethod}</dd>
          <dt>Submitted</dt>
          <dd>{formatDateTime(r.createdAt)}</dd>
          <dt>Reviewed by</dt>
          <dd>
            {r.reviewedByName ?? "—"}
            {r.reviewedAt ? ` · ${formatDateTime(r.reviewedAt)}` : ""}
          </dd>
          <dt>Paid period</dt>
          <dd>
            {r.periodStart ? formatDate(r.periodStart) : "—"} → {r.periodEnd ? formatDate(r.periodEnd) : "—"}
          </dd>
          <dt>Reference</dt>
          <dd>{r.txReference ?? r.tikur?.reference ?? "—"}</dd>
          {r.rejectionReason && (
            <>
              <dt>Rejection reason</dt>
              <dd>{r.rejectionReason}</dd>
            </>
          )}
          {r.pendingReason && (
            <>
              <dt>Pending reason</dt>
              <dd>{r.pendingReason}</dd>
            </>
          )}
          {r.revokedAt && (
            <>
              <dt>Revoked</dt>
              <dd>
                {formatDateTime(r.revokedAt)} · {r.revokedByName ?? "staff"}
                {r.revokeReason ? ` — ${r.revokeReason}` : ""}
              </dd>
            </>
          )}
        </dl>
        {r.references.length > 0 && (
          <div>
            <span className="admin-kv-label">Submitted references</span>
            <ul className="admin-receipt__refs">
              {r.references.map((ref) => (
                <li key={ref.id}>
                  <code>{ref.reference}</code> · {ref.verified ? "verified" : "unverified"} ·{" "}
                  {formatDateTime(ref.submittedAt)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {r.tikur && (
          <div>
            <span className="admin-kv-label">Gateway</span>
            <dl className="admin-kv">
              <dt>Payment no.</dt>
              <dd>{r.tikur.paymentNumber}</dd>
              <dt>Gateway status</dt>
              <dd>{r.tikur.status}</dd>
              <dt>Payer</dt>
              <dd>{r.tikur.payerName ?? "—"}</dd>
              <dt>Bank</dt>
              <dd>{r.tikur.bankCode ?? "—"}</dd>
              <dt>Verified</dt>
              <dd>{r.tikur.verifiedAt ? formatDateTime(r.tikur.verifiedAt) : "—"}</dd>
            </dl>
          </div>
        )}
        <Metadata value={r.gatewayMetadata} />
      </div>
    );
  }

  const r = receipt.row;
  return (
    <div className="admin-receipt">
      <div className="admin-receipt__amount">
        <span>{r.status === "approved" ? "Actually paid" : "Amount"}</span>
        <strong>
          {money(r.actualAmount ?? r.amountEtb)} {r.actualCurrency ?? r.currency}
        </strong>
        {r.actualAmount !== null && r.actualAmount !== r.amountEtb && (
          <small>
            Price charged {money(r.amountEtb)} {r.currency}
          </small>
        )}
        {r.status !== "approved" && (
          <small>
            {r.actualAmount !== null
              ? "Reported received, but this payment is not settled."
              : "Requested amount — this payment is not settled."}
          </small>
        )}
      </div>
      <dl className="admin-kv">
        <dt>Status</dt>
        <dd>
          <PaymentStatus status={r.status} />
        </dd>
        <dt>Course</dt>
        <dd>{r.course.title}</dd>
        <dt>Kind</dt>
        <dd>{r.kind === "extra_download" ? "Extra download" : "Course purchase"}</dd>
        <dt>Access</dt>
        <dd>
          {r.access
            ? `${r.access.status} · ${r.access.source} · ${r.access.expiresAt ? formatDate(r.access.expiresAt) : "no end date"}`
            : `Not granted · ${r.accessDays} days on approval`}
        </dd>
        <dt>Rail</dt>
        <dd>{r.paymentRail ?? r.paymentMethod}</dd>
        <dt>Submitted</dt>
        <dd>{formatDateTime(r.createdAt)}</dd>
        <dt>Reviewed by</dt>
        <dd>
          {r.reviewedByName ?? "—"}
          {r.reviewedAt ? ` · ${formatDateTime(r.reviewedAt)}` : ""}
        </dd>
        <dt>Reference</dt>
        <dd>{r.tikur?.reference ?? "—"}</dd>
        {r.rejectionReason && (
          <>
            <dt>Rejection reason</dt>
            <dd>{r.rejectionReason}</dd>
          </>
        )}
        {r.pendingReason && (
          <>
            <dt>Pending reason</dt>
            <dd>{r.pendingReason}</dd>
          </>
        )}
      </dl>
      {r.tikur && (
        <div>
          <span className="admin-kv-label">Gateway</span>
          <dl className="admin-kv">
            <dt>Payment no.</dt>
            <dd>{r.tikur.paymentNumber}</dd>
            <dt>Gateway status</dt>
            <dd>{r.tikur.status}</dd>
            <dt>Payer</dt>
            <dd>{r.tikur.payerName ?? "—"}</dd>
            <dt>Bank</dt>
            <dd>{r.tikur.bankCode ?? "—"}</dd>
            <dt>Verified</dt>
            <dd>{r.tikur.verifiedAt ? formatDateTime(r.tikur.verifiedAt) : "—"}</dd>
          </dl>
        </div>
      )}
      <Metadata value={r.gatewayMetadata} />
    </div>
  );
}

function Metadata({ value }: { value: unknown }) {
  if (!value) return null;
  return (
    <details className="admin-receipt__meta">
      <summary>Gateway metadata</summary>
      <pre className="admin-pre">{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

function SummaryTile({
  icon,
  label,
  value,
  hint,
  tone = "plain",
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint: string;
  tone?: "plain" | "violet" | "warn" | "good";
}) {
  return (
    <div className={`admin-summary-tile admin-summary-tile--${tone}`}>
      <span className="admin-summary-tile__icon">{icon}</span>
      <span className="admin-summary-tile__label">{label}</span>
      <strong className="admin-summary-tile__value">{value}</strong>
      <span className="admin-summary-tile__hint">{hint}</span>
    </div>
  );
}

function AccountStateBadge({ state }: { state: string }) {
  if (state === "banned")
    return (
      <span className="admin-badge admin-badge--red">
        <Ban size={11} /> Banned
      </span>
    );
  if (state === "suspended")
    return (
      <span className="admin-badge admin-badge--warn">
        <PauseCircle size={11} /> Suspended
      </span>
    );
  return (
    <span className="admin-badge admin-badge--green">
      <BadgeCheck size={11} /> Active
    </span>
  );
}

function PremiumBadge({ label, active, revoked }: { label: string; active: boolean; revoked: boolean }) {
  if (active)
    return (
      <span className="admin-badge admin-badge--violet">
        <Crown size={11} /> {label}
      </span>
    );
  if (revoked)
    return (
      <span className="admin-badge admin-badge--red">
        <ShieldAlert size={11} /> {label}
      </span>
    );
  return (
    <span className="admin-badge admin-badge--gray">
      <Crown size={11} /> {label}
    </span>
  );
}

function PaymentStatus({ status, revoked }: { status: string; revoked?: boolean }) {
  if (revoked)
    return (
      <span className="admin-status admin-status--bad">
        <ShieldAlert size={12} /> Revoked
      </span>
    );
  if (status === "approved")
    return (
      <span className="admin-status admin-status--good">
        <BadgeCheck size={12} /> Approved
      </span>
    );
  if (status === "rejected")
    return (
      <span className="admin-status admin-status--bad">
        <UserX size={12} /> Rejected
      </span>
    );
  if (status === "refunded") return <span className="admin-status admin-status--warn">Refunded</span>;
  if (status === "expired") return <span className="admin-status admin-status--idle">Expired</span>;
  return <span className="admin-status admin-status--warn">Pending</span>;
}

function AccessStatus({ row }: { row: AdminUserCourseAccess }) {
  if (row.status === "revoked")
    return <span className="admin-status admin-status--bad">Revoked</span>;
  if (row.status === "expired" || (row.expiresAt && new Date(row.expiresAt) <= new Date()))
    return <span className="admin-status admin-status--idle">Expired</span>;
  return (
    <span className="admin-status admin-status--good">
      <BadgeCheck size={12} /> Active
    </span>
  );
}

const EVENT_ICONS: Record<string, ReactNode> = {
  account: <UserCheck size={13} />,
  premium: <Crown size={13} />,
  purchase: <BookOpen size={13} />,
  "extra-download": <Download size={13} />,
  access: <LockKeyhole size={13} />,
  redeem: <Sparkles size={13} />,
  review: <Star size={13} />,
  download: <Download size={13} />,
  certificate: <FileBadge size={13} />,
  support: <LifeBuoy size={13} />,
  moderation: <ShieldAlert size={13} />,
};

function HistoryRow({ event }: { event: AdminUserHistoryEvent }) {
  return (
    <div className="admin-event" data-kind={event.kind}>
      <span className="admin-event__icon">{EVENT_ICONS[event.kind] ?? <History size={13} />}</span>
      <div className="admin-event__body">
        <div className="admin-event__title">
          {event.title}
          {event.status && <span className="admin-event__status">{event.status}</span>}
        </div>
        {event.detail && <div className="admin-event__detail">{event.detail}</div>}
      </div>
      <time className="admin-event__time" title={formatDateTime(event.at)}>
        {relativeTime(event.at)}
      </time>
    </div>
  );
}

function money(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function moneyText(byCurrency: Record<string, number>) {
  const entries = Object.entries(byCurrency).filter(([, amount]) => amount > 0);
  if (!entries.length) return "—";
  return entries.map(([currency, amount]) => `${money(amount)} ${currency}`).join(" · ");
}

function planText(id: string) {
  return id.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function sourceLabel(kind: string) {
  if (kind === "subscription") return "Plan payment";
  if (kind === "redemption") return "Redeem code";
  if (kind === "manual") return "Staff grant";
  if (kind === "revoked") return "Revoked";
  if (kind === "purchase") return "Course purchase";
  if (kind === "extra_download") return "Extra download";
  if (kind === "admin") return "Staff grant";
  if (kind === "gift") return "Gift";
  if (kind === "referral_token") return "Referral";
  return planText(kind);
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
