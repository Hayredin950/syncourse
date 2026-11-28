import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import React from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Empty, Failed } from "../components/Empty";
import { Markdown } from "../components/Markdown";
import { Sk } from "../components/Skeleton";
import { Text } from "../components/Type";
import * as api from "../lib/api";
import { colors, radius } from "../lib/tokens";

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * "What's new" — every shipped change, newest first.
 *
 * Release notes are written in the admin console, so this screen needs no app
 * release to stay current. It is public on purpose: a reader deciding whether
 * to trust a small product should be able to see that it is still being worked
 * on. This is the website's `/updates` feed, not the app-version changelog —
 * that one lives on `/changelog` and drives the OTA banner.
 */
export default function UpdatesScreen() {
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const { data, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ["updates"],
    queryFn: () => api.updates(30),
  });

  const notes = data?.updates ?? [];

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      refreshControl={
        <RefreshControl refreshing={isRefetching} onRefresh={() => refetch()} tintColor={colors.accent} />
      }
    >
      <View style={styles.head}>
        <Ionicons name="sparkles" size={20} color={colors.star} />
        <Text style={styles.title}>What's new</Text>
      </View>
      <Text style={styles.lede}>
        Product changes, fixes and improvements — written by the team, newest first.
      </Text>

      {isLoading ? (
        <View style={styles.skeletons}>
          {[0, 1, 2].map((i) => (
            <Sk key={i} style={styles.noteSk} />
          ))}
        </View>
      ) : error ? (
        <Failed title="Could not load updates" onRetry={() => refetch()} />
      ) : notes.length === 0 ? (
        <Empty
          icon="sparkles-outline"
          title="No release notes yet"
          body="The first one will appear here."
        />
      ) : (
        <View style={styles.list}>
          {notes.map((note) => (
            <View key={note.id} style={styles.card}>
              <View style={styles.cardHead}>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>v{note.version}</Text>
                </View>
                <Text style={styles.cardTitle}>{note.title}</Text>
                <Text style={styles.date}>{day(note.publishedAt)}</Text>
              </View>
              <View style={styles.body}>
                <Markdown text={note.body} />
              </View>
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
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: colors.text, fontSize: 24, fontWeight: "800", letterSpacing: -0.5 },
  lede: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 5, marginBottom: 18 },
  skeletons: { gap: 12 },
  noteSk: { height: 120, borderRadius: radius.md },
  list: { gap: 14 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
  },
  cardHead: { flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" },
  badge: {
    backgroundColor: colors.accentSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  badgeText: { color: colors.accent, fontSize: 11, fontWeight: "800" },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: "700", flexShrink: 1 },
  date: { color: colors.dim, fontSize: 11, marginLeft: "auto" },
  body: { marginTop: 10 },
});
