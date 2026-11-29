import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Press } from "../components/Press";
import { Failed } from "../components/Empty";
import { Text } from "../components/Type";
import * as api from "../lib/api";
import { useAuth } from "../lib/auth";
import { colors, radius } from "../lib/tokens";

/**
 * First-run personalisation.
 *
 * The web asks for topics in a welcome modal; the phone only had the same
 * editor buried in Settings, so a new account landed on a home page that fell
 * back to "popular" with no hint that it could be personalised.
 *
 * Both buttons write `onboardedAt` through the API, which is what stops the
 * flow from reappearing — a local flag alone would forget after a reinstall and
 * would not carry over to the web.
 */

const FALLBACK = [
  "Programming",
  "Data & AI",
  "Design",
  "Business",
  "Mathematics",
  "Science",
  "Languages",
  "Exam prep",
  "Ethiopian university",
  "Books",
];

const MAX = 8;

export default function Onboarding() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, refresh } = useAuth();
  const { width } = useWindowDimensions();
  const gutter = Math.max(20, Math.round((width - 560) / 2));

  const [picked, setPicked] = useState<string[]>(user?.interests ?? []);
  const [saving, setSaving] = useState<"save" | "skip" | null>(null);
  const [error, setError] = useState("");

  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: api.categories,
  });

  const topics = (categories.data?.length
    ? categories.data.slice(0, 18).map((c) => ({ slug: c.slug, name: c.name }))
    : FALLBACK.map((name) => ({ slug: name.toLowerCase(), name }))
  ).filter((t) => Boolean(t.slug));

  const toggle = (slug: string) =>
    setPicked((current) =>
      current.includes(slug) ? current.filter((s) => s !== slug) : current.length >= MAX ? current : [...current, slug],
    );

  const finish = async (mode: "save" | "skip") => {
    setSaving(mode);
    setError("");
    try {
      await api.completeOnboarding(mode === "skip" ? [] : picked);
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await refresh();
      // `replace` so the back gesture cannot return to a flow that is done.
      router.replace("/(tabs)");
    } catch (e) {
      setError((e as Error).message || "Could not save that. Try again.");
      setSaving(null);
    }
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.badge}>
        <Ionicons name="sparkles" size={16} color={colors.accent} />
        <Text style={styles.badgeText}>WELCOME</Text>
      </View>

      <Text style={styles.title}>What do you want to learn?</Text>
      <Text style={styles.subtitle}>
        Pick a few topics and the home page, the shelves and “For you” start with what you actually came
        for. You can change this any time in Settings.
      </Text>

      {categories.isError && !categories.data ? (
        <Failed title="Could not load the topics" onRetry={() => categories.refetch()} />
      ) : (
        <>
          <View style={styles.chips}>
            {topics.map((topic) => {
              const on = picked.includes(topic.slug);
              return (
                <Press
                  key={topic.slug}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => toggle(topic.slug)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={topic.name}
                >
                  {on && <Ionicons name="checkmark" size={14} color={colors.onAccent} />}
                  <Text style={[styles.chipLabel, on && styles.chipLabelOn]}>{topic.name}</Text>
                </Press>
              );
            })}
            {categories.isLoading && topics.length === 0 && <ActivityIndicator color={colors.accent} />}
          </View>

          <Text style={styles.hint}>
            {picked.length}/{MAX} selected{picked.length === MAX ? " — remove one to add another" : ""}
          </Text>

          {!!error && <Text style={styles.error}>{error}</Text>}

          <Press
            style={[styles.primary, saving !== null && styles.disabled]}
            onPress={() => finish("save")}
            disabled={saving !== null}
            accessibilityLabel="Save my interests"
          >
            {saving === "save" ? (
              <ActivityIndicator color={colors.onAccent} />
            ) : (
              <Text style={styles.primaryLabel}>
                {picked.length === 0 ? "Continue without topics" : `Continue with ${picked.length} topic${picked.length === 1 ? "" : "s"}`}
              </Text>
            )}
          </Press>

          <Press
            style={styles.skip}
            onPress={() => finish("skip")}
            disabled={saving !== null}
            accessibilityLabel="Skip personalisation"
          >
            <Text style={styles.skipLabel}>{saving === "skip" ? "Saving…" : "Skip for now"}</Text>
          </Press>

          <Text style={styles.footnote}>
            Nothing is shared publicly. Topics only decide which shelves Syncourse puts first for you.
          </Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingTop: 56, paddingBottom: 48, gap: 14 },
  badge: { flexDirection: "row", alignItems: "center", gap: 6 },
  badgeText: { color: colors.accent, fontSize: 10, fontWeight: "800", letterSpacing: 1.6 },
  title: { color: colors.text, fontSize: 30, fontWeight: "800", letterSpacing: -0.8, lineHeight: 36 },
  subtitle: { color: colors.body, fontSize: 14, lineHeight: 21, marginBottom: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipLabel: { color: colors.text, fontSize: 13.5, fontWeight: "600" },
  chipLabelOn: { color: colors.onAccent },
  hint: { color: colors.dim, fontSize: 12 },
  error: { color: colors.danger, fontSize: 12.5 },
  primary: {
    minHeight: 50,
    marginTop: 6,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  disabled: { opacity: 0.6 },
  primaryLabel: { color: colors.onAccent, fontSize: 15, fontWeight: "800" },
  skip: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  skipLabel: { color: colors.muted, fontSize: 14, fontWeight: "600" },
  footnote: { color: colors.dim, fontSize: 11, lineHeight: 16, textAlign: "center", marginTop: 4 },
});
