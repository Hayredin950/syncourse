import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Empty, Failed } from "../components/Empty";
import { Note, Toast, useToast } from "../components/Note";
import { Press } from "../components/Press";
import { Sk } from "../components/Skeleton";
import { Text, TextInput } from "../components/Type";
import * as api from "../lib/api";
import { useAuth } from "../lib/auth";
import { colors, radius } from "../lib/tokens";

const FALLBACK_PERKS = [
  { id: "downloads", label: "2 course downloads a month", detail: "Any 2 premium courses every 30 days, with member prices after that." },
  { id: "certificates", label: "Certificates of completion", detail: "A numbered certificate with a public verification page per finished course." },
  { id: "ai", label: "Bigger AI quota", detail: "A much larger daily assistant allowance." },
  { id: "early", label: "Early access", detail: "New courses open to members 7 days first." },
];

function day(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Subscription, receipts and gift codes — the `/me` subscription tab.
 *
 * The plan card and the perks list are read from the server, so the app never
 * advertises a benefit the API would not honour. Receipts download the same PDF
 * the website serves, and a gift code extends Premium on this account.
 */
export default function SubscriptionScreen() {
  const router = useRouter();
  const { user, token, refresh } = useAuth();
  const { note, say } = useToast();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const [gift, setGift] = useState("");

  const perksQuery = useQuery({ queryKey: ["payments", "perks"], queryFn: api.perks, enabled: !!token });
  const receiptsQuery = useQuery({
    queryKey: ["payments", "receipts"],
    queryFn: api.receipts,
    enabled: !!token,
  });

  const redeem = useMutation({
    mutationFn: () => api.redeemCode(gift.trim().toUpperCase()),
    onSuccess: async (r) => {
      setGift("");
      say(r.already ? "That code was already used on this account" : `Premium extended to ${day(r.planExpiresAt)}`);
      await Promise.all([perksQuery.refetch(), refresh()]);
    },
    onError: (e) => say((e as Error).message || "That code could not be redeemed", true),
  });

  if (!token) {
    return (
      <Empty
        icon="ribbon-outline"
        title="Sign in to see your subscription"
        body="Your plan, receipts and gift codes live on your account."
        action={{ label: "Sign in", href: "/auth" }}
      />
    );
  }

  const premium = user?.planType === "premium";
  const perks = perksQuery.data;
  const receipts = receiptsQuery.data ?? [];

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={perksQuery.isRefetching || receiptsQuery.isRefetching}
            onRefresh={() => {
              void perksQuery.refetch();
              void receiptsQuery.refetch();
            }}
            tintColor={colors.accent}
          />
        }
      >
        <Text style={styles.eyebrow}>ACCOUNT · SUBSCRIPTION</Text>
        <Text style={styles.title}>Your plan</Text>

        <View style={[styles.planCard, premium && styles.planCardOn]}>
          <View style={styles.planHead}>
            <Ionicons
              name={premium ? "ribbon" : "person-outline"}
              size={18}
              color={premium ? colors.accent : colors.muted}
            />
            <Text style={[styles.planName, premium && styles.planNameOn]}>
              {premium ? "Premium" : "Free plan"}
            </Text>
          </View>
          <Text style={styles.planCopy}>
            {premium
              ? `The catalogue is open and you can download ${
                  perks?.courseAccess?.downloadsPerMonth ?? 2
                } courses every 30 days${user?.planExpiresAt ? ` until ${day(user.planExpiresAt)}` : ""}. A course you buy keeps ${
                  perks?.courseAccess?.purchaseAccessDays ?? 180
                } days from purchase, even if the pass ends first.`
              : "Browsing, lists and tracking are yours. Premium courses, resources and their files need a pass or a one-time purchase."}
          </Text>
          {!premium && (
            <Press style={styles.primary} onPress={() => router.push("/premium" as never)} accessibilityLabel="Go Premium">
              <Text style={styles.primaryText}>Go Premium</Text>
              <Ionicons name="arrow-forward" size={13} color={colors.onAccent} />
            </Press>
          )}
        </View>

        {!!user?.pendingPayment && (
          <View style={styles.pending}>
            <Ionicons name="time-outline" size={18} color={colors.accent} />
            <View style={styles.pendingText}>
              <Text style={styles.pendingTitle}>
                Payment pending — {user.pendingPayment.planName.replace("_", " ")} via{" "}
                {user.pendingPayment.paymentMethod}
              </Text>
              <Text style={styles.pendingBody}>
                We're confirming your payment of {user.pendingPayment.amount} ETB. It usually takes a
                few minutes.
              </Text>
            </View>
            <Press
              style={styles.pendingBtn}
              onPress={() => router.push("/premium" as never)}
              accessibilityLabel="Finish your payment"
            >
              <Text style={styles.pendingBtnText}>Finish</Text>
            </Press>
          </View>
        )}

        <Text style={styles.sectionTitle}>WHAT PREMIUM UNLOCKS</Text>
        {perksQuery.isLoading ? (
          <Sk style={styles.sk} />
        ) : (
          <View style={styles.perks}>
            {(perks?.perks?.length ? perks.perks : FALLBACK_PERKS).map((p) => (
              <View key={p.id} style={styles.perk}>
                <View style={styles.perkIcon}>
                  <Ionicons name="flash-outline" size={15} color={colors.accent} />
                </View>
                <View style={styles.perkText}>
                  <Text style={styles.perkLabel}>{p.label}</Text>
                  <Text style={styles.perkDetail}>{p.detail}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
        {!!perks?.telegramRoomUrl && (
          <Press
            style={styles.secondary}
            onPress={() => void Linking.openURL(perks.telegramRoomUrl!)}
            accessibilityLabel="Open the Premium members' room"
          >
            <Ionicons name="chatbubbles-outline" size={14} color={colors.text} />
            <Text style={styles.secondaryText}>Open the Premium members' room</Text>
          </Press>
        )}
        <Text style={styles.fine}>
          Support: {perks?.supportEmail || "contact the team"} · assistant allowance:{" "}
          {perks?.aiQuota.premium ?? 1000} questions/day on Premium.
        </Text>

        <Text style={styles.sectionTitle}>PAYMENT RECEIPTS</Text>
        {receiptsQuery.isLoading ? (
          <Sk style={styles.sk} />
        ) : receiptsQuery.error ? (
          <Failed title="Could not load your receipts" onRetry={() => receiptsQuery.refetch()} />
        ) : receipts.length === 0 ? (
          <View style={styles.panel}>
            <Text style={styles.panelMuted}>
              Receipts appear here after a payment is approved by the bank.
            </Text>
          </View>
        ) : (
          <View style={styles.rows}>
            {receipts.map((r) => (
              <View key={r.id} style={styles.row}>
                <View style={styles.rowIcon}>
                  <Ionicons name="document-text-outline" size={16} color={colors.accent} />
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {r.number} · {r.planName}
                  </Text>
                  <Text style={styles.rowMeta}>
                    {r.amount.toLocaleString()} {r.currency} · {day(r.createdAt)}
                  </Text>
                </View>
                <Press
                  style={styles.pdf}
                  onPress={() => void Linking.openURL(api.receiptPdfUrl(r.id))}
                  accessibilityLabel={`Download receipt ${r.number}`}
                >
                  <Ionicons name="download-outline" size={13} color={colors.text} />
                  <Text style={styles.pdfText}>PDF</Text>
                </Press>
              </View>
            ))}
          </View>
        )}

        <Text style={styles.sectionTitle}>GIFT CODE</Text>
        <View style={styles.panel}>
          <Text style={styles.panelMuted}>
            Got a pass from a friend or a promotion? Redeeming it extends Premium on this account.
          </Text>
          <View style={styles.giftRow}>
            <TextInput
              style={styles.giftInput}
              value={gift}
              onChangeText={(v) => setGift(v.toUpperCase())}
              placeholder="SYN-XXXXXXXX"
              placeholderTextColor={colors.dim}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            <Press
              style={[styles.giftBtn, (redeem.isPending || gift.trim().length < 3) && styles.giftBtnOff]}
              disabled={redeem.isPending || gift.trim().length < 3}
              onPress={() => redeem.mutate()}
              accessibilityLabel="Redeem gift code"
            >
              <Text style={styles.giftBtnText}>{redeem.isPending ? "Checking…" : "Redeem"}</Text>
            </Press>
          </View>
        </View>

        <View style={styles.panel}>
          <Text style={styles.fine}>
            Certificates record that you marked every lesson or module complete. They are not exams or
            accreditation. Receipts are issued for approved payments only and carry the bank reference.
          </Text>
        </View>
      </ScrollView>
      <Toast note={note} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 52 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, marginTop: 6 },
  planCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    marginTop: 16,
    gap: 9,
  },
  planCardOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  planHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  planName: { color: colors.text, fontSize: 17, fontWeight: "800" },
  planNameOn: { color: colors.accent },
  planCopy: { color: colors.body, fontSize: 13, lineHeight: 19 },
  primary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    minHeight: 44,
    marginTop: 4,
  },
  primaryText: { color: colors.onAccent, fontSize: 13, fontWeight: "800" },
  sectionTitle: { color: colors.dim, fontSize: 11, fontWeight: "800", letterSpacing: 1, marginTop: 24, marginBottom: 8 },
  pending: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radius.md,
    padding: 13,
    marginTop: 12,
  },
  pendingText: { flex: 1, gap: 2 },
  pendingTitle: { color: colors.accent, fontSize: 12.5, fontWeight: "800" },
  pendingBody: { color: colors.muted, fontSize: 11.5, lineHeight: 16 },
  pendingBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  pendingBtnText: { color: colors.onAccent, fontSize: 11.5, fontWeight: "800" },
  sk: { height: 80, borderRadius: radius.md },
  perks: { gap: 8 },
  perk: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 13,
  },
  perkIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  perkText: { flex: 1, gap: 2 },
  perkLabel: { color: colors.text, fontSize: 13.5, fontWeight: "700" },
  perkDetail: { color: colors.muted, fontSize: 11.5, lineHeight: 16 },
  secondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    minHeight: 44,
    marginTop: 10,
  },
  secondaryText: { color: colors.text, fontSize: 12.5, fontWeight: "700" },
  fine: { color: colors.dim, fontSize: 11, lineHeight: 17, marginTop: 10 },
  panel: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
  },
  panelMuted: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  rows: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 13,
    paddingVertical: 12,
    minHeight: 60,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { color: colors.text, fontSize: 13.5, fontWeight: "600" },
  rowMeta: { color: colors.dim, fontSize: 11 },
  pdf: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  pdfText: { color: colors.text, fontSize: 11, fontWeight: "700" },
  giftRow: { flexDirection: "row", gap: 8 },
  giftInput: { flex: 1, minHeight: 44 },
  giftBtn: {
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  giftBtnOff: { opacity: 0.45 },
  giftBtnText: { color: colors.onAccent, fontSize: 13, fontWeight: "800" },
});
