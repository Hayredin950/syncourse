"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/lib/useToast";
import type React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Award, Check, Download, Gift, MessageCircle, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { get, post } from "@/lib/api";
import type { HomeData, Plan } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { CoverImage } from "@/components/CoverImage";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { Sk } from "@/components/Skeleton";
import { LoadError } from "@/components/LoadError";
import { Toast } from "@/components/Toast";

interface CheckoutResult {
  subscriptionId: string;
  status: string;
  redirectUrl?: string;
  /** Tikur Pay session — the gateway's own id and hosted page. */
  paymentNumber?: string;
  checkoutUrl?: string;
  expiresAt?: string;
  amount?: number;
  methods?: Record<string, { accountNumber?: string; accountName?: string; phoneNumber?: string }>;
}

interface TikurConfig {
  enabled: boolean;
  businessName: string;
  timeoutMinutes: number;
  rails: Record<string, { accountNumber?: string; accountName?: string; phoneNumber?: string }>;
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

interface CompareCell {
  included: boolean;
  text: string;
}

interface CompareRow {
  key: string;
  label: string;
  free: CompareCell;
  course: CompareCell;
  premium: CompareCell;
}

interface PlanRow extends Plan {
  months: number;
  downloadsIncluded: number;
  costPerIncludedCourseEtb: number | null;
  savingsVsMonthlyEtb: number;
  savingsVsMonthlyPct: number;
  memberDiscountPct: number;
  memberPriceNormalEtb: number;
  buyingSeparatelyEtb: number | null;
  savingsVsBuyingEtb: number | null;
}

interface CoursePricing {
  phase: "founding" | "standard";
  currency: "ETB";
  extraDownloadEtb: number;
  extraDownloadCap: number;
  extraDownloadWindowDays: number;
  extraDownloadTiers: string[];
  subscriptionDownloadsPerMonth: number;
  purchaseAccessDays: number;
  memberPurchaseCap: number;
  memberDiscounts: Record<string, number>;
  cheapestPlanEtb: number | null;
  bands: { small: number; normal: number; big: number };
  plans: PlanRow[];
  ai: { free: number; member: number; premium: number };
  earlyAccess: { days: number };
  certificate: {
    name: string;
    numbered: boolean;
    publicVerification: boolean;
    includedWithPurchase: boolean;
    includedWithSubscription: boolean;
  };
  comparison: CompareRow[];
  notes: string[];
}

/**
 * One rail, one flow.
 *
 * Tikur Pay already opens a hosted page for CBE, Telebirr and M-Pesa, checks
 * the transfer against the bank ledger and collects the receipt there. A second
 * "manual Telebirr" card only created a slower path to the same wallets and a
 * queue of orders nobody could settle. Crypto and card were worse: no processor
 * at all, so choosing them created a pending subscription that could never be
 * paid.
 */
const METHODS = [
  {
    value: "tikur",
    label: "CBE · Telebirr · M-Pesa",
    sub: "Secure checkout, verified automatically in seconds",
    icon: <ShieldCheck size={17} />,
  },
] as const;

type MethodValue = (typeof METHODS)[number]["value"];

/**
 * The page used to be one long column: hero, benefits, plans, two comparison
 * tables, another benefit list and the gift box all stacked together. Every
 * section was true, but read top to bottom it was a wall — the plan the reader
 * came to buy sat between two walls of evidence. Three tabs keep each question
 * in one place: what it costs, how it compares, and what is included.
 */
type PremiumTab = "plans" | "compare" | "included";

const TABS: { id: PremiumTab; label: string; hint: string }[] = [
  { id: "plans", label: "Choose a plan", hint: "Prices and checkout" },
  { id: "compare", label: "Compare", hint: "Free, one course, Premium" },
  { id: "included", label: "What's included", hint: "Benefits and gift codes" },
];

export default function PremiumPage() {
  const router = useRouter();
  const { token } = useAuth();
  const [plans, setPlans] = useState<Plan[]>([]);
  /* `plans.length === 0` is the skeleton branch below, so a failed request left
     the purchase page shimmering with no prices and no way to retry. */
  const [plansFailed, setPlansFailed] = useState(false);
  const [method, setMethod] = useState<MethodValue>("tikur");
  const [selected, setSelected] = useState("6m");
  const [home, setHome] = useState<HomeData | null>(null);
  const [checkout, setCheckout] = useState<CheckoutResult | null>(null);
  const { toast, setToast } = useToast();
  const [paid, setPaid] = useState(false);
  /** The gateway's feature flag — false until TIKURPAY_API_KEY is set on the API. */
  const [tikur, setTikur] = useState<TikurConfig | null>(null);
  const { refresh } = useAuth();
  const [gift, setGift] = useState("");
  const [redeeming, setRedeeming] = useState(false);
  const [status, setStatus] = useState<PlanStatus | null>(null);
  const [coursePricing, setCoursePricing] = useState<CoursePricing | null>(null);
  const [tab, setTab] = useState<PremiumTab>("plans");

  const loadStatus = useCallback(() => {
    get<PlanStatus>("/payments/plan-status")
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  const loadPlans = useCallback(() => {
    setPlansFailed(false);
    get<Plan[]>("/payments/plans")
      .then(setPlans)
      .catch(() => setPlansFailed(true));
  }, []);

  // Prices and the comparison are public: a visitor deciding whether to join is
  // exactly who needs to see the real cap, the real extra price and the real
  // savings before being asked to sign in. Only the checkout needs an account,
  // and it sends the reader to sign-in at that point instead of hiding the page.
  useEffect(() => {
    loadPlans();
    get<CoursePricing>("/payments/course/pricing")
      .then(setCoursePricing)
      .catch(() => undefined);
    // The catalogue strip further down is decoration; its absence costs nothing.
    get<HomeData>("/home").then(setHome).catch(() => undefined);
  }, [loadPlans]);

  useEffect(() => {
    if (token) loadStatus();
  }, [loadStatus, token]);

  useEffect(() => {
    // Public on purpose: the checkout page needs to know whether the bank rail
    // exists before it asks anyone to sign in and pick a plan.
    get<TikurConfig>("/payments/tikur/config")
      .then((c) => {
        setTikur(c);
        if (c.enabled) setMethod("tikur");
      })
      .catch(() =>
        setTikur({
          enabled: false,
          businessName: "Syncourse",
          timeoutMinutes: 15,
          rails: {},
        }),
      );
  }, []);

  const methods = METHODS.filter(() => tikur?.enabled !== false);

  // A saved method can disappear when the server config changes; never leave
  // the page pointed at a rail that is no longer offered.
  useEffect(() => {
    if (tikur === null) return;
    if (!methods.some((m) => m.value === method)) {
      setMethod(methods[0]?.value ?? "tikur");
    }
    // `methods` is derived from `tikur`, so the config is the only real input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tikur]);

  const current = plans.find((p) => p.id === selected) ?? plans[0];
  // Real values from the API; the fallbacks match the shipped founding book so
  // the first paint never shows a different cap or price than checkout charges.
  const extraDownload = coursePricing?.extraDownloadEtb ?? 99;
  const extraDownloadCap = coursePricing?.extraDownloadCap ?? 2;
  const monthlyDownloads = coursePricing?.subscriptionDownloadsPerMonth ?? 2;
  const purchaseDays = coursePricing?.purchaseAccessDays ?? 180;
  const ai = coursePricing?.ai ?? { free: 25, member: 150, premium: 1000 };
  const earlyDays = coursePricing?.earlyAccess.days ?? 7;
  const tablePlans = coursePricing?.plans ?? [];
  const comparison = coursePricing?.comparison ?? [];

  const startCheckout = async (planId: string) => {
    if (!token) {
      router.push("/auth?next=/premium");
      return;
    }
    try {
      const r = await post<CheckoutResult>("/payments/tikur/checkout", { planId });
      setSelected(planId);
      setCheckout(r);
      setPaid(false);
      if (r.redirectUrl) {
        window.location.href = r.redirectUrl;
      }
      // The hosted page shows the receiving accounts, collects the receipt and
      // asks the gateway to verify it. There is deliberately no second paste
      // box here: two places to submit the same receipt was two ways to leave
      // an order stuck.
    } catch (e: any) {
      setToast(e.message);
    }
  };

  const redeemGift = async () => {
    if (!token) {
      router.push("/auth?next=/premium");
      return;
    }
    const code = gift.trim();
    if (code.length < 3) return;
    setRedeeming(true);
    try {
      const r = await post<{ redeemed: boolean; already: boolean }>("/payments/redeem", { code });
      setGift("");
      setToast(r.already ? "That code is already on this account" : "Gift code applied — Premium extended");
      await refresh();
    } catch (e: any) {
      setToast(e.message);
    } finally {
      setRedeeming(false);
    }
  };

  /* Someone who pays on the hosted page comes back to this tab still open. The
     webhook normally lands first, but a late or blocked callback must not leave
     them staring at "pending" forever: ask the gateway for the authoritative
     state and let the server settle it. */
  useEffect(() => {
    if (method !== "tikur" || !checkout?.paymentNumber || paid) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const s = await get<{ status: string }>(`/payments/tikur/status/${checkout.paymentNumber}`);
        if (cancelled) return;
        if (s.status === "completed") {
          setPaid(true);
          void refresh();
          loadStatus();
        }
      } catch {
        // A network blip is not a failed payment; the next tick retries.
      }
    };
    const id = setInterval(tick, 6000);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [method, checkout?.paymentNumber, paid, refresh, loadStatus]);

  const quoteFor = (id: string) => status?.quotes.find((q) => q.planId === id);
  const price = (p: Plan) => `${quoteFor(p.id)?.amountEtb ?? p.priceEtb} ETB`;
  const fmtDate = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
  const currentQuote = current ? quoteFor(current.id) : undefined;
  const canBuy = methods.length > 0 && currentQuote?.kind !== "blocked";
  const methodLabel = methods.find((m) => m.value === method)?.label ?? method;
  /** Receiving accounts: the session's own copy first, then the server's config. */
  const rails = checkout?.methods ?? tikur?.rails ?? {};
  // With one configured rail there is nothing to choose, so the page shows the
  // rail plainly instead of a radio that looks like a decision. More methods
  // keep the selectable cards.
  const singleMethod = methods.length === 1 ? methods[0] : null;
  const heroImages = (home?.trending ?? []).slice(0, 6).map((c) => c.thumbnailUrl).filter(Boolean) as string[];

  return (
    <main className="page">
      <MobileHeader title="Premium" />
      <BackButton fallback="/me" />

      {/* hero — blurred course collage background */}
      <div className="premium-hero">
        {heroImages.length > 0 && (
          <div className="premium-hero__bg">
            {heroImages.map((url, i) => (
              <CoverImage key={i} src={url} transform={{ width: 320 }} eager />
            ))}
          </div>
        )}
        <div className="premium-hero__content">
          <span className="eyebrow">Syncourse premium</span>
          <h1 className="display">
            Browse everything.<br />Download {monthlyDownloads} courses a month.
          </h1>
          <p>
            Premium is one fixed pass, not unlimited access. You can see every course and module
            list; the pass lets you download any {monthlyDownloads} premium courses every 30 days,
            delivered in Telegram. It never auto-renews.
          </p>
          <div className="premium-hero__features">
            {[
              [MessageCircle, "Telegram delivery", "Files arrive in your @syncourse_bot chat."],
              [
                Award,
                coursePricing?.certificate.name ?? "Certificate of completion",
                `For every course you finish — numbered, with a public verification page.`,
              ],
              [
                Download,
                `${monthlyDownloads} course downloads a month`,
                `Any ${monthlyDownloads} premium courses every 30 days. Rental ${extraDownload} ETB (max ${extraDownloadCap}/30 days) or member price 10–20% off, kept ${purchaseDays} days.`,
              ],
              [
                Sparkles,
                "Bigger AI quota",
                `${ai.premium} questions a day, compared with ${ai.free} for visitors and ${ai.member} for signed-in accounts without a pass.`,
              ],
              [Zap, "Early access", `New courses open to members ${earlyDays} days before everyone else.`],
            ].map(([Icon, title, text]) => {
              const Glyph = Icon as typeof Zap;
              return (
                <div key={title as string}>
                  <Glyph size={15} className="rating" />
                  <strong>{title as string}</strong>
                  <span>{text as string}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* One question per tab. The plan selector is the default because that is
          what the page is for; evidence and fine print stay one tap away instead
          of pushing the price off the first screen. */}
      <nav className="premium-tabs" role="tablist" aria-label="Premium sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`premium-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`premium-panel-${t.id}`}
            className={`premium-tab ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            <strong>{t.label}</strong>
            <small>{t.hint}</small>
          </button>
        ))}
      </nav>

      {tab === "plans" && (
      <section
        className="rail premium-panel"
        style={{ marginTop: 22 }}
        role="tabpanel"
        id="premium-panel-plans"
        aria-labelledby="premium-tab-plans"
      >
        <div className="section-head">
          <h2>Choose a fixed-duration plan</h2>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: "0 0 18px", lineHeight: 1.65 }}>
          Pay from CBE, Telebirr or M-Pesa. One secure checkout, verified against the bank ledger.
          Every plan is a fixed pass: it does not renew automatically, and the price you see is the
          price the server charges.
        </p>

        {status?.active && (
          <div className="dark-panel dark-panel--pad" style={{ marginBottom: 16 }}>
            <strong style={{ display: "block", fontSize: 14 }}>
              Your {status.active.planName} pass is active
            </strong>
            <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5, lineHeight: 1.55 }}>
              Ends {fmtDate(status.active.expiresAt)}. A longer plan can start now — the unused part
              of this pass is credited, so you pay only the difference.
            </p>
          </div>
        )}

        {/* payment methods — cards when there is a real choice */}
        {methods.length > 1 && (
          <div className="method-grid">
            {methods.map((m) => (
              <button
                key={m.value}
                className={`method-card ${method === m.value ? "selected" : ""}`}
                onClick={() => {
                  setMethod(m.value);
                  setCheckout(null);
                  setPaid(false);
                }}
              >
                <span className="method-card__icon icon-badge icon-badge--amber">{m.icon}</span>
                <span className="method-card__body">
                  <strong>{m.label}</strong>
                  <small>{m.sub}</small>
                </span>
                <span className="method-card__radio">{method === m.value && <Check size={12} />}</span>
              </button>
            ))}
          </div>
        )}
        {singleMethod && (
          <div className="method-single">
            <span className="method-card__icon icon-badge icon-badge--amber">{singleMethod.icon}</span>
            <span className="method-card__body">
              <strong>{singleMethod.label}</strong>
              <small>{singleMethod.sub}</small>
            </span>
          </div>
        )}
        {tikur !== null && methods.length === 0 && (
          <div className="dark-panel dark-panel--pad-lg" style={{ marginTop: 12 }}>
            <h3>Payments are briefly unavailable</h3>
            <p className="muted" style={{ margin: 0 }}>
              Nothing is broken on your side and nothing was charged. Please try again shortly, or{" "}
              <Link href="/support" style={{ textDecoration: "underline" }}>contact support</Link>{" "}
              and we will unlock Premium manually.
            </p>
          </div>
        )}

        {/* plans: selectable rows + summary panel */}
        <div className="plans-layout">
          <div className="plans-list">
            {plans.map((p) => {
              const quote = quoteFor(p.id);
              const blocked = quote?.kind === "blocked";
              const upgrade = quote?.kind === "upgrade";
              return (
                <button
                  key={p.id}
                  className={`plan-row ${selected === p.id ? "selected" : ""} ${blocked ? "disabled" : ""}`}
                  disabled={blocked}
                  aria-disabled={blocked}
                  onClick={() => {
                    if (blocked) return;
                    setSelected(p.id);
                    setCheckout(null);
                  }}
                >
                  <span className="plan-row__radio">
                    <span className={selected === p.id && !blocked ? "on" : ""} />
                  </span>
                  <span className="plan-row__body">
                    <strong>
                      {p.name}{" "}
                      {p.isBestValue && (
                        <span className="badge badge--solid" style={{ fontSize: 9, marginLeft: 8 }}>
                          Best value
                        </span>
                      )}
                      {upgrade && (
                        <span className="badge" style={{ fontSize: 9, marginLeft: 8 }}>
                          Upgrade
                        </span>
                      )}
                    </strong>
                    <small>
                      {blocked
                        ? `Active until ${fmtDate(status?.active?.expiresAt)}`
                        : upgrade
                          ? `${quote?.creditEtb ?? 0} ETB credited · ends ${fmtDate(quote?.targetExpiry)}`
                          : `${p.durationDays} days of Premium · no auto-renewal`}
                    </small>
                    {!blocked && !upgrade && p.weeklyEtb > 0 && (
                      <small className="muted" style={{ display: "block", marginTop: 2 }}>
                        ≈ {p.weeklyEtb} ETB / week
                      </small>
                    )}
                  </span>
                  <span className="plan-row__price">
                    {upgrade && (
                      <s
                        className="muted"
                        style={{ display: "block", fontSize: 10, fontWeight: 500 }}
                      >
                        {p.priceEtb} ETB
                      </s>
                    )}
                    {blocked ? "—" : `${quote?.amountEtb ?? p.priceEtb} ETB`}
                  </span>
                </button>
              );
            })}
            {plans.length === 0 &&
              (plansFailed ? (
                <LoadError
                  icon="💳"
                  title="We couldn't load the plans"
                  body="Prices come from our servers and that request failed. Nothing was charged — try again."
                  onRetry={loadPlans}
                  compact
                />
              ) : (
                <div role="status" aria-busy="true" className="sk-stack">
                  <span className="sk-label">Loading plans…</span>
                  {[0, 1, 2].map((i) => (
                    <Sk key={i} className="sk-plan" />
                  ))}
                </div>
              ))}
          </div>

          {/* summary panel with the actual purchase CTA */}
          {current && (
            <aside className="plan-summary">
              <span className="eyebrow">Your selection</span>
              <h3>{current.name}</h3>
              <div className="plan-summary__price">{price(current)}</div>
              {currentQuote?.kind === "upgrade" ? (
                <p className="muted" style={{ fontSize: 12 }}>
                  {currentQuote.creditEtb} ETB credited from your current pass. New end date{" "}
                  {fmtDate(currentQuote.targetExpiry)}. No auto-renewal.
                </p>
              ) : currentQuote?.kind === "blocked" ? (
                <p className="muted" style={{ fontSize: 12 }}>
                  This pass is already active. Choose a longer plan to add time.
                </p>
              ) : (
                <p className="muted" style={{ fontSize: 12 }}>
                  Pay with {methodLabel} securely — {current.durationDays} days of Premium,{" "}
                  {monthlyDownloads} course downloads a month, no auto-renewal.
                </p>
              )}
              <button
                className="btn primary"
                style={{ width: "100%" }}
                onClick={() => startCheckout(current.id)}
                disabled={!canBuy}
              >
                {currentQuote?.kind === "upgrade"
                  ? `Upgrade for ${price(current)}`
                  : `Continue with ${methodLabel}`}{" "}
                <ArrowRight size={14} />
              </button>
              <Link href="/support" className="plan-summary__support">
                <MessageCircle size={13} style={{ display: "inline", verticalAlign: "middle" }} /> Contact support — we reply within 3 business days
              </Link>
            </aside>
          )}
        </div>

        {/* Three honest steps: the single most common pre-purchase question is
            "what actually happens after I pay". */}
        <div className="premium-steps">
          <div>
            <span className="premium-step__n">1</span>
            <strong>Choose a fixed pass</strong>
            <span>1, 3 or 6 months. Pay from CBE, Telebirr or M-Pesa.</span>
          </div>
          <div>
            <span className="premium-step__n">2</span>
            <strong>Pick your courses</strong>
            <span>Any {monthlyDownloads} premium courses every 30 days. Extra rentals are {extraDownload} ETB.</span>
          </div>
          <div>
            <span className="premium-step__n">3</span>
            <strong>Get the files</strong>
            <span>The bot sends them to your linked Telegram chat.</span>
          </div>
        </div>

        {/* checkout flow */}
        {checkout && (
          <div className="dark-panel dark-panel--pad-lg" style={{ marginTop: 20 }}>
            {paid ? (
              <div>
                <Check className="rating" />
                <h3>Payment verified — Premium is unlocked.</h3>
                <p className="muted">
                  The transfer matched the plan amount and landed in the receiving account. Your
                  pass is active: browse every premium course and download any {monthlyDownloads}{" "}
                  courses this month. A {extraDownload} ETB rental unlocks one more until the pass
                  ends.
                </p>
              </div>
            ) : (
              <div style={{ fontSize: 13 }}>
                <h3>Pay {checkout.amount?.toLocaleString()} ETB</h3>
                <p className="muted" style={{ margin: "4px 0 12px", lineHeight: 1.65 }}>
                  The secure page shows the same receiving accounts and takes the transfer from
                  your bank app or wallet. Tikur Pay checks it against the bank ledger — a screenshot
                  is never trusted on its own.
                </p>

                {Object.keys(rails).length > 0 && (
                  <div className="dark-panel dark-panel--row" style={{ display: "grid", gap: 6 }}>
                    {Object.entries(rails).map(([key, rail]) => (
                      <div key={key} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                        <span className="muted">
                          {key.toUpperCase()} · {rail.accountName ?? tikur?.businessName}
                        </span>
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {rail.accountNumber ?? rail.phoneNumber ?? ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {checkout.checkoutUrl && (
                  <a
                    href={checkout.checkoutUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn primary"
                    style={{ display: "inline-flex", alignItems: "center", gap: 7, marginTop: 12, whiteSpace: "nowrap" }}
                  >
                    Pay now on the secure checkout page <ArrowRight size={14} />
                  </a>
                )}

                <p className="muted" style={{ fontSize: 11, marginTop: 12 }}>
                  Submit the receipt on the secure page and this tab unlocks automatically — it checks the
                  gateway every few seconds, so there is nothing to reload. Each transfer unlocks one
                  account only; a receipt that was already used is refused.
                </p>
              </div>
            )}
          </div>
        )}
      </section>
      )}

      {tab === "compare" && (
      <>
      {/* Table A: what each option gives you. Every row and number is returned
          by the API, so this table cannot advertise a rule checkout refuses. */}
      <section
        className="rail premium-panel"
        style={{ marginTop: 22 }}
        role="tabpanel"
        id="premium-panel-compare"
        aria-labelledby="premium-tab-compare"
      >
        <div className="section-head">
          <h2>Compare Free, one course and Premium</h2>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: "0 0 16px", lineHeight: 1.65 }}>
          Premium is a bundle discount, not unlimited access. You browse every course and module
          list, then choose any {monthlyDownloads} courses every 30 days. A single course is cheaper
          when you only need that one pack. These limits are applied automatically by the server.
        </p>
        <div className="compare-scroll">
          <table className="compare-table">
            <thead>
              <tr>
                <th scope="col">What you get</th>
                <th scope="col">Free</th>
                <th scope="col">One course</th>
                <th scope="col" className="recommended">
                  Premium{" "}
                  <span className="badge badge--solid" style={{ fontSize: 9, marginLeft: 6 }}>
                    Recommended
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {comparison.map((row) => (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  {[row.free, row.course, row.premium].map((cell, i) => (
                    <td key={i} className={i === 2 ? "recommended" : ""}>
                      {cell.included ? (
                        <span className="compare-yes">
                          <Check size={13} /> {cell.text}
                        </span>
                      ) : (
                        <span className="muted">{cell.text}</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" />
                <td>
                  <Link href="/courses" className="btn">Browse courses</Link>
                </td>
                <td>
                  <Link href="/courses" className="btn">Browse courses</Link>
                </td>
                <td className="recommended">
                  <button type="button" className="btn primary" onClick={() => setTab("plans")}>
                    Choose a plan
                  </button>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
        {comparison.length === 0 && (
          <p className="muted" style={{ fontSize: 12 }}>Loading the comparison…</p>
        )}
      </section>

      {/* Table B: the plans. Savings, per-course cost and member prices are all
          derived from the same live plan list the checkout charges. */}
      <section className="rail" style={{ marginTop: 34 }}>
        <div className="section-head">
          <h2>Compare the Premium plans</h2>
          <span className="muted" style={{ fontSize: 12 }}>One price, no auto-renewal</span>
        </div>
        <div className="compare-scroll">
          <table className="compare-table compare-table--plans">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                {tablePlans.map((p) => (
                  <th key={p.id} scope="col" className={p.isBestValue ? "recommended" : ""}>
                    {p.name}
                    {p.isBestValue && (
                      <span className="badge badge--solid" style={{ fontSize: 9, marginLeft: 8 }}>
                        Best value
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Price</th>
                {tablePlans.map((p) => (
                  <td key={p.id} className={p.isBestValue ? "recommended" : ""}>
                    {p.priceEtb.toLocaleString()} ETB
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Per week</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>{p.weeklyEtb.toLocaleString()} ETB</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Included course downloads</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>{p.downloadsIncluded}</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Cost per included course</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>
                    {p.costPerIncludedCourseEtb == null ? "—" : `${p.costPerIncludedCourseEtb} ETB`}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Same number of normal courses bought separately</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>
                    {p.buyingSeparatelyEtb == null ? "—" : `${p.buyingSeparatelyEtb.toLocaleString()} ETB`}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">You save vs buying separately</th>
                {tablePlans.map((p) => (
                  <td key={p.id} className="compare-save">
                    {p.savingsVsBuyingEtb == null || p.savingsVsBuyingEtb === 0
                      ? "—"
                      : `${p.savingsVsBuyingEtb.toLocaleString()} ETB`}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">You save vs paying monthly</th>
                {tablePlans.map((p) => (
                  <td key={p.id} className="compare-save">
                    {p.savingsVsMonthlyEtb === 0
                      ? "—"
                      : `${p.savingsVsMonthlyEtb} ETB (${p.savingsVsMonthlyPct}%)`}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Member discount on extra courses</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>{p.memberDiscountPct}%</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Normal course at member price</th>
                {tablePlans.map((p) => (
                  <td key={p.id}>{p.memberPriceNormalEtb} ETB</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Certificates, AI and early access</th>
                <td colSpan={Math.max(1, tablePlans.length)}>
                  Same on every plan: {coursePricing?.certificate.name ?? "certificate of completion"},{" "}
                  {ai.premium} AI questions a day and {earlyDays}-day early access.
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" />
                {tablePlans.map((p) => (
                  <td key={p.id} className={p.isBestValue ? "recommended" : ""}>
                    <button
                      type="button"
                      className={`btn ${p.isBestValue ? "primary" : ""}`}
                      onClick={() => {
                        setSelected(p.id);
                        setTab("plans");
                      }}
                    >
                      Choose {p.name}
                    </button>
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
        {tablePlans.length === 0 && (
          <p className="muted" style={{ fontSize: 12 }}>Loading the plan comparison…</p>
        )}
        <p className="compare-assumption">
          “Save vs paying monthly” multiplies the 1-month price by the plan’s whole months. “Save vs
          buying separately” assumes every included download is used on a normal-priced course (
          {coursePricing?.bands.normal ?? 149} ETB each); a cheaper course lowers that saving.
        </p>
        <div className="compare-notes">
          <strong>Good to know</strong>
          <ul>
            {(coursePricing?.notes ?? [
              `Downloads reset every 30 days. Unused downloads do not roll over.`,
              `A subscription download ends when the pass ends; a course you buy keeps ${purchaseDays} days.`,
            ]).map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      </section>
      </>
      )}

      {tab === "included" && (
      <>
      {/* Honest list of what the pass does today — no "unlimited" claims. */}
      <section
        className="rail premium-panel"
        style={{ marginTop: 22 }}
        role="tabpanel"
        id="premium-panel-included"
        aria-labelledby="premium-tab-included"
      >
        <div className="section-head"><h2>What your pass actually includes</h2></div>
        <div className="activity-row activity-row--benefits">
          <div className="activity-card">
            <span className="activity-icon"><MessageCircle size={16} /></span>
            <span>
              <strong>Telegram delivery</strong>
              <span className="muted">
                Files are sent by @syncourse_bot to your linked chat. A purchased course keeps its{" "}
                {purchaseDays} days from purchase, even if the pass ends first.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Award size={16} /></span>
            <span>
              <strong>{coursePricing?.certificate.name ?? "Certificate of completion"}</strong>
              <span className="muted">
                One per finished course, numbered and checked on a public verification page.
                Included with a purchase too.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Download size={16} /></span>
            <span>
              <strong>{monthlyDownloads} course downloads a month</strong>
              <span className="muted">
                Any {monthlyDownloads} distinct premium courses every 30 days. After that, rent one
                for {extraDownload} ETB (max {extraDownloadCap} per 30 days) or buy at the member
                price and keep it {purchaseDays} days.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Sparkles size={16} /></span>
            <span>
              <strong>{ai.premium} AI questions a day</strong>
              <span className="muted">
                Compared with {ai.free} a day for visitors and {ai.member} for signed-in accounts
                without a pass.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Zap size={16} /></span>
            <span>
              <strong>{earlyDays}-day early access</strong>
              <span className="muted">
                New courses published in the programme open to members {earlyDays} days before
                everyone else.
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* Gift passes */}
      <section className="rail" style={{ marginTop: 10 }}>
        <div className="section-head"><h2>Have a gift code?</h2></div>
        <div className="dark-panel dark-panel--pad">
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            A code from a friend or a promotion extends Premium on this account. Codes are single-use
            per account and expire on the date shown by whoever issued them.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              className="input"
              placeholder="SYN-XXXXXXXX"
              value={gift}
              onChange={(e) => setGift(e.target.value.toUpperCase())}
              style={{ flex: 1 }}
            />
            <button className="btn" onClick={() => void redeemGift()} disabled={redeeming || gift.trim().length < 3}>
              <Gift size={13} style={{ display: "inline", verticalAlign: "middle" }} /> {redeeming ? "Checking…" : "Redeem"}
            </button>
          </div>
        </div>
      </section>
      </>
      )}

      <p className="muted" style={{ fontSize: 11, marginTop: 25 }}>
        By subscribing you agree to Syncourse{" "}
        <Link href="/legal/terms" style={{ textDecoration: "underline" }}>Terms</Link>,{" "}
        <Link href="/legal/privacy" style={{ textDecoration: "underline" }}>Privacy</Link>, and{" "}
        <Link href="/legal/refund" style={{ textDecoration: "underline" }}>Refund Policy</Link>.
      </p>

      <Toast message={toast} />
    </main>
  );
}
