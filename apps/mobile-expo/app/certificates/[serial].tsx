import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useState } from "react";
import { Linking, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Empty, Failed } from "../../components/Empty";
import { Press } from "../../components/Press";
import { Sk } from "../../components/Skeleton";
import { Text, TextInput } from "../../components/Type";
import * as api from "../../lib/api";
import { colors, radius } from "../../lib/tokens";

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * The public certificate record.
 *
 * Reached by serial from the verify screen, a share link or a notification. It
 * shows exactly what the PDF says — learner, course, unit kind and issue date —
 * plus the PDF itself and a way to check another serial.
 */
export default function CertificateScreen() {
  const { serial } = useLocalSearchParams<{ serial: string }>();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["certificate", serial],
    queryFn: () => api.certificate(serial!),
    enabled: !!serial,
    retry: 1,
  });

  const check = () => {
    const clean = query.trim().toUpperCase();
    if (clean) router.push(`/certificates/${encodeURIComponent(clean)}` as never);
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
      keyboardShouldPersistTaps="handled"
    >
      {isLoading ? (
        <Sk style={styles.sk} />
      ) : error || !data ? (
        <Empty
          icon="shield-outline"
          title="No certificate matches that number"
          body="Check the serial printed on the PDF. Certificates are only issued after every lesson or module in a course is marked complete."
          action={{ label: "Try another serial", onPress: () => router.replace("/certificates" as never) }}
        />
      ) : (
        <>
          <View style={styles.certificate}>
            <Text style={styles.eyebrow}>SYNCOURSE</Text>
            <Text style={styles.certTitle}>Certificate of completion</Text>
            <Text style={styles.verifiedLine}>Verified record · issued {formatDate(data.issuedAt)}</Text>

            <Text style={styles.label}>This certifies that</Text>
            <Text style={styles.learner}>{data.learnerName}</Text>

            <Text style={styles.label}>completed every {data.unitLabel ?? "lesson"} in</Text>
            <Text style={styles.course}>{data.courseTitle}</Text>

            <View style={styles.validBadge}>
              <Ionicons name="checkmark-circle" size={14} color={colors.success} />
              <Text style={styles.validText}>Valid</Text>
            </View>

            <Text style={styles.serial}>{data.serial}</Text>

            <View style={styles.actions}>
              <Press
                style={styles.primary}
                onPress={() => void Linking.openURL(api.certificatePdfUrl(data.serial))}
                accessibilityLabel="Download the certificate PDF"
              >
                <Ionicons name="download-outline" size={14} color={colors.onAccent} />
                <Text style={styles.primaryText}>Download PDF</Text>
              </Press>
              <Press
                style={styles.secondary}
                onPress={() => router.push(`/courses/${data.courseSlug}` as never)}
                accessibilityLabel="View the course"
              >
                <Text style={styles.secondaryText}>View the course</Text>
              </Press>
            </View>

            <Text style={styles.small}>
              This certificate records that the learner marked every {data.unitLabel ?? "lesson"} complete
              on Syncourse. It is not an examination, accreditation or a guarantee of competence.
            </Text>
          </View>

          <View style={styles.checkCard}>
            <Text style={styles.checkTitle}>Check another certificate</Text>
            <View style={styles.form}>
              <TextInput
                style={styles.input}
                value={query}
                onChangeText={setQuery}
                placeholder="SYN-XXXX-XXXX"
                placeholderTextColor={colors.dim}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={check}
              />
              <Press style={styles.button} onPress={check} accessibilityLabel="Verify another certificate">
                <Text style={styles.buttonText}>Verify</Text>
                <Ionicons name="arrow-forward" size={13} color={colors.onAccent} />
              </Press>
            </View>
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 44 },
  sk: { height: 420, borderRadius: radius.md },
  certificate: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 22,
    alignItems: "center",
  },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.4 },
  certTitle: { color: colors.text, fontSize: 24, fontWeight: "800", letterSpacing: -0.5, marginTop: 6 },
  verifiedLine: { color: colors.muted, fontSize: 12, marginTop: 3, textAlign: "center" },
  label: { color: colors.muted, fontSize: 13, marginTop: 24 },
  learner: { color: colors.text, fontSize: 27, fontWeight: "800", marginTop: 6, textAlign: "center" },
  course: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: 5, textAlign: "center" },
  validBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: colors.successLine,
    backgroundColor: colors.successSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    paddingVertical: 7,
    marginTop: 22,
  },
  validText: { color: colors.success, fontSize: 12, fontWeight: "800" },
  serial: {
    color: colors.text,
    fontSize: 12.5,
    letterSpacing: 1.4,
    marginTop: 16,
    fontFamily: "DMMono_400Regular",
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center", marginTop: 18 },
  primary: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  primaryText: { color: colors.onAccent, fontSize: 12.5, fontWeight: "800" },
  secondary: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 18,
    paddingVertical: 11,
  },
  secondaryText: { color: colors.text, fontSize: 12.5, fontWeight: "700" },
  small: { color: colors.dim, fontSize: 10.5, lineHeight: 16, marginTop: 22, textAlign: "center" },
  checkCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    marginTop: 14,
  },
  checkTitle: { color: colors.text, fontSize: 13.5, fontWeight: "700" },
  form: { flexDirection: "row", gap: 8, marginTop: 10 },
  input: { flex: 1 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    minHeight: 46,
  },
  buttonText: { color: colors.onAccent, fontSize: 12.5, fontWeight: "800" },
});
