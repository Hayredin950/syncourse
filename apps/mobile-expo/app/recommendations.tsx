import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import React, { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { CourseCard } from "../components/CourseCard";
import { Empty, Failed } from "../components/Empty";
import { Press } from "../components/Press";
import { SkGrid } from "../components/Skeleton";
import { Text, TextInput } from "../components/Type";
import * as api from "../lib/api";
import { useAuth } from "../lib/auth";
import { colors, radius } from "../lib/tokens";
import type { CourseSummary } from "../lib/types";

const SORTS = [
  { id: "match", label: "Best match" },
  { id: "rating", label: "Top rated" },
  { id: "newest", label: "Newest" },
  { id: "downloads", label: "Most downloaded" },
  { id: "a-z", label: "A–Z" },
] as const;

/**
 * The full "For you" shelf.
 *
 * The home rail shows a slice; this screen is where a reader can see the whole
 * set without a carousel. The ranking is the same explainable profile the course
 * pages use — categories, tags, lecturers and level, nudged by what the reader
 * saved, downloaded, liked, rated and clicked. No embeddings, no model call.
 */
export default function RecommendationsScreen() {
  const { user, loading } = useAuth();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const [q, setQ] = useState("");
  const [level, setLevel] = useState("all");
  const [sort, setSort] = useState<string>("match");

  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["recommendations", "for-you", !!user],
    queryFn: () => api.forYou(24),
    enabled: !loading && !!user,
  });

  const courses = data?.courses ?? [];
  const levels = useMemo(
    () => Array.from(new Set(courses.map((c) => c.level).filter(Boolean))),
    [courses],
  );

  /* The API already ordered by relevance. Filtering and re-sorting happen here
     because the whole shelf is in memory — a round trip per keystroke would only
     add latency. */
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const next = courses.filter((c) => {
      if (level !== "all" && c.level !== level) return false;
      if (!needle) return true;
      return (
        c.title.toLowerCase().includes(needle) ||
        (c.description ?? "").toLowerCase().includes(needle) ||
        (c.categoryNames ?? []).some((n) => n.toLowerCase().includes(needle))
      );
    });
    if (sort === "rating") return [...next].sort((a, b) => b.ratingAvg - a.ratingAvg);
    if (sort === "newest")
      return [...next].sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || ""));
    if (sort === "downloads") return [...next].sort((a, b) => b.downloadCount - a.downloadCount);
    if (sort === "a-z") return [...next].sort((a, b) => a.title.localeCompare(b.title));
    return next;
  }, [courses, q, level, sort]);

  // Two posters per row, with the same 12px gutter the catalogue uses.
  const cardW = Math.min(172, Math.floor((width - gutter * 2 - 12) / 2));

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={isRefetching}
          onRefresh={() => (user ? refetch() : undefined)}
          tintColor={colors.accent}
        />
      }
    >
      <View style={styles.eyebrowRow}>
        <Ionicons name="sparkles" size={12} color={colors.star} />
        <Text style={styles.eyebrow}>PICKED FOR YOU</Text>
      </View>
      <Text style={styles.title}>For you</Text>
      <Text style={styles.lede}>
        {data?.source === "personalised"
          ? "Built from what you have saved, downloaded and rated — the topics and lecturers you keep coming back to."
          : "Popular right now. Save, download or rate a course and this shelf starts reading your taste."}
      </Text>

      {loading || (user && isLoading) ? (
        <View style={styles.sk}>
          <SkGrid n={6} />
        </View>
      ) : !user ? (
        <Empty
          icon="sparkles-outline"
          title="Sign in to get your shelf"
          body="Recommendations come from your own activity — the courses you save, download and rate. Until then this is just the popular list."
          action={{ label: "Sign in", href: "/auth" }}
        />
      ) : error ? (
        <Failed title="Could not load your shelf" onRetry={() => refetch()} />
      ) : courses.length === 0 ? (
        <Empty
          icon="sparkles-outline"
          title="Nothing to recommend yet"
          body="Save or download a course and a shelf appears here on the next visit."
          action={{ label: "Find a first course", href: "/browse" }}
        />
      ) : (
        <>
          <View style={styles.toolbar}>
            <View style={styles.searchWrap}>
              <Ionicons name="search" size={15} color={colors.dim} />
              <TextInput
                style={styles.search}
                value={q}
                onChangeText={setQ}
                placeholder="Search your shelf…"
                placeholderTextColor={colors.dim}
                autoCorrect={false}
              />
              {!!q && (
                <Press onPress={() => setQ("")} accessibilityLabel="Clear search">
                  <Ionicons name="close-circle" size={16} color={colors.dim} />
                </Press>
              )}
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            <Chip label="All levels" on={level === "all"} onPress={() => setLevel("all")} />
            {levels.map((l) => (
              <Chip key={l} label={l} on={level === l} onPress={() => setLevel(l)} />
            ))}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {SORTS.map((s) => (
              <Chip key={s.id} label={s.label} on={sort === s.id} onPress={() => setSort(s.id)} />
            ))}
          </ScrollView>

          {shown.length === 0 ? (
            <Empty
              icon="search-outline"
              title="Nothing matches those filters"
              body="Try a broader word or another level."
              action={{
                label: "Clear filters",
                onPress: () => {
                  setQ("");
                  setLevel("all");
                  setSort("match");
                },
              }}
            />
          ) : (
            <View style={styles.grid}>
              {shown.map((c: CourseSummary) => (
                <CourseCard key={c.id} course={c} width={cardW} />
              ))}
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Press style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityLabel={label}>
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Press>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 44 },
  eyebrowRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, marginTop: 6 },
  lede: { color: colors.muted, fontSize: 13.5, lineHeight: 20, marginTop: 6, maxWidth: 620 },
  sk: { marginTop: 22 },
  toolbar: { marginTop: 18 },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
    minHeight: 44,
  },
  search: { flex: 1, paddingVertical: 0 },
  chips: { gap: 7, paddingTop: 10, paddingRight: 4 },
  chip: {
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  chipOn: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  chipText: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  chipTextOn: { color: colors.accent },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 20 },
});
