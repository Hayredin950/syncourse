import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { Linking, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Press } from "../components/Press";
import { Text } from "../components/Type";
import { colors, radius } from "../lib/tokens";

const RELEASES = "https://github.com/Hayredin950/syncourse/releases";
const asset = (file: string) => `${RELEASES}/latest/download/${file}`;

interface Build {
  id: string;
  os: string;
  detail: string;
  blurb: string;
  file: string;
  format: string;
  icon: keyof typeof Ionicons.glyphMap;
}

/**
 * The app builds, mirrored from `apps/web/src/lib/apps.ts`.
 *
 * Inside the app this page is mostly a share target — you already have one of
 * these builds — but a reader who signed in on a phone may want the desktop
 * client too, and a shared link should land somewhere real rather than a
 * not-found screen.
 */
const BUILDS: Build[] = [
  {
    id: "android",
    os: "Android",
    detail: "Android 7.0+",
    blurb: "Install the APK directly. Updates come from the same link; no store account needed.",
    file: "syncourse-android.apk",
    format: "APK",
    icon: "logo-android",
  },
  {
    id: "windows",
    os: "Windows",
    detail: "Windows 10/11 · 64-bit",
    blurb: "Unzip anywhere and run syncourse.exe. No installer, no admin rights.",
    file: "syncourse-windows-x64.zip",
    format: "ZIP",
    icon: "logo-windows",
  },
  {
    id: "linux",
    os: "Linux",
    detail: "x86_64 · glibc",
    blurb: "Unpack the archive and run the binary inside. GTK 3 is the only system dependency.",
    file: "syncourse-linux-x64.tar.gz",
    format: "tar.gz",
    icon: "logo-tux",
  },
  {
    id: "macos",
    os: "macOS",
    detail: "Apple silicon · macOS 11+",
    blurb: "Open the disk image and drag Syncourse to Applications. Unsigned build: right-click → Open the first time.",
    file: "syncourse-macos-arm64.dmg",
    format: "DMG",
    icon: "logo-apple",
  },
];

export default function DownloadScreen() {
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));

  return (
    <ScrollView style={styles.screen} contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}>
      <Text style={styles.eyebrow}>APPS · EVERY PLATFORM</Text>
      <Text style={styles.title}>Take Syncourse with you</Text>
      <Text style={styles.lede}>
        The same library, downloads and account on every screen. Builds are published on GitHub
        Releases; the links below always point at the newest one.
      </Text>

      <View style={styles.grid}>
        {BUILDS.map((build) => (
          <View key={build.id} style={styles.card}>
            <View style={styles.cardHead}>
              <View style={styles.icon}>
                <Ionicons name={build.icon} size={20} color={colors.accent} />
              </View>
              <View style={styles.cardHeadText}>
                <Text style={styles.os}>{build.os}</Text>
                <Text style={styles.detail}>{build.detail}</Text>
              </View>
              <View style={styles.format}>
                <Text style={styles.formatText}>{build.format}</Text>
              </View>
            </View>
            <Text style={styles.blurb}>{build.blurb}</Text>
            <Press
              style={styles.cta}
              onPress={() => void Linking.openURL(asset(build.file))}
              accessibilityLabel={`Download Syncourse for ${build.os}`}
            >
              <Ionicons name="download-outline" size={14} color={colors.onAccent} />
              <Text style={styles.ctaText}>Download for {build.os}</Text>
            </Press>
          </View>
        ))}
      </View>

      <View style={styles.noteCard}>
        <Ionicons name="information-circle-outline" size={18} color={colors.accent} />
        <Text style={styles.noteText}>
          iOS builds are distributed through TestFlight while the app is in review. The mobile app
          updates itself in place; a desktop build is a fresh download.
        </Text>
      </View>

      <Press
        style={styles.releases}
        onPress={() => void Linking.openURL(RELEASES)}
        accessibilityLabel="Open all releases on GitHub"
      >
        <Text style={styles.releasesText}>All releases and version notes</Text>
        <Ionicons name="open-outline" size={14} color={colors.accent} />
      </Press>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 44 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, marginTop: 6 },
  lede: { color: colors.muted, fontSize: 13.5, lineHeight: 20, marginTop: 8, maxWidth: 620 },
  grid: { gap: 12, marginTop: 22 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    gap: 10,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 11 },
  icon: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  cardHeadText: { flex: 1, gap: 2 },
  os: { color: colors.text, fontSize: 16, fontWeight: "700" },
  detail: { color: colors.muted, fontSize: 11.5 },
  format: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  formatText: { color: colors.dim, fontSize: 10, fontWeight: "800", fontFamily: "DMMono_400Regular" },
  blurb: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    minHeight: 44,
  },
  ctaText: { color: colors.onAccent, fontSize: 13, fontWeight: "800" },
  noteCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 14,
    marginTop: 18,
  },
  noteText: { color: colors.muted, fontSize: 12.5, lineHeight: 18, flex: 1 },
  releases: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    marginTop: 16,
    minHeight: 44,
  },
  releasesText: { color: colors.accent, fontSize: 13, fontWeight: "700" },
});
