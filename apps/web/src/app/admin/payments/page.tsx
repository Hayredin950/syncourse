"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { BadgeCheck, CheckCheck, CreditCard, ReceiptText, RotateCcw, Search } from "lucide-react";
import { get, patch, post } from "@/lib/api";
import type { AdminPaymentRow } from "@/lib/types";
import { formatDate } from "@/lib/format";
import { moneyByCurrency, relativeTime } from "@/lib/metrics";
import { useAdminToast } from "@/components/admin/AdminToast";
import AdminEmpty from "@/components/admin/AdminEmpty";
import ConfirmButton from "@/components/admin/ConfirmButton";
import Pagination, { clampPage } from "@/components/admin/Pagination";
import Modal from "@/components/Modal";


type PlanPrice = {
  id: string;
  name: string;
  durationDays: number;
  priceEtb: number;
  priceUsd: number;
  weeklyEtb: number;
  isBestValue: boolean;
  defaultPriceEtb: number;
  defaultPriceUsd: number;
  defaultWeeklyEtb: number;
  updatedAt: string | null;
  updatedBy: string | null;
};

type PlanDraft = {
  priceEtb: string;
  priceUsd: string;
  weeklyEtb: string;
  isBestValue: boolean;
};

type PricingOverview = {
  plans: PlanPrice[];
  phase: "founding" | "standard";
  founding: {
    endsAt: string | null;
    paidCount: number;
    maxPaid: number;
    closedBy: "date" | "count" | null;
  };
};

export default function AdminPayments() {
  const toast = useAdminToast();
  const [payments, setPayments] = useState<AdminPaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("pending");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<AdminPaymentRow | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [tab, setTab] = useState<"payments" | "pricing">("payments");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(25);
  const [pricing, setPricing] = useState<PlanPrice[]>([]);
  const [pricingPhase, setPricingPhase] = useState<PricingOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<string, PlanDraft>>({});
  const [pricingBusy, setPricingBusy] = useState<string | null>(null);
  const [pricingError, setPricingError] = useState("");

  const applyPricing = (overview: PricingOverview) => {
    const rows = overview.plans;
    setPricingPhase(overview);
    setPricing(rows);
    setDrafts(
      Object.fromEntries(
        rows.map((row) => [
          row.id,
          {
            priceEtb: String(row.priceEtb),
            priceUsd: String(row.priceUsd),
            weeklyEtb: String(row.weeklyEtb),
            isBestValue: row.isBestValue,
          },
        ]),
      ),
    );
  };

  useEffect(() => {
    get<PricingOverview>("/admin/plan-pricing")
      .then(applyPricing)
      .catch((e) => setPricingError(e instanceof Error ? e.message : "Could not load prices"));
  }, []);

  const savePrice = async (row: PlanPrice) => {
    const draft = drafts[row.id];
    if (!draft) return;
    setPricingBusy(row.id);
    setPricingError("");
    try {
      const res = await patch<PricingOverview>(`/admin/plan-pricing/${row.id}`, {
        priceEtb: Number(draft.priceEtb),
        priceUsd: Number(draft.priceUsd),
        weeklyEtb: Number(draft.weeklyEtb),
        isBestValue: draft.isBestValue,
      });
      applyPricing(res);
      toast.success(`${row.name} now costs ${Number(draft.priceEtb).toLocaleString("en-US")} ETB — live everywhere.`);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not save the price";
      setPricingError(message);
      toast.error(message);
    } finally {
      setPricingBusy(null);
    }
  };

  const resetPrice = async (row: PlanPrice) => {
    setPricingBusy(row.id);
    setPricingError("");
    try {
      const res = await post<PricingOverview>(`/admin/plan-pricing/${row.id}/reset`);
      applyPricing(res);
      toast.info(`${row.name} is back to the default price.`);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not reset the price";
      setPricingError(message);
      toast.error(message);
    } finally {
      setPricingBusy(null);
    }
  };

  useEffect(() => {
    get<AdminPaymentRow[]>("/admin/payments")
      .then(setPayments)
      .catch((e) => toast.error(e.message))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(
    () => ({
      pending: payments.filter((p) => p.status === "pending").length,
      approved: payments.filter((p) => p.status === "approved").length,
      rejected: payments.filter((p) => p.status === "rejected").length,
    }),
    [payments],
  );

  const approvedValue = useMemo(
    () => moneyByCurrency(payments.filter((p) => p.status === "approved")),
    [payments],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return payments.filter((p) => {
      const refs = p.references.map((r) => r.reference).join(" ");
      if (q && !`${p.user.name} ${p.user.email} ${p.txReference ?? ""} ${refs}`.toLowerCase().includes(q)) return false;
      if (scope !== "all" && p.status !== scope) return false;
      return true;
    });
  }, [payments, query, scope]);

  const safePage = clampPage(page, filtered.length, perPage);
  const visible = filtered.slice((safePage - 1) * perPage, safePage * perPage);
  // The row stays a row. Everything a reviewer needs lives in one dialog, so
  // opening a payment never reflows the queue or hides the next decision.
  const detail = detailId ? payments.find((p) => p.id === detailId) ?? null : null;

  const review = async (
    p: AdminPaymentRow,
    status: "approved" | "rejected",
    reason?: string,
  ): Promise<boolean> => {
    // A rejection always carries a reason. Opening the dialog instead of a
    // browser prompt keeps the decision inside the same admin surface and lets
    // the reviewer read the payment they are about to reject.
    if (status === "rejected" && !reason) {
      setRejectReason("");
      setRejecting(p);
      return false;
    }
    setBusyId(p.id);
    try {
      const res = await patch<{ status: string; message: string }>(`/admin/payments/${p.id}`, {
        status,
        ...(reason ? { reason } : {}),
      });
      setPayments((prev) =>
        prev.map((x) =>
          x.id === p.id
            ? {
                ...x,
                status: res.status,
                ...(status === "rejected"
                  ? { rejectionReason: reason ?? null, pendingReason: null }
                  : {
                      actualAmount: x.actualAmount ?? x.amount,
                      actualCurrency: x.actualCurrency ?? x.currency,
                      pendingReason: null,
                    }),
              }
            : x,
        ),
      );
      if (status === "approved") toast.success(res.message);
      else toast.info(res.message);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update that payment");
      return false;
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="admin-page-head">
        <div>
          <h1>Payments</h1>
          <p className="page-desc">
            {counts.pending === 0
              ? "The queue is clear."
              : `${counts.pending} awaiting confirmation. Approving upgrades the account to Premium automatically.`}
          </p>
        </div>
      </div>

      <div className="admin-tabs" role="tablist" aria-label="Payments sections">
        {([
          ["payments", "Payments", `${counts.pending} awaiting review`],
          ["pricing", "Premium pricing", "What every plan costs"],
        ] as const).map(([id, label, hint]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? "active" : ""}
            onClick={() => setTab(id)}
          >
            <strong>{label}</strong>
            <small>{hint}</small>
          </button>
        ))}
      </div>

      {tab === "pricing" && (
      <>
      <div className="admin-section-head" style={{ marginTop: 4 }}>
        <h2>Premium pricing</h2>
        <span className="admin-section-head__hint">
          What every member is charged. Saving applies to the web, the app and the checkout at once — no deploy.
        </span>
      </div>
      <div className="admin-card" style={{ padding: 16, marginBottom: 18 }}>
        {pricingError && (
          <p className="admin-dim" style={{ marginTop: 0, color: "var(--destructive, #d9534f)" }} role="alert">
            {pricingError}
          </p>
        )}
        {pricingPhase && (
          <div
            className="admin-inline"
            style={{
              justifyContent: "space-between",
              gap: 12,
              padding: "10px 12px",
              marginBottom: 12,
              borderRadius: 8,
              background: "hsl(var(--muted) / .35)",
              flexWrap: "wrap",
            }}
          >
            <span className="admin-inline" style={{ gap: 8 }}>
              <strong>{pricingPhase.phase === "founding" ? "Founding price" : "Standard price"}</strong>
              <span className="admin-dim">
                {pricingPhase.phase === "founding"
                  ? pricingPhase.founding.endsAt
                    ? `Ends ${formatDate(pricingPhase.founding.endsAt)} or at ${pricingPhase.founding.maxPaid} paid customers.`
                    : `Ends at ${pricingPhase.founding.maxPaid} paid customers (no deadline set).`
                  : pricingPhase.founding.closedBy === "date"
                    ? "The launch deadline passed, so the standard book is live."
                    : "The paid-customer cap was reached, so the standard book is live."}
              </span>
            </span>
            <span className="admin-dim" style={{ fontSize: 11 }}>
              {pricingPhase.founding.paidCount.toLocaleString("en-US")} / {pricingPhase.founding.maxPaid.toLocaleString("en-US")} paid
            </span>
          </div>
        )}
        {pricing.length === 0 && !pricingError && <span className="admin-skeleton" style={{ height: 90, display: "block" }} />}
        <div className="admin-grid" style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
          {pricing.map((row) => {
            const draft = drafts[row.id];
            if (!draft) return null;
            const changed =
              row.priceEtb !== row.defaultPriceEtb ||
              row.priceUsd !== row.defaultPriceUsd ||
              row.weeklyEtb !== row.defaultWeeklyEtb;
            const busy = pricingBusy === row.id;
            return (
              <div key={row.id} className="admin-card admin-card--flush" style={{ padding: 14 }}>
                <div className="admin-inline" style={{ justifyContent: "space-between", marginBottom: 8 }}>
                  <strong>{row.name}</strong>
                  <span className="admin-dim">{row.durationDays} days</span>
                </div>
                <div className="admin-field">
                  <label className="admin-label" htmlFor={`etb-${row.id}`}>
                    Price (ETB)
                  </label>
                  <input
                    id={`etb-${row.id}`}
                    className="admin-input"
                    type="number"
                    min={1}
                    value={draft.priceEtb}
                    onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: { ...draft, priceEtb: e.target.value } }))}
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label" htmlFor={`usd-${row.id}`}>
                    Price (USD)
                  </label>
                  <input
                    id={`usd-${row.id}`}
                    className="admin-input"
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.priceUsd}
                    onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: { ...draft, priceUsd: e.target.value } }))}
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label" htmlFor={`weekly-${row.id}`}>
                    Works out to (ETB / week)
                  </label>
                  <input
                    id={`weekly-${row.id}`}
                    className="admin-input"
                    type="number"
                    min={0}
                    value={draft.weeklyEtb}
                    onChange={(e) => setDrafts((d) => ({ ...d, [row.id]: { ...draft, weeklyEtb: e.target.value } }))}
                  />
                </div>
                <label className="admin-inline" style={{ gap: 8, margin: "6px 0 10px", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={draft.isBestValue}
                    onChange={(e) =>
                      setDrafts((d) => ({
                        ...d,
                        [row.id]: { ...draft, isBestValue: e.target.checked },
                      }))
                    }
                  />
                  <span>Show “best value” badge</span>
                </label>
                <div className="admin-inline" style={{ justifyContent: "space-between", gap: 8 }}>
                  <button type="button" className="admin-btn admin-btn--primary admin-btn--sm" disabled={busy} onClick={() => savePrice(row)}>
                    {busy ? "Saving…" : "Save price"}
                  </button>
                  {changed && (
                    <button type="button" className="admin-btn admin-btn--ghost admin-btn--sm" disabled={busy} onClick={() => resetPrice(row)}>
                      <RotateCcw size={12} /> Default
                    </button>
                  )}
                </div>
                <p className="admin-dim" style={{ margin: "8px 0 0", fontSize: 11 }}>
                  {changed ? "Changed from " : "Default "}
                  {row.defaultPriceEtb.toLocaleString("en-US")} ETB
                  {row.updatedAt ? ` · saved ${relativeTime(row.updatedAt)}` : ""}
                </p>
              </div>
            );
          })}
        </div>
        <p className="admin-section-head__hint" style={{ margin: "12px 0 0", maxWidth: 760, lineHeight: 1.6 }}>
          Plan names and lengths are fixed. Only prices and the badge change here. A new price is used for the next
          checkout; existing passes keep the period they already paid for.
        </p>
      </div>
      </>
      )}

      {tab === "payments" && (
      <>
      <div className="admin-minitiles" style={{ marginBottom: 14 }}>
        <div className={`admin-minitile ${counts.pending > 0 ? "admin-minitile--attn" : ""}`}>
          <strong>{counts.pending.toLocaleString("en-US")}</strong>
          <span>Awaiting review</span>
        </div>
        <div className="admin-minitile">
          <strong>{counts.approved.toLocaleString("en-US")}</strong>
          <span>Approved</span>
        </div>
        <div className="admin-minitile">
          <strong style={{ fontSize: 14 }}>{approvedValue}</strong>
          <span>Approved value loaded</span>
        </div>
      </div>

      <div className="admin-toolbar">
        <span className="admin-search">
          <Search size={14} />
          <input
            className="admin-input"
            placeholder="Name, email or reference…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            aria-label="Search payments"
          />
        </span>
        <div className="admin-seg" role="group" aria-label="Filter payments">
          {[
            ["pending", `Pending${counts.pending ? ` (${counts.pending})` : ""}`],
            ["approved", "Approved"],
            ["rejected", "Rejected"],
            ["all", "All"],
          ].map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={scope === val}
              onClick={() => {
                setScope(val);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="admin-toolbar__count">
          {filtered.length === payments.length ? `${payments.length} loaded` : `${filtered.length} of ${payments.length}`}
        </span>
      </div>

      <div className="admin-card admin-card--flush">
        {loading &&
          Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="admin-row">
              <span className="admin-skeleton" style={{ height: 38, flex: 1 }} />
            </div>
          ))}
        {!loading && visible.length === 0 && (
          <AdminEmpty
            icon={scope === "pending" ? <CheckCheck size={18} /> : <CreditCard size={18} />}
            title={
              scope === "pending"
                ? "Nothing is waiting for review"
                : payments.length === 0
                  ? "No payments yet"
                  : "Nothing matches those filters"
            }
            hint={
              scope === "pending"
                ? "An empty queue is the goal — every upgrade request has been answered."
                : payments.length === 0
                  ? "Manual transfers land here the moment a member submits one."
                  : "Search matches names, emails and transaction references."
            }
            action={scope === "pending" ? { label: "Show all payments", onClick: () => setScope("all") } : undefined}
          />
        )}
        {visible.map((p) => (
          <div key={p.id} className="admin-row admin-row--top">
            <div className="admin-row__main">
              <div className="admin-inline" style={{ gap: 7, flexWrap: "wrap" }}>
                <Link href={`/admin/users/detail?id=${p.user.id}`} className="admin-row__title">
                  {p.user.name}
                </Link>
                <span className="admin-dim">{p.user.email}</span>
                <PaymentStatus status={p.status} />
              </div>
              <div className="admin-row__meta">
                {p.planName.replace(/_/g, " ")} · {p.paymentMethod} · {p.amount.toLocaleString("en-US")} {p.currency} ·{" "}
                {relativeTime(p.createdAt)} <span className="admin-dim">({formatDate(p.createdAt)})</span>
              </div>
              {(p.txReference || p.references.length > 0) && (
                <div className="admin-row__meta" style={{ fontFamily: "var(--app-font-mono)" }}>
                  Ref {[p.txReference, ...p.references.map((r) => r.reference)].filter(Boolean).join(" · ")}
                </div>
              )}
              {p.user.telegramUsername && <div className="admin-row__meta">Telegram @{p.user.telegramUsername}</div>}
            </div>
            <div className="admin-row__actions">
              <button
                type="button"
                className="admin-btn admin-btn--quiet admin-btn--sm"
                onClick={() => setDetailId(p.id)}
              >
                <ReceiptText size={12} /> Details
              </button>
              {p.status === "pending" && (
                <>
                <ConfirmButton
                  label={busyId === p.id ? "Working…" : "Approve"}
                  question={
                    `Approve ${p.user.name}'s ${p.planName.replace(/_/g, " ")} payment of ` +
                    `${p.amount.toLocaleString("en-US")} ${p.currency}?` +
                    ([p.txReference, ...p.references.map((r) => r.reference)].filter(Boolean).length
                      ? ` Reference ${[p.txReference, ...p.references.map((r) => r.reference)].filter(Boolean).join(" · ")}.`
                      : "") +
                    " Premium is granted immediately; there is no undo here."
                  }
                  confirmLabel="Yes, approve"
                  busy={busyId === p.id}
                  icon={false}
                  className="admin-btn admin-btn--success admin-btn--sm"
                  confirmClassName="admin-btn admin-btn--success-solid"
                  onConfirm={() => void review(p, "approved")}
                />
                <button
                  type="button"
                  className="admin-btn admin-btn--danger admin-btn--sm"
                  disabled={busyId === p.id}
                  onClick={() => void review(p, "rejected")}
                >
                  Reject
                </button>
                </>
              )}
            </div>
          </div>
        ))}
        <Pagination
          page={safePage}
          perPage={perPage}
          total={filtered.length}
          onPage={setPage}
          onPerPage={setPerPage}
          noun="payments"
        />
      </div>

      <p className="admin-section-head__hint" style={{ marginTop: 10 }}>
        This list holds the 100 most recent payments, so the approved counts above describe what is loaded here rather
        than the whole ledger. The pending queue is complete as long as it stays under that mark.
      </p>
      </>
      )}

      <Modal
        open={!!detail}
        onClose={() => setDetailId(null)}
        title="Payment detail"
        subtitle={
          detail
            ? `${detail.user.name} · ${detail.planName.replace(/_/g, " ")} · ${formatDate(detail.createdAt)}`
            : undefined
        }
        width={720}
        footer={
          detail?.status === "pending" ? (
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", width: "100%" }}>
              <ConfirmButton
                label={busyId === detail.id ? "Working…" : "Approve payment"}
                question={`Approve ${detail.user.name}'s ${detail.planName.replace(/_/g, " ")} payment of ${detail.amount.toLocaleString("en-US")} ${detail.currency}? Premium is granted immediately.`}
                confirmLabel="Yes, approve"
                busy={busyId === detail.id}
                icon={false}
                className="admin-btn admin-btn--success admin-btn--sm"
                confirmClassName="admin-btn admin-btn--success-solid"
                onConfirm={() => void review(detail, "approved")}
              />
              <button
                type="button"
                className="admin-btn admin-btn--danger admin-btn--sm"
                disabled={busyId === detail.id}
                onClick={() => void review(detail, "rejected")}
              >
                Reject payment
              </button>
            </div>
          ) : undefined
        }
      >
        {detail && (
          <div>
            <div className="admin-inline" style={{ gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
              <PaymentStatus status={detail.status} />
              <span className="admin-dim">
                Created {formatDate(detail.createdAt)} · {relativeTime(detail.createdAt)}
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                gap: "14px 20px",
                marginBottom: 18,
              }}
            >
              <PaymentFact label="Account" value={`${detail.user.name} · ${detail.user.email}`} />
              <PaymentFact
                label="Telegram"
                value={detail.user.telegramUsername ? `@${detail.user.telegramUsername}` : "Not linked"}
              />
              <PaymentFact label="Plan" value={detail.planName.replace(/_/g, " ")} />
              <PaymentFact label="Checkout method" value={detail.paymentMethod} />
              <PaymentFact
                label="Price charged"
                value={`${detail.amount.toLocaleString("en-US")} ${detail.currency}`}
              />
              <PaymentFact
                label="Actually paid"
                value={
                  detail.actualAmount != null
                    ? `${detail.actualAmount.toLocaleString("en-US")} ${detail.actualCurrency ?? detail.currency}`
                    : "Not recorded yet"
                }
              />
              <PaymentFact label="Payment rail" value={detail.paymentRail ?? "Not reported"} />
              <PaymentFact
                label="Reviewer"
                value={
                  detail.reviewedAt
                    ? `${detail.reviewedByName ?? detail.reviewedBy} · ${relativeTime(detail.reviewedAt)}`
                    : "Automatic / not reviewed"
                }
              />
            </div>

            <div style={{ marginBottom: 18 }}>
              <span className="admin-dim" style={{ display: "block", fontSize: 10, textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 6 }}>
                References
              </span>
              <div className="admin-inline" style={{ gap: 6, flexWrap: "wrap", fontFamily: "var(--app-font-mono)", fontSize: 11 }}>
                {[detail.txReference, ...detail.references.map((r) => r.reference)]
                  .filter(Boolean)
                  .map((ref, i) => (
                    <span key={`${ref}-${i}`} className="admin-badge admin-badge--gray">
                      {ref}
                    </span>
                  ))}
                {!detail.txReference && detail.references.length === 0 && (
                  <span className="admin-dim">No receipt submitted yet.</span>
                )}
              </div>
            </div>

            {detail.pendingReason && (
              <div
                style={{
                  padding: "11px 13px",
                  marginBottom: 12,
                  border: "1px solid hsl(var(--accent) / .35)",
                  borderRadius: 8,
                  background: "hsl(var(--accent) / .08)",
                  fontSize: 12.5,
                  lineHeight: 1.6,
                }}
              >
                <strong>Why it is waiting:</strong> {detail.pendingReason}
              </div>
            )}
            {detail.rejectionReason && (
              <div
                style={{
                  padding: "11px 13px",
                  marginBottom: 12,
                  border: "1px solid #f0a08a55",
                  borderRadius: 8,
                  background: "#f0a08a12",
                  fontSize: 12.5,
                  lineHeight: 1.6,
                }}
              >
                <strong>Why it was rejected:</strong> {detail.rejectionReason}
              </div>
            )}

            {detail.tikur && (
              <div style={{ marginBottom: 16 }}>
                <span className="admin-dim" style={{ display: "block", fontSize: 10, textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 8 }}>
                  Gateway session
                </span>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
                    gap: "10px 20px",
                    padding: "12px 14px",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: 8,
                    background: "var(--s-1)",
                  }}
                >
                  <PaymentFact label="Payment number" value={detail.tikur.paymentNumber} mono />
                  <PaymentFact label="Gateway status" value={detail.tikur.status} />
                  <PaymentFact
                    label="Gateway amount"
                    value={`${detail.tikur.amount.toLocaleString("en-US")} ${detail.tikur.currency}`}
                  />
                  <PaymentFact label="Bank / rail code" value={detail.tikur.bankCode ?? "—"} />
                  <PaymentFact label="Payer name" value={detail.tikur.payerName ?? "—"} />
                  <PaymentFact label="Verification id" value={detail.tikur.verificationId ?? "—"} mono />
                  <PaymentFact
                    label="Verified at"
                    value={detail.tikur.verifiedAt ? formatDate(detail.tikur.verifiedAt) : "—"}
                  />
                  <PaymentFact
                    label="Session expires"
                    value={detail.tikur.expiresAt ? formatDate(detail.tikur.expiresAt) : "—"}
                  />
                </div>
              </div>
            )}

            <details>
              <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700 }}>
                Raw gateway metadata
              </summary>
              <pre
                style={{
                  margin: "8px 0 0",
                  padding: 10,
                  maxHeight: 260,
                  overflow: "auto",
                  background: "var(--s-1)",
                  border: "1px solid hsl(var(--border))",
                  borderRadius: 8,
                  fontSize: 10.5,
                  lineHeight: 1.55,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                {detail.gatewayMetadata != null || detail.tikur?.raw != null
                  ? JSON.stringify(detail.gatewayMetadata ?? detail.tikur?.raw, null, 2)
                  : "No gateway payload is stored for this payment."}
              </pre>
            </details>
          </div>
        )}
      </Modal>

      <Modal
        open={!!rejecting}
        onClose={() => setRejecting(null)}
        title="Reject this payment"
        subtitle={
          rejecting
            ? `${rejecting.user.name} · ${rejecting.planName.replace(/_/g, " ")} · ${rejecting.amount.toLocaleString(
                "en-US",
              )} ${rejecting.currency}`
            : undefined
        }
        width={520}
        footer={
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", width: "100%" }}>
            <button
              type="button"
              className="admin-btn admin-btn--ghost admin-btn--sm"
              onClick={() => setRejecting(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="admin-btn admin-btn--danger admin-btn--sm"
              disabled={!rejectReason.trim() || !!busyId}
              onClick={async () => {
                if (!rejecting) return;
                const ok = await review(rejecting, "rejected", rejectReason.trim());
                if (ok) setRejecting(null);
              }}
            >
              {busyId ? "Rejecting…" : "Reject payment"}
            </button>
          </div>
        }
      >
        <p className="admin-dim" style={{ marginTop: 0, lineHeight: 1.65 }}>
          The reason is stored on the payment and stays visible in this panel, so the next reviewer
          knows why it was refused. The member is not charged or upgraded.
        </p>
        <label className="admin-label" htmlFor="reject-reason">
          Reason for rejection
        </label>
        <textarea
          id="reject-reason"
          className="admin-input"
          rows={4}
          autoFocus
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder="For example: the receipt is for a different amount, or the reference was already used."
          style={{ resize: "vertical", minHeight: 96 }}
        />
        <p className="admin-section-head__hint" style={{ margin: "8px 0 0" }}>
          Required. A rejection without a reason cannot be submitted.
        </p>
      </Modal>
    </div>
  );
}

function PaymentFact({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div>
      <span
        className="admin-dim"
        style={{
          display: "block",
          fontSize: 10,
          textTransform: "uppercase",
          letterSpacing: ".06em",
          marginBottom: 2,
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontSize: 12.5,
          fontWeight: 600,
          fontFamily: mono ? "var(--app-font-mono)" : undefined,
          wordBreak: "break-word",
        }}
      >
        {value}
      </span>
    </div>
  );
}

function PaymentStatus({ status }: { status: string }) {
  if (status === "approved")
    return (
      <span className="admin-status admin-status--good">
        <BadgeCheck size={12} /> Approved
      </span>
    );
  if (status === "rejected") return <span className="admin-status admin-status--bad">Rejected</span>;
  return <span className="admin-status admin-status--warn">Pending</span>;
}
