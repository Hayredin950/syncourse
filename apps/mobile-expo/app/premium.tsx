import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Empty, Failed } from "../components/Empty";
import { Note } from "../components/Note";
import { Press } from "../components/Press";
import { Sk } from "../components/Skeleton";
import { Text } from "../components/Type";
import * as api from "../lib/api";
import { useAuth } from "../lib/auth";
import { colors, radius } from "../lib/tokens";
import type { CheckoutResult, CoursePricing, Plan, PlanRow } from "../lib/types";

/**
 * The paywall.
 *
 * One rail, one flow: Tikur Pay's hosted page settles CBE, Telebirr and M-Pesa
 * against the bank ledger. The old crypto/card cards had no processor behind
 * them at all, so choosing one opened a checkout the server refused. The pass is
 * a fixed number of days and never auto-renews.
 *
 * Every number on this screen — the download cap, the rental price, the member
 * discounts, the assistant allowance, the early-access window — comes from the
 * same `/payments/course/pricing` response the website renders and the checkout
 * enforces.
 */
const METHODS: {
  value: string;
  label: string;
  sub: string;
  icon: keyof typeof Ionicons.glyphMap;
}[] = [
  {
    value: "tikur",
    label: "CBE · Telebirr · M-Pesa",
    sub: "Secure checkout, verified against the bank ledger",
    icon: "shield-checkmark-outline",
  },
];

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const etb = (n: number) => `${n.toLocaleString()} ETB`;

export default function PremiumScreen() {
  const router = useRouter();
  const { token, user, refresh } = useAuth();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // A plan row is one line of type and a price; full width, it runs most of a
  // metre across a tablet with the price stranded at the far edge.
  const gutter = Math.max(16, Math.round((width - 720) / 2));

  const { data: plans, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["plans"],
    queryFn: api.plans,
    // Prices are money. A cached list from an old app session must never be
    // what the reader decides on, so this screen refetches on every mount and
    // when it returns to the foreground. The checkout itself is still the
    // authority: it takes a plan id, never an amount, and re-derives the charge
    // on the server from the current price book.
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: true,
  });
  const pricingQ = useQuery({
    queryKey: ["course-pricing"],
    queryFn: () => api.get<CoursePricing>("/payments/course/pricing"),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: true,
  });
  const pricing = pricingQ.data;

  const [method, setMethod] = useState<string>("tikur");
  const [selected, setSelected] = useState<string>("");
  const [tab, setTab] = useState<"plans" | "compare" | "included">("plans");
  const [checkout, setCheckout] = useState<CheckoutResult | null>(null);
  const [paid, setPaid] = useState(false);

  const current =
    plans?.find((p) => p.id === selected) ??
    plans?.find((p) => p.isBestValue) ??
    plans?.[0];
  const methodLabel = METHODS.find((m) => m.value === method)?.label ?? method;
  const price = (p: Plan) => etb(p.priceEtb);

  const reset = () => {
    setCheckout(null);
    setPaid(false);
  };

  const checkoutMut = useMutation({
    mutationFn: async (planId: string) => {
      // Pull the live book once more before opening the session. This is a
      // freshness check, not a trust boundary — the API derives the amount from
      // the plan id and ignores anything the client thinks it costs.
      await refetch();
      return api.post<CheckoutResult>("/payments/tikur/checkout", { planId });
    },
    onSuccess: (r: CheckoutResult) => {
      setCheckout(r);
      setPaid(false);
      // The hosted page carries the same receiving accounts and collects the
      // receipt there. A webhook normally lands first; the poll below covers a
      // late or blocked callback.
      if (r.checkoutUrl) void Linking.openURL(r.checkoutUrl);
    },
  });

  /* Someone who pays on the hosted page comes back here still looking at
     "pending". Ask the gateway for the authoritative state every few seconds
     instead of making them reload. */
  useEffect(() => {
    if (!checkout?.paymentNumber || paid) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const s = await api.get<{ status: string }>(
          `/payments/tikur/status/${checkout.paymentNumber}`,
        );
        if (!cancelled && s.status === "completed") {
          setPaid(true);
          if (refresh) void refresh();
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
  }, [checkout?.paymentNumber, paid, refresh]);

  const startCheckout = (planId: string) => {
    if (!token) {
      router.push("/auth?next=/premium");
      return;
    }
    setSelected(planId);
    checkoutMut.mutate(planId);
  };

  /** Whatever react-query is holding, as a sentence. */
  const errText = (e: unknown, fallback: string) =>
    e instanceof Error && e.message ? e.message : fallback;

  const downloads = pricing?.subscriptionDownloadsPerMonth ?? 2;
  const extraDownload = pricing?.extraDownloadEtb ?? 99;
  const extraCap = pricing?.extraDownloadCap ?? 2;
  const purchaseDays = pricing?.purchaseAccessDays ?? 180;
  const ai = pricing?.ai ?? { free: 25, member: 150, premium: 1000 };
  const earlyDays = pricing?.earlyAccess.days ?? 7;
  const discountValues = Object.values(pricing?.memberDiscounts ?? { "1m": 10, "3m": 15, "6m": 20 });
  const minDiscount = discountValues.length ? Math.min(...discountValues) : 10;
  const maxDiscount = discountValues.length ? Math.max(...discountValues) : 20;
  const certificate = pricing?.certificate.name ?? "Certificate of completion";
  const tablePlans = pricing?.plans ?? [];
  const comparison = pricing?.comparison ?? [];

  const benefits: { icon: keyof typeof Ionicons.glyphMap; title: string; desc: string }[] = [
    {
      icon: "cloud-download-outline",
      title: `${downloads} course downloads a month`,
      desc: `Any ${downloads} premium courses every 30 days. The allowance resets, it does not roll over.`,
    },
    {
      icon: "pricetags-outline",
      title: "Member prices after that",
      desc: `Rent one more for ${extraDownload} ETB (max ${extraCap} per 30 days), or buy at ${minDiscount}–${maxDiscount}% off and keep it ${purchaseDays} days.`,
    },
    {
      icon: "send-outline",
      title: "Telegram delivery",
      desc: "Files arrive in your @syncourse_bot chat, not a streaming queue.",
    },
    {
      icon: "ribbon-outline",
      title: certificate,
      desc: `For every course you finish — numbered, with a public verification page. A bought course qualifies too.`,
    },
    {
      icon: "sparkles-outline",
      title: `${ai.premium} assistant questions a day`,
      desc: `Compared with ${ai.free} for visitors and ${ai.member} for signed-in accounts without a pass.`,
    },
    {
      icon: "flash-outline",
      title: `${earlyDays}-day early access`,
      desc: `New courses published in the programme open to members ${earlyDays} days before everyone else.`,
    },
  ];

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingHorizontal: gutter, paddingBottom: Math.max(60, insets.bottom + 40) },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={isRefetching || pricingQ.isRefetching}
          onRefresh={() => {
            void refetch();
            void pricingQ.refetch();
          }}
          tintColor={colors.accent}
        />
      }
    >
      <View style={styles.badge}>
        <Ionicons name="ribbon" size={13} color={colors.accent} />
        <Text style={styles.badgeText}>Syncourse Premium</Text>
      </View>
      <Text style={styles.title}>The whole catalogue.{"\n"}One fixed pass.</Text>
      <Text style={styles.lead}>
        A bundle discount, not unlimited access: browse the whole catalogue, download {downloads} courses
        every 30 days, and get member prices on anything extra. Nothing auto-renews.
      </Text>

      {/* Premium readers used to land on the full purchase funnel with nothing
          saying they already had it. */}
      {user?.planType === "premium" && (
        <View style={styles.active}>
          <Ionicons name="checkmark-circle" size={17} color={colors.success} />
          <Text style={styles.activeText}>
            Premium is active{user.planExpiresAt ? ` until ${day(user.planExpiresAt)}` : ""}.
          </Text>
        </View>
      )}

      {/* One question per tab. The price and the pay button stay on the first
          screen instead of sitting under a wall of evidence. */}
      <View style={styles.tabs}>
        {([
          ["plans", "Plans", "Prices"],
          ["compare", "Compare", "Free vs Premium"],
          ["included", "Included", "Benefits"],
        ] as const).map(([id, label, hint]) => {
          const on = tab === id;
          return (
            <Press
              key={id}
              style={[styles.tab, on && styles.tabOn]}
              onPress={() => setTab(id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${label}, ${hint}`}
            >
              <Text style={[styles.tabText, on && styles.tabTextOn]}>{label}</Text>
              <Text style={[styles.tabHint, on && styles.tabHintOn]}>{hint}</Text>
            </Press>
          );
        })}
      </View>

      {tab === "included" && (
      <View style={styles.benefits}>
        {benefits.map((b) => (
          <View key={b.title} style={styles.benefit}>
            <View style={styles.benefitIcon}>
              <Ionicons name={b.icon} size={18} color={colors.accent} />
            </View>
            <View style={styles.grow}>
              <Text style={styles.benefitTitle}>{b.title}</Text>
              <Text style={styles.muted}>{b.desc}</Text>
            </View>
          </View>
        ))}
      </View>
      )}

      {tab === "plans" && (
      <>
      <Text style={styles.heading}>How would you like to pay?</Text>
      <Text style={styles.sub}>
        Every plan runs for a fixed number of days — nothing auto-renews and no card is kept on file.
      </Text>

      <View style={styles.methodGrid}>
        {METHODS.map((m) => {
          const on = method === m.value;
          return (
            <Press
              key={m.value}
              style={[styles.methodCard, on && styles.cardOn]}
              onPress={() => {
                setMethod(m.value);
                reset();
              }}
              accessibilityLabel={`Pay with ${m.label}`}
              accessibilityState={{ selected: on }}
            >
              <View style={[styles.methodIcon, on && styles.methodIconOn]}>
                <Ionicons name={m.icon} size={17} color={on ? colors.accent : colors.muted} />
              </View>
              <View style={styles.grow}>
                <Text style={styles.methodLabel}>{m.label}</Text>
                <Text style={styles.muted}>{m.sub}</Text>
              </View>
              <Radio on={on} />
            </Press>
          );
        })}
      </View>

      {isLoading ? (
        // Three boxes at plan-row height. The price list is the reason the reader
        // is on this screen, and a centred spinner both said nothing and shoved
        // the page down the moment the prices arrived.
        <View style={styles.plansList}>
          {[0, 1, 2].map((i) => (
            <Sk key={i} style={styles.planSk} />
          ))}
        </View>
      ) : error ? (
        <Failed title="Could not load the plans" onRetry={() => refetch()} />
      ) : (plans ?? []).length === 0 ? (
        <Empty
          icon="pricetags-outline"
          title="No plans on sale right now"
          body="Get in touch and we'll sort something out for you."
          action={{
            label: "Contact support",
            onPress: () => void Linking.openURL("mailto:support@syncourse.app"),
          }}
        />
      ) : (
        <>
          <View style={styles.plansList}>
            {(plans ?? []).map((p) => {
              // Against `current`, not `selected`: with nothing picked the summary
              // below already defaults to the best-value plan, and no row was ticked.
              const on = current?.id === p.id;
              return (
                <Press
                  key={p.id}
                  style={[styles.planRow, on && styles.cardOn]}
                  onPress={() => {
                    setSelected(p.id);
                    reset();
                  }}
                  accessibilityLabel={`${p.name}, ${price(p)}, ${p.durationDays} days${
                    p.isBestValue ? ", best value" : ""
                  }`}
                  accessibilityState={{ selected: on }}
                >
                  <Radio on={on} />
                  <View style={styles.grow}>
                    <View style={styles.rowTop}>
                      <Text style={styles.planName}>{p.name}</Text>
                      {p.isBestValue && (
                        <View style={styles.tagSolid}>
                          <Text style={styles.tagSolidText}>BEST VALUE</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.muted}>{p.durationDays} days · no renewal</Text>
                    {p.weeklyEtb > 0 && <Text style={styles.finePrint}>≈ {p.weeklyEtb} ETB / week</Text>}
                  </View>
                  <Text style={styles.planPrice}>{price(p)}</Text>
                </Press>
              );
            })}
          </View>

          {current && (
            <View style={styles.summary}>
              <Text style={styles.summaryTitle}>{current.name}</Text>
              <Text style={styles.summaryPrice}>{price(current)}</Text>
              <Text style={styles.muted}>
                {current.durationDays} days of Premium, paid with {methodLabel}. Includes {downloads}{" "}
                course downloads a month; a course you buy separately keeps {purchaseDays} days.
              </Text>
              <Text style={styles.finePrint}>
                The server confirms the exact amount before the checkout opens. If the price changed
                since this screen loaded, the current amount is what you pay — never a stale lower
                price from an older app.
              </Text>
              <Press
                style={styles.primaryBtn}
                disabled={checkoutMut.isPending}
                onPress={() => startCheckout(current.id)}
                haptic={token ? "success" : undefined}
                accessibilityLabel={token ? `Continue with ${methodLabel}` : "Sign in to continue"}
              >
                <Ionicons name={token ? "arrow-forward" : "log-in-outline"} size={16} color={colors.onAccent} />
                <Text style={styles.primaryLabel}>
                  {!token
                    ? "Sign in to continue"
                    : checkoutMut.isPending
                      ? "Starting checkout…"
                      : `Continue with ${methodLabel}`}
                </Text>
              </Press>
              <Press
                style={styles.support}
                onPress={() => void Linking.openURL("mailto:support@syncourse.app")}
                accessibilityLabel="Email support"
              >
                <Ionicons name="mail-outline" size={14} color={colors.muted} />
                <Text style={styles.supportLabel}>Contact support — we answer fast</Text>
              </Press>
              {!!checkoutMut.error && (
                <Note
                  bad
                  text={errText(checkoutMut.error, "Could not start checkout. Try again in a moment.")}
                  style={styles.noteGap}
                />
              )}
            </View>
          )}
        </>
      )}

      {/* Hosted checkout hand-off. The page carries the same receiving accounts
          and collects the receipt; this panel only reports where it is. */}
      {checkout && (
        <View style={styles.resultPanel}>
          {paid ? (
            <>
              <View style={styles.resultHead}>
                <View style={styles.benefitIcon}>
                  <Ionicons name="checkmark" size={17} color={colors.success} />
                </View>
                <View style={styles.grow}>
                  <Text style={styles.resultTitle}>Payment verified — Premium is unlocked</Text>
                  <Text style={styles.muted}>
                    The transfer matched the plan amount and landed in the receiving account. You can
                    download {downloads} courses this month; a course you buy keeps {purchaseDays} days.
                  </Text>
                </View>
              </View>
              <Press
                style={styles.primaryBtn}
                onPress={() => router.push("/subscription" as never)}
                accessibilityLabel="See your subscription"
              >
                <Text style={styles.primaryLabel}>See your subscription</Text>
              </Press>
            </>
          ) : (
            <>
              <View style={styles.resultHead}>
                <View style={styles.benefitIcon}>
                  <Ionicons name="shield-checkmark" size={17} color={colors.accent} />
                </View>
                <View style={styles.grow}>
                  <Text style={styles.resultTitle}>
                    Pay{" "}
                    {checkout.amount != null
                      ? checkout.amount.toLocaleString()
                      : current
                        ? current.priceEtb.toLocaleString()
                        : "—"}{" "}
                    ETB
                  </Text>
                  <Text style={styles.muted}>
                    The secure page shows the receiving accounts and takes the transfer from your bank
                    app or wallet. Tikur Pay checks it against the bank ledger — a screenshot is never
                    trusted on its own.
                  </Text>
                </View>
              </View>

              {checkout.amount != null && current && checkout.amount !== current.priceEtb && (
                <Note
                  text={`The live price changed from ${etb(current.priceEtb)} to ${etb(
                    checkout.amount,
                  )}. The server charged the current price, not the stale one this screen loaded.`}
                  style={styles.noteGap}
                />
              )}

              {!!checkout.methods && Object.keys(checkout.methods).length > 0 && (
                <View style={styles.rails}>
                  {Object.entries(checkout.methods).map(([key, rail]) => (
                    <View key={key} style={styles.railRow}>
                      <Text style={styles.muted}>
                        {key.toUpperCase()} · {rail.accountName ?? "Syncourse"}
                      </Text>
                      <Text style={styles.railNumber} selectable>
                        {rail.accountNumber ?? rail.phoneNumber ?? ""}
                      </Text>
                    </View>
                  ))}
                </View>
              )}

              {checkout.checkoutUrl && (
                <Press
                  style={styles.primaryBtn}
                  onPress={() => void Linking.openURL(checkout.checkoutUrl as string)}
                  haptic
                  accessibilityLabel="Open the secure checkout page"
                >
                  <Ionicons name="open-outline" size={16} color={colors.onAccent} />
                  <Text style={styles.primaryLabel}>Open secure checkout page</Text>
                </Press>
              )}

              <Text style={styles.hint}>
                Submit the receipt on the secure page and this screen unlocks automatically — it checks
                the gateway every few seconds. Each transfer unlocks one account only; a receipt that
                was already used is refused.
              </Text>
              <Press style={styles.dismiss} onPress={reset} accessibilityLabel="Start over">
                <Text style={styles.dismissLabel}>Start over</Text>
              </Press>
            </>
          )}
        </View>
      )}

      </>
      )}

      {tab === "compare" && (
      <>
      {/* Table A: the real limits, side by side. Every row is returned by the
          API, so this screen cannot advertise a rule checkout refuses. */}
      <Text style={styles.heading}>Compare Free, one course and Premium</Text>
      <Text style={styles.sub}>
        Premium is best when you are working through several courses. A single course is cheaper when
        you only need that one pack.
      </Text>
      {comparison.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tableScroll}>
          <View style={styles.table}>
            <View style={[styles.tr, styles.trHead]}>
              <Text style={[styles.th, styles.thLabel]}>What you get</Text>
              <Text style={styles.th}>Free</Text>
              <Text style={styles.th}>One course</Text>
              <Text style={[styles.th, styles.thPremium]}>Premium</Text>
            </View>
            {comparison.map((row) => (
              <View key={row.key} style={styles.tr}>
                <Text style={[styles.td, styles.tdLabel]}>{row.label}</Text>
                {[row.free, row.course, row.premium].map((cell, i) => (
                  <View key={i} style={[styles.td, i === 2 && styles.tdPremium]}>
                    <Text style={[styles.cellText, !cell.included && styles.cellNo]}>{cell.text}</Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      ) : (
        <Text style={styles.muted}>Loading the comparison…</Text>
      )}

      {/* Table B: the plans, with the savings and member prices derived from the
          same live plan list the checkout charges. */}
      <Text style={styles.heading}>Compare the Premium plans</Text>
      <Text style={styles.sub}>One price, no auto-renewal. Longer passes include more downloads.</Text>
      {tablePlans.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tableScroll}>
          <View style={styles.planCards}>
            {tablePlans.map((p: PlanRow) => (
              <View key={p.id} style={[styles.planCard, p.isBestValue && styles.planCardOn]}>
                <View style={styles.rowTop}>
                  <Text style={styles.planCardName}>{p.name}</Text>
                  {p.isBestValue && (
                    <View style={styles.tagSolid}>
                      <Text style={styles.tagSolidText}>BEST VALUE</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.planCardPrice}>{etb(p.priceEtb)}</Text>
                <Text style={styles.planCardMeta}>
                  {p.durationDays} days · ≈ {etb(p.weeklyEtb)} / week
                </Text>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>Included downloads</Text>
                  <Text style={styles.factValue}>{p.downloadsIncluded}</Text>
                </View>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>Cost per course</Text>
                  <Text style={styles.factValue}>
                    {p.costPerIncludedCourseEtb == null ? "—" : etb(p.costPerIncludedCourseEtb)}
                  </Text>
                </View>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>Same number of normal courses separately</Text>
                  <Text style={styles.factValue}>
                    {p.buyingSeparatelyEtb == null ? "—" : etb(p.buyingSeparatelyEtb)}
                  </Text>
                </View>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>You save vs buying separately</Text>
                  <Text style={[styles.factValue, styles.factSave]}>
                    {p.savingsVsBuyingEtb == null || p.savingsVsBuyingEtb === 0
                      ? "—"
                      : etb(p.savingsVsBuyingEtb)}
                  </Text>
                </View>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>You save vs paying monthly</Text>
                  <Text style={[styles.factValue, styles.factSave]}>
                    {p.savingsVsMonthlyEtb === 0
                      ? "—"
                      : `${etb(p.savingsVsMonthlyEtb)} (${p.savingsVsMonthlyPct}%)`}
                  </Text>
                </View>
                <View style={styles.factRow}>
                  <Text style={styles.factLabel}>Member price on extra courses</Text>
                  <Text style={styles.factValue}>
                    {p.memberDiscountPct}% · {etb(p.memberPriceNormalEtb)} normal
                  </Text>
                </View>
                <Text style={styles.planCardFoot}>
                  Same on every plan: {certificate}, {ai.premium} AI questions a day and {earlyDays}-day
                  early access.
                </Text>
              </View>
            ))}
          </View>
        </ScrollView>
      ) : (
        <Text style={styles.muted}>Loading the plan comparison…</Text>
      )}

      {(pricing?.notes ?? []).length > 0 && (
        <View style={styles.notes}>
          {(pricing?.notes ?? []).map((note) => (
            <Text key={note} style={styles.noteLine}>
              • {note}
            </Text>
          ))}
        </View>
      )}
      </>
      )}

      <View style={styles.legal}>
        <Text style={styles.legalText}>By subscribing you agree to our</Text>
        <View style={styles.legalRow}>
          {([
            ["terms", "Terms"],
            ["privacy", "Privacy"],
            ["refund", "Refund Policy"],
          ] as const).map(([slug, label]) => (
            <Press
              key={slug}
              style={styles.legalLink}
              onPress={() => router.push(`/legal/${slug}`)}
              accessibilityLabel={label}
            >
              <Text style={styles.legalLinkText}>{label}</Text>
            </Press>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

/** The selected-state dot, shared by the method card and the plan rows. */
function Radio({ on }: { on: boolean }) {
  return <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.radioDot} />}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 18, paddingBottom: 60 },
  badge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 26,
    paddingHorizontal: 11,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
  },
  badgeText: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 0.3 },
  title: {
    color: colors.text,
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: -0.6,
    lineHeight: 33,
    marginTop: 14,
  },
  lead: { color: colors.body, fontSize: 13, lineHeight: 19, marginTop: 10 },
  active: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginTop: 16,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.successLine,
    backgroundColor: colors.successSoft,
  },
  activeText: { flex: 1, color: colors.success, fontSize: 12.5, fontWeight: "700", lineHeight: 18 },
  grow: { flex: 1, minWidth: 0 },
  muted: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  benefits: { gap: 12, marginTop: 22 },
  tabs: {
    flexDirection: "row",
    gap: 6,
    marginTop: 22,
    padding: 5,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    paddingHorizontal: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "transparent",
  },
  tabOn: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  tabText: { color: colors.muted, fontSize: 12.5, fontWeight: "700" },
  tabTextOn: { color: colors.text },
  tabHint: { color: colors.muted, fontSize: 9.5, marginTop: 1 },
  tabHintOn: { color: colors.accent },
  benefit: { flexDirection: "row", alignItems: "center", gap: 12 },
  benefitIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  benefitTitle: { color: colors.text, fontSize: 14, fontWeight: "700" },
  heading: { color: colors.text, fontSize: 17, fontWeight: "700", marginTop: 28, letterSpacing: -0.2 },
  sub: { color: colors.muted, fontSize: 12, marginTop: 5, marginBottom: 14, lineHeight: 17 },
  methodGrid: { gap: 9 },
  methodCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 68,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 13,
  },
  // One rule for the method card and the plan row alike: a lone amber border was
  // the only mark of a choice, and on a warm near-black it is easy to miss.
  cardOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  methodIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceRaised,
  },
  methodIconOn: { backgroundColor: "rgba(243,143,39,0.2)" },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 7, flexWrap: "wrap" },
  methodLabel: { color: colors.text, fontSize: 13.5, fontWeight: "700" },
  tagSolid: {
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  tagSolidText: { color: colors.onAccent, fontSize: 9, fontWeight: "800", letterSpacing: 0.5 },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  plansList: { gap: 9, marginTop: 16 },
  planSk: { height: 78, borderRadius: radius.md },
  planRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 78,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 13,
  },
  planName: { color: colors.text, fontSize: 14, fontWeight: "700" },
  finePrint: { color: colors.dim, fontSize: 11 },
  planPrice: { color: colors.text, fontSize: 17, fontWeight: "800", letterSpacing: -0.3 },
  summary: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginTop: 16,
  },
  summaryTitle: { color: colors.text, fontSize: 19, fontWeight: "800", letterSpacing: -0.3 },
  summaryPrice: {
    color: colors.text,
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.8,
    marginVertical: 5,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 18,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    marginTop: 14,
  },
  primaryLabel: { color: colors.onAccent, fontSize: 14, fontWeight: "800" },
  support: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 44,
    marginTop: 6,
  },
  supportLabel: { color: colors.muted, fontSize: 12, textDecorationLine: "underline" },
  noteGap: { marginTop: 12 },
  resultPanel: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 18,
    marginTop: 18,
  },
  resultHead: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  resultTitle: { color: colors.text, fontSize: 15, fontWeight: "800", marginBottom: 4 },
  rails: {
    marginTop: 12,
    padding: 12,
    gap: 6,
    borderRadius: radius.md,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  railRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  railNumber: { color: colors.text, fontSize: 13, fontWeight: "700", fontFamily: "monospace" },
  hint: { color: colors.dim, fontSize: 11.5, lineHeight: 16, marginTop: 12 },
  dismiss: { minHeight: 42, alignItems: "center", justifyContent: "center", marginTop: 4 },
  dismissLabel: { color: colors.muted, fontSize: 12.5, fontWeight: "700" },
  tableScroll: { marginBottom: 4 },
  table: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: colors.surface,
  },
  tr: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  trHead: { borderTopWidth: 0, backgroundColor: colors.surfaceRaised },
  th: {
    width: 128,
    paddingHorizontal: 10,
    paddingVertical: 9,
    color: colors.dim,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  thLabel: { width: 152 },
  thPremium: { color: colors.accent },
  td: {
    width: 128,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
  },
  tdLabel: {
    width: 152,
    borderLeftWidth: 0,
    color: colors.text,
    fontSize: 11.5,
    fontWeight: "600",
    lineHeight: 16,
  },
  tdPremium: { backgroundColor: colors.accentSoft },
  cellText: { color: colors.text, fontSize: 11.5, lineHeight: 16 },
  cellNo: { color: colors.dim },
  planCards: { flexDirection: "row", gap: 10, paddingRight: 4 },
  planCard: {
    width: 236,
    padding: 15,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    gap: 5,
  },
  planCardOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  planCardName: { color: colors.text, fontSize: 15, fontWeight: "800" },
  planCardPrice: { color: colors.text, fontSize: 23, fontWeight: "800", letterSpacing: -0.5, marginTop: 4 },
  planCardMeta: { color: colors.dim, fontSize: 11, marginBottom: 6 },
  factRow: { flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 4 },
  factLabel: { flex: 1, color: colors.muted, fontSize: 11.5, lineHeight: 16 },
  factValue: { color: colors.text, fontSize: 11.5, fontWeight: "700", textAlign: "right" },
  factSave: { color: colors.accent },
  planCardFoot: {
    color: colors.dim,
    fontSize: 10.5,
    lineHeight: 15,
    marginTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 8,
  },
  notes: { marginTop: 12, gap: 5 },
  noteLine: { color: colors.dim, fontSize: 11.5, lineHeight: 16 },
  legal: { alignItems: "center", marginTop: 28, gap: 2 },
  legalText: { color: colors.dim, fontSize: 11.5 },
  legalRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  legalLink: { minHeight: 36, justifyContent: "center", paddingHorizontal: 8 },
  legalLinkText: {
    color: colors.muted,
    fontSize: 11.5,
    fontWeight: "700",
    textDecorationLine: "underline",
  },
});
