"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/lib/useToast";
import type React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Award, Check, Download, Gift, MessageCircle, ShieldCheck, Sparkles, WifiOff, Zap } from "lucide-react";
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

interface CoursePricing {
  phase: "founding" | "standard";
  extraDownloadEtb: number;
  subscriptionDownloadsPerMonth: number;
  purchaseAccessDays: number;
  cheapestPlanEtb: number | null;
  bands: { small: number; normal: number; big: number };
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

export default function PremiumPage() {
  const router = useRouter();
  const { token, loading } = useAuth();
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

  useEffect(() => {
    // Buying a plan is an account action, so the whole page is gated, not just
    // the checkout button. A deep link from a chat lands here logged out;
    // send it to sign-in and come straight back.
    if (!loading && !token) router.replace("/auth?next=/premium");
  }, [loading, token, router]);

  useEffect(() => {
    if (!token) return;
    loadPlans();
    loadStatus();
    get<CoursePricing>("/payments/course/pricing")
      .then(setCoursePricing)
      .catch(() => undefined);
    // The catalogue strip further down is decoration; its absence costs nothing.
    get<HomeData>("/home").then(setHome).catch(() => undefined);
  }, [loadPlans, loadStatus, token]);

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
  const monthlyDownloads = coursePricing?.subscriptionDownloadsPerMonth ?? 2;
  const purchaseDays = coursePricing?.purchaseAccessDays ?? 180;
  const bands = coursePricing?.bands ?? { small: 99, normal: 149, big: 189 };
  const cheapestPlan =
    coursePricing?.cheapestPlanEtb ??
    (plans.length ? Math.min(...plans.map((p) => p.priceEtb)) : null);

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
  const heroImages = (home?.trending ?? []).slice(0, 6).map((c) => c.thumbnailUrl).filter(Boolean) as string[];

  // Also covers the prerendered HTML: at build time there is no session, so the
  // page ships as a placeholder rather than a readable price list.
  if (loading || !token) {
    return (
      <main className="page">
        <MobileHeader title="Premium" />
        <BackButton fallback="/me" />
        <div className="sk-stack" role="status" aria-busy="true" style={{ marginTop: 24 }}>
          <span className="sk-label">Checking your session…</span>
          {[0, 1, 2].map((i) => (
            <Sk key={i} className="sk-plan" />
          ))}
        </div>
      </main>
    );
  }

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
          <h1 className="display">Every lesson.<br />No friction.</h1>
          <p>
            Open every premium course and resource, download any {monthlyDownloads} courses a
            month, and get course deliveries in Telegram. One fixed pass — it never auto-renews.
          </p>
          <div className="premium-hero__features">
            {[
              [WifiOff, "Offline library", "Save app-hosted lessons and study without a signal."],
              [Award, "Certificates", "A numbered certificate for every course you finish."],
              [
                Download,
                `${monthlyDownloads} course downloads a month`,
                `Any ${monthlyDownloads} premium courses, refreshed every 30 days. Extra downloads are ${extraDownload} ETB.`,
              ],
              [Sparkles, "Bigger AI quota", "A much larger daily allowance in the study assistant."],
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

      {/* payment method + fixed-duration plan header */}
      <section className="rail" style={{ marginTop: 40 }}>
        <div className="section-head">
          <h2>Choose a fixed-duration plan</h2>
          <span className="muted mono" style={{ fontSize: 10 }}>Fixed passes do not auto-renew</span>
        </div>
        <p className="muted" style={{ fontSize: 12, margin: "0 0 18px", lineHeight: 1.6 }}>
          Pay from CBE, Telebirr or M-Pesa. One secure checkout, verified against the bank ledger.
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

        {/* payment methods — cards, not pills */}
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
                          : `${p.durationDays} days · access on every device · no renewal`}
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
                <MessageCircle size={13} style={{ display: "inline", verticalAlign: "middle" }} /> Contact support — we answer fast
              </Link>
            </aside>
          )}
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
                  pass is active: stream every premium course and download any {monthlyDownloads}{" "}
                  courses this month. A {extraDownload} ETB extra download unlocks one more.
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

      {/* Subscription vs. one course — real cap, real extra price, no hype. */}
      <section className="rail" style={{ marginTop: 34 }}>
        <div className="section-head">
          <h2>Subscription or one course?</h2>
          <span className="muted mono" style={{ fontSize: 10 }}>Compare what each gives you</span>
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: "0 0 16px", lineHeight: 1.6 }}>
          A subscription is best when you are working through several courses. A single course is
          cheaper when you only need that one pack.
        </p>
        <div className="course-compare">
          <div className="course-compare__card">
            <h3>One course</h3>
            <div className="course-compare__price">
              from {bands.small} ETB <small>one time</small>
            </div>
            <ul className="course-compare__list">
              <li>
                <Check size={13} /> {purchaseDays} days of access to that one course
              </li>
              <li>
                <Check size={13} /> Download the files from its course page
              </li>
              <li>
                <Check size={13} /> Stays yours after a subscription ends
              </li>
              <li>
                <Check size={13} /> Price follows the pack: {bands.small} / {bands.normal} /{" "}
                {bands.big} ETB for small / normal / big
              </li>
            </ul>
            <p className="course-compare__note">
              No account-wide access — this unlocks only the course you buy.
            </p>
          </div>
          <div className="course-compare__card course-compare__card--featured">
            <h3>Subscription</h3>
            <div className="course-compare__price">
              {cheapestPlan != null ? `from ${cheapestPlan} ETB` : "Monthly pass"}{" "}
              <small>per month</small>
            </div>
            <ul className="course-compare__list">
              <li>
                <Check size={13} /> Stream every premium course while the pass is active
              </li>
              <li>
                <Check size={13} /> {monthlyDownloads} course downloads every 30 days — any{" "}
                {monthlyDownloads} distinct courses
              </li>
              <li>
                <Check size={13} /> One extra download after that: {extraDownload} ETB per course
              </li>
              <li>
                <Check size={13} /> Offline library, certificates and a larger AI quota
              </li>
            </ul>
            <p className="course-compare__note">
              Downloads granted by the pass end when it ends. A course you buy separately keeps its{" "}
              {purchaseDays} days.
            </p>
          </div>
        </div>
      </section>

      {/* Honest list of what the pass does today — no "unlimited" claims. */}
      <section className="rail" style={{ marginTop: 34 }}>
        <div className="section-head"><h2>What your pass actually includes</h2></div>
        <div className="activity-row">
          <div className="activity-card">
            <span className="activity-icon"><WifiOff size={16} /></span>
            <span>
              <strong>Offline library</strong>
              <span className="muted">
                Save app-hosted lessons for offline study while the pass is active. A course you buy
                keeps its {purchaseDays} days.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Award size={16} /></span>
            <span>
              <strong>Certificates</strong>
              <span className="muted">Issue one per finished course, with a public verification page.</span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Download size={16} /></span>
            <span>
              <strong>{monthlyDownloads} course downloads a month</strong>
              <span className="muted">
                Any {monthlyDownloads} distinct premium courses every 30 days. A {extraDownload} ETB
                extra download unlocks one more until the pass ends.
              </span>
            </span>
          </div>
          <div className="activity-card">
            <span className="activity-icon"><Sparkles size={16} /></span>
            <span>
              <strong>Bigger AI quota</strong>
              <span className="muted">A larger daily allowance in the study assistant.</span>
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
