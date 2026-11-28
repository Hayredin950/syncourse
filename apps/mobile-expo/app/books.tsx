import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Empty, Failed } from "../components/Empty";
import { Press } from "../components/Press";
import { Sk } from "../components/Skeleton";
import { Text } from "../components/Type";
import * as api from "../lib/api";
import { colors, radius } from "../lib/tokens";
import type { CategoryNode } from "../lib/types";

/**
 * Book shelves.
 *
 * Books are resources with `type=book`, so they keep the same card, reader and
 * Premium gate. This screen is only the shelf index — Psychology, Philosophy,
 * Engineering, Computer science — and every shelf opens the resource library
 * filtered to its category.
 */
export default function BooksScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["categories", "tree"],
    queryFn: api.categoryTree,
    staleTime: 60_000,
  });

  const root: CategoryNode | null = data?.find((c) => c.slug === "books") ?? null;
  const shelves = root?.children ?? [];

  const openShelf = (shelf: CategoryNode) =>
    router.push({ pathname: "/resources", params: { category: shelf.slug } } as never);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => refetch()} tintColor={colors.accent} />
      }
    >
      <Text style={styles.eyebrow}>LIBRARY · BOOKS</Text>
      <Text style={styles.title}>Books worth keeping</Text>
      <Text style={styles.lede}>
        Psychology, philosophy, engineering and computer science titles with author, edition and ISBN
        on every page. Open-licensed and public-domain books are hosted here; anything else links to
        the publisher instead.
      </Text>
      {!!root && (
        <Text style={styles.count}>
          {root.resourceCount.toLocaleString()} book{root.resourceCount === 1 ? "" : "s"}
        </Text>
      )}

      {isLoading ? (
        <View style={styles.skeletons}>
          {[0, 1, 2, 3].map((i) => (
            <Sk key={i} style={styles.shelfSk} />
          ))}
        </View>
      ) : error ? (
        <Failed title="We couldn't load the book shelves" onRetry={() => refetch()} />
      ) : shelves.length === 0 ? (
        <Empty
          icon="book-outline"
          title="No books yet"
          body="Books appear here once a title is uploaded with its author and edition. Only material we may distribute is hosted."
          action={{ label: "Browse the whole library", href: "/resources" }}
        />
      ) : (
        <View style={styles.grid}>
          {shelves.map((shelf) => (
            <Press
              key={shelf.id}
              style={styles.shelf}
              onPress={() => openShelf(shelf)}
              accessibilityLabel={`${shelf.name}, ${shelf.resourceCount} titles`}
            >
              <Text style={styles.shelfIcon}>{shelf.icon || "📖"}</Text>
              <Text style={styles.shelfName}>{shelf.name}</Text>
              <Text style={styles.shelfCount}>
                {shelf.resourceCount.toLocaleString()} title{shelf.resourceCount === 1 ? "" : "s"}
              </Text>
              <View style={styles.openRow}>
                <Text style={styles.openText}>Open shelf</Text>
                <Ionicons name="arrow-forward" size={11} color={colors.accent} />
              </View>
            </Press>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 44 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, marginTop: 6 },
  lede: { color: colors.muted, fontSize: 13.5, lineHeight: 20, marginTop: 8, maxWidth: 620 },
  count: { color: colors.dim, fontSize: 12, marginTop: 10, fontFamily: "DMMono_400Regular" },
  skeletons: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 22 },
  shelfSk: { width: "47%", height: 132, borderRadius: radius.md },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 22 },
  shelf: {
    flexGrow: 1,
    flexBasis: 150,
    minHeight: 142,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    gap: 4,
  },
  shelfIcon: { fontSize: 26 },
  shelfName: { color: colors.text, fontSize: 16, fontWeight: "700", marginTop: 4 },
  shelfCount: { color: colors.muted, fontSize: 12.5 },
  openRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: "auto", paddingTop: 10 },
  openText: { color: colors.accent, fontSize: 11.5, fontWeight: "700" },
});
