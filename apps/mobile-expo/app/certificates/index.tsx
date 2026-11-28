import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Empty, Failed } from "../../components/Empty";
import { Note } from "../../components/Note";
import { Press } from "../../components/Press";
import { Sk } from "../../components/Skeleton";
import { Text, TextInput } from "../../components/Type";
import * as api from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { colors, radius } from "../../lib/tokens";

/**
 * Verify a certificate — and, when signed in, list the ones this reader owns.
 *
 * Every certificate carries a serial on its PDF. The public record shows the
 * learner name, course and issue date; a certificate is issued after every
 * lesson or module in a course is marked complete, which is self-reported
 * progress, not an exam or an accreditation.
 */
export default function CertificatesScreen() {
  const router = useRouter();
  const { token } = useAuth();
  const [serial, setSerial] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));

  const mine = useQuery({
    queryKey: ["certificates", "me"],
    queryFn: api.myCertificates,
    enabled: !!token,
  });

  const submit = () => {
    const clean = serial.trim().toUpperCase();
    if (!clean) {
      setBad("Type the serial printed on the certificate.");
      return;
    }
    setBad(null);
    router.push(`/certificates/${encodeURIComponent(clean)}` as never);
  };

  const certificates = mine.data ?? [];

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={mine.isRefetching}
          onRefresh={() => (token ? mine.refetch() : undefined)}
          tintColor={colors.accent}
        />
      }
    >
      <View style={styles.card}>
        <Ionicons name="shield-checkmark-outline" size={28} color={colors.star} />
        <Text style={styles.title}>Verify a certificate</Text>
        <Text style={styles.lede}>
          Every Syncourse certificate carries a serial number on its PDF. Type it below to see the
          public record — learner name, course and issue date. A certificate is issued after every
          lesson or module in a course is marked complete; that is self-reported progress, not an
          exam or an accreditation.
        </Text>
        <View style={styles.form}>
          <TextInput
            style={styles.input}
            value={serial}
            onChangeText={setSerial}
            placeholder="SYN-XXXX-XXXX"
            placeholderTextColor={colors.dim}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          <Press style={styles.button} onPress={submit} accessibilityLabel="Check certificate">
            <Text style={styles.buttonText}>Check</Text>
            <Ionicons name="arrow-forward" size={13} color={colors.onAccent} />
          </Press>
        </View>
        {!!bad && <Note text={bad} bad style={styles.note} />}
      </View>

      {!!token && (
        <View style={styles.mine}>
          <Text style={styles.sectionTitle}>YOUR CERTIFICATES</Text>
          {mine.isLoading ? (
            <View style={styles.skeletons}>
              {[0, 1].map((i) => (
                <Sk key={i} style={styles.rowSk} />
              ))}
            </View>
          ) : mine.error ? (
            <Failed title="Could not load your certificates" onRetry={() => mine.refetch()} />
          ) : certificates.length === 0 ? (
            <Empty
              icon="ribbon-outline"
              title="No certificates yet"
              body="Open a course, mark every lesson or module complete, then issue the certificate from the course page."
              action={{ label: "Browse courses", href: "/browse" }}
            />
          ) : (
            <View style={styles.list}>
              {certificates.map((c) => (
                <Press
                  key={c.id}
                  style={styles.row}
                  onPress={() => router.push(`/certificates/${encodeURIComponent(c.serial)}` as never)}
                  accessibilityLabel={`${c.courseTitle} certificate, issued ${new Date(c.issuedAt).toLocaleDateString()}`}
                >
                  <View style={styles.rowIcon}>
                    <Ionicons name="ribbon-outline" size={17} color={colors.accent} />
                  </View>
                  <View style={styles.rowText}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {c.courseTitle}
                    </Text>
                    <Text style={styles.rowMeta}>
                      {c.serial} · {new Date(c.issuedAt).toLocaleDateString()}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.dim} />
                </Press>
              ))}
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 44 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 18,
  },
  title: { color: colors.text, fontSize: 22, fontWeight: "800", letterSpacing: -0.4, marginTop: 8 },
  lede: { color: colors.muted, fontSize: 12.5, lineHeight: 19, marginTop: 6 },
  form: { flexDirection: "row", gap: 8, marginTop: 16 },
  input: { flex: 1 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    minHeight: 46,
  },
  buttonText: { color: colors.onAccent, fontSize: 13, fontWeight: "800" },
  note: { marginTop: 10 },
  mine: { marginTop: 24 },
  sectionTitle: { color: colors.dim, fontSize: 11, fontWeight: "800", letterSpacing: 1, marginBottom: 8 },
  skeletons: { gap: 8 },
  rowSk: { height: 62, borderRadius: radius.md },
  list: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 13,
    paddingVertical: 12,
    minHeight: 62,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { color: colors.text, fontSize: 14, fontWeight: "600" },
  rowMeta: { color: colors.dim, fontSize: 11, fontFamily: "DMMono_400Regular" },
});
