import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import { FlatList, Image, RefreshControl, StyleSheet, useWindowDimensions, View } from "react-native";
import { Empty, Failed } from "../../components/Empty";
import { Press } from "../../components/Press";
import { SkRows } from "../../components/Skeleton";
import { Text, TextInput } from "../../components/Type";
import * as api from "../../lib/api";
import { cloudinaryUrl } from "../../lib/cloudinary";
import { colors, radius } from "../../lib/tokens";
import { plural } from "../../lib/types";

/** Client-side, because /organizations returns the full publisher list. */
const SORTS = [
  { id: "a-z", label: "A–Z" },
  { id: "most-courses", label: "Most courses" },
  { id: "most-subscribers", label: "Most subscribers" },
] as const;

type SortId = (typeof SORTS)[number]["id"];

export default function OrganizationsIndex() {
  const router = useRouter();
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["organizations"],
    queryFn: api.organizations,
  });
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortId>("a-z");

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = (data ?? []).filter((o) => {
      if (!needle) return true;
      return (
        o.name.toLowerCase().includes(needle) ||
        (o.description ?? "").toLowerCase().includes(needle)
      );
    });
    return [...rows].sort((a, b) => {
      if (sort === "most-courses") {
        return (b.courseCount ?? 0) - (a.courseCount ?? 0) || a.name.localeCompare(b.name);
      }
      if (sort === "most-subscribers") {
        return (b.subscribers ?? 0) - (a.subscribers ?? 0) || a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });
  }, [data, query, sort]);

  if (isLoading) {
    return (
      <View style={styles.loading}>
        <SkRows n={7} thumb={48} />
      </View>
    );
  }
  if (error) {
    return <Failed title="Could not load the publishers" onRetry={() => refetch()} />;
  }

  const total = data?.length ?? 0;

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      data={shown}
      keyboardShouldPersistTaps="handled"
      keyExtractor={(o) => o.id}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => refetch()} tintColor={colors.accent} />
      }
      ListHeaderComponent={
        <View style={styles.head}>
          <Text style={styles.title}>Channels & schools</Text>
          <Text style={styles.subtitle}>
            {total === 0
              ? "Everyone publishing on Syncourse"
              : query.trim()
                ? `${shown.length} of ${plural(total, "publisher")}`
                : plural(total, "publisher")}
          </Text>

          <View style={styles.inputWrap}>
            <Ionicons name="search" size={16} color={colors.dim} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search channels and schools"
              placeholderTextColor={colors.dim}
              style={styles.input}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              accessibilityLabel="Search publishers"
            />
            {query.length > 0 && (
              <Press onPress={() => setQuery("")} accessibilityLabel="Clear the search" style={styles.clear}>
                <Ionicons name="close-circle" size={17} color={colors.dim} />
              </Press>
            )}
          </View>

          <View style={styles.sortRow}>
            {SORTS.map((s) => {
              const on = sort === s.id;
              return (
                <Press
                  key={s.id}
                  onPress={() => setSort(s.id)}
                  style={[styles.sortChip, on && styles.sortChipOn]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`Sort by ${s.label}`}
                >
                  <Text style={[styles.sortLabel, on && styles.sortLabelOn]}>{s.label}</Text>
                </Press>
              );
            })}
          </View>
        </View>
      }
      ListEmptyComponent={
        total > 0 ? (
          <Empty
            icon="search-outline"
            title={`Nothing matches “${query.trim()}”`}
            body="Try a shorter name, or clear the search to see every publisher."
            action={{ label: "Clear search", onPress: () => setQuery("") }}
          />
        ) : (
          <Empty
            icon="business-outline"
            title="No publishers yet"
            body="Channels and schools appear here as soon as their first course is live."
          />
        )
      }
      renderItem={({ item }) => {
        const logo = cloudinaryUrl(item.logoUrl, { width: 96, height: 96 });
        const meta = `${plural(item.subscribers ?? 0, "subscriber")} · ${plural(item.courseCount ?? 0, "course")}`;
        return (
          <Press
            style={styles.card}
            onPress={() => router.push(`/organizations/${item.slug}`)}
            accessibilityLabel={`${item.name}. ${meta}`}
          >
            <View style={styles.logo}>
              {logo ? (
                <Image source={{ uri: logo }} style={styles.logoImg} resizeMode="cover" />
              ) : (
                <Text style={styles.initial}>{item.name.charAt(0).toUpperCase()}</Text>
              )}
            </View>
            <View style={styles.cardBody}>
              <Text style={styles.name} numberOfLines={1}>
                {item.name}
              </Text>
              {!!item.description && (
                <Text style={styles.muted} numberOfLines={1}>
                  {item.description}
                </Text>
              )}
              <Text style={styles.muted}>{meta}</Text>
            </View>
            {/* Was a "›" glyph at 20px, which sits on a different baseline per OS. */}
            <Ionicons name="chevron-forward" size={17} color={colors.dim} />
          </Press>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, gap: 10, paddingBottom: 40, flexGrow: 1 },
  loading: { flex: 1, backgroundColor: colors.bg, padding: 16 },
  head: { marginBottom: 4, gap: 10 },
  title: { color: colors.text, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 },
  subtitle: { color: colors.muted, fontSize: 12.5 },
  inputWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 14,
  },
  input: { flex: 1, color: colors.text, paddingVertical: 10, fontSize: 14 },
  clear: { padding: 2 },
  sortRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  sortChip: {
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  sortChipOn: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  sortLabel: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  sortLabelOn: { color: colors.accent },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 76,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  logo: {
    width: 48,
    height: 48,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  logoImg: { width: "100%", height: "100%" },
  initial: { color: colors.accent, fontSize: 18, fontWeight: "800" },
  cardBody: { flex: 1, minWidth: 0, gap: 2 },
  name: { color: colors.text, fontSize: 14.5, fontWeight: "700" },
  muted: { color: colors.muted, fontSize: 11.5 },
});
