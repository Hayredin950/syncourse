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
 * Ethiopian study material.
 *
 * The shelf is a taxonomy, not a feed: a student arrives knowing their year and
 * department, so this is the tree (Freshman → year, Engineering → department,
 * University) and each branch is one tap from the material. Every branch opens
 * the resource library with a category filter — the same library and the same
 * Premium gate as everything else.
 */
export default function EthiopianScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["categories", "tree"],
    queryFn: api.categoryTree,
    staleTime: 60_000,
  });

  const root: CategoryNode | null = data?.find((c) => c.slug === "ethiopian") ?? null;
  const branches = root?.children ?? [];

  const open = (slug: string) =>
    router.push({ pathname: "/resources", params: { category: slug } } as never);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => refetch()} tintColor={colors.accent} />
      }
    >
      <Text style={styles.eyebrow}>ETHIOPIAN · STUDY MATERIAL</Text>
      <Text style={styles.title}>Notes, slides and exams by year</Text>
      <Text style={styles.lede}>
        Freshman and engineering material grouped the way a student looks for it: year first, then
        department, then course. Every pack is cleaned before it is published, and only material we
        are allowed to share is hosted here.
      </Text>
      {!!root && (
        <Text style={styles.count}>
          {root.resourceCount.toLocaleString()} item{root.resourceCount === 1 ? "" : "s"}
        </Text>
      )}

      {isLoading ? (
        <View style={styles.skeletons}>
          {[0, 1, 2].map((i) => (
            <Sk key={i} style={styles.branchSk} />
          ))}
        </View>
      ) : error ? (
        <Failed title="We couldn't load the Ethiopian shelves" onRetry={() => refetch()} />
      ) : branches.length === 0 ? (
        <Empty
          icon="school-outline"
          title="The shelves are being filled"
          body="Study material appears here as soon as it is uploaded, cleaned and approved. Check back, or ask in the community for a specific course."
          action={{ label: "Browse the whole library", href: "/resources" }}
        />
      ) : (
        <View style={styles.branches}>
          {branches.map((branch) => (
            <View key={branch.id} style={styles.branch}>
              <View style={styles.branchHead}>
                <Text style={styles.branchName}>
                  {branch.icon ? `${branch.icon} ` : ""}
                  {branch.name}
                </Text>
                <Press onPress={() => open(branch.slug)} accessibilityLabel={`See all ${branch.name}`}>
                  <View style={styles.seeAll}>
                    <Text style={styles.seeAllText}>See all</Text>
                    <Ionicons name="arrow-forward" size={11} color={colors.muted} />
                  </View>
                </Press>
              </View>
              {branch.children.length === 0 ? (
                <Text style={styles.branchEmpty}>Nothing published in this branch yet.</Text>
              ) : (
                <View style={styles.chips}>
                  {branch.children.map((child) => (
                    <Press
                      key={child.id}
                      style={styles.chip}
                      onPress={() => open(child.slug)}
                      accessibilityLabel={`${child.name}, ${child.resourceCount + child.courseCount} items`}
                    >
                      <Text style={styles.chipText}>
                        {child.icon ? `${child.icon} ` : ""}
                        {child.name}
                      </Text>
                      <Text style={styles.chipCount}>{child.resourceCount + child.courseCount}</Text>
                    </Press>
                  ))}
                </View>
              )}
            </View>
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
  skeletons: { gap: 12, marginTop: 22 },
  branchSk: { height: 112, borderRadius: radius.md },
  branches: { gap: 14, marginTop: 22 },
  branch: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
  },
  branchHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  branchName: { color: colors.text, fontSize: 17, fontWeight: "700", flexShrink: 1 },
  seeAll: { flexDirection: "row", alignItems: "center", gap: 4 },
  seeAllText: { color: colors.muted, fontSize: 12 },
  branchEmpty: { color: colors.muted, fontSize: 13, marginTop: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chipText: { color: colors.text, fontSize: 12.5 },
  chipCount: { color: colors.dim, fontSize: 11, fontFamily: "DMMono_400Regular" },
});
