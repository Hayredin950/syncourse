import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useLocalSearchParams } from "expo-router";
import React, { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Empty } from "../components/Empty";
import { Note } from "../components/Note";
import { Press } from "../components/Press";
import { Text, TextInput } from "../components/Type";
import * as api from "../lib/api";
import { colors, radius } from "../lib/tokens";
import type { AssistantAnswer } from "../lib/types";

interface Turn {
  role: "user" | "assistant";
  content: string;
  answer?: AssistantAnswer;
}

const SUGGESTIONS = [
  "What can I download for free?",
  "How do certificates work?",
  "Which course should I start with?",
  "How do I pay with Telebirr?",
];

/**
 * The study assistant.
 *
 * Answers come from the same retrieval pipeline the website uses: course files
 * when the question is about a subject, the product's own knowledge when it is
 * about Syncourse. A `product` answer cites nothing on purpose — it is not a
 * quote from a course — and the two are labelled differently so a reader can
 * tell which one they got.
 */
export default function AssistantScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ course?: string; q?: string }>();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));
  const scrollRef = useRef<ScrollView | null>(null);

  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState(typeof params.q === "string" ? params.q : "");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({ queryKey: ["assistant", "status"], queryFn: api.assistantStatus });

  const send = async (raw?: string) => {
    const clean = (raw ?? question).replace(/\s+/g, " ").trim();
    if (clean.length < 3 || asking) return;
    setError(null);
    setQuestion("");
    const history = turns
      .slice(-8)
      .map((t) => ({ role: t.role, content: t.content.slice(0, 1200) }));
    setTurns((prev) => [...prev, { role: "user", content: clean }]);
    setAsking(true);
    try {
      const answer = await api.askAssistant({
        question: clean,
        history,
        ...(params.course ? { courseSlug: params.course } : {}),
      });
      setTurns((prev) => [...prev, { role: "assistant", content: answer.answer, answer }]);
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The assistant could not answer that.");
      // Put the question back so the reader does not have to retype it.
      setTurns((prev) => prev.slice(0, -1));
      setQuestion(clean);
    } finally {
      setAsking(false);
    }
  };

  const remaining = status.data?.viewer?.remaining;
  const cap = status.data?.viewer?.cap;

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={90}
    >
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.head}>
          <View style={styles.glyph}>
            <Ionicons name="sparkles" size={18} color={colors.accent} />
          </View>
          <View style={styles.headText}>
            <Text style={styles.title}>Study assistant</Text>
            <Text style={styles.subtitle}>
              {status.data?.enabled === false
                ? "Switched off right now."
                : typeof remaining === "number" && typeof cap === "number"
                  ? `${remaining} of ${cap} questions left today`
                  : "Ask about a course, a file, or how Syncourse works."}
            </Text>
          </View>
        </View>

        {turns.length === 0 ? (
          <View style={styles.empty}>
            <Empty
              icon="chatbubble-ellipses-outline"
              title="Ask me anything about the library"
              body="I can point you to the right course, find a file, or explain how downloads, certificates and payments work."
            />
            <View style={styles.suggestions}>
              {SUGGESTIONS.map((s) => (
                <Press key={s} style={styles.suggestion} onPress={() => void send(s)} accessibilityLabel={s}>
                  <Text style={styles.suggestionText}>{s}</Text>
                  <Ionicons name="arrow-forward" size={12} color={colors.accent} />
                </Press>
              ))}
            </View>
          </View>
        ) : (
          <View style={styles.thread}>
            {turns.map((turn, i) =>
              turn.role === "user" ? (
                <View key={i} style={styles.me}>
                  <Text style={styles.meText}>{turn.content}</Text>
                </View>
              ) : (
                <View key={i} style={styles.answer}>
                  <View style={styles.answerHead}>
                    <Ionicons name="sparkles" size={12} color={colors.accent} />
                    <Text style={styles.answerWho}>
                      {turn.answer?.scope === "product" ? "About Syncourse" : "From the library"}
                    </Text>
                    {turn.answer?.mode === "extractive" && (
                      <Text style={styles.modeBadge}>EXTRACT</Text>
                    )}
                  </View>
                  <Text style={styles.answerText}>{turn.content}</Text>

                  {!!turn.answer?.notice && <Note text={turn.answer.notice} bad style={styles.notice} />}

                  {!!turn.answer?.citations.length && (
                    <View style={styles.citations}>
                      {turn.answer.citations.slice(0, 4).map((c, ci) => (
                        <View key={ci} style={styles.citation}>
                          <Ionicons name="document-text-outline" size={12} color={colors.dim} />
                          <Text style={styles.citationText} numberOfLines={2}>
                            {c.title}
                            {c.courseTitle ? ` · ${c.courseTitle}` : ""}
                          </Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {!!turn.answer?.courses.length && (
                    <View style={styles.courses}>
                      {turn.answer.courses.slice(0, 4).map((c) => (
                        <Press
                          key={c.id}
                          style={styles.course}
                          onPress={() => router.push(`/courses/${c.slug}` as never)}
                          accessibilityLabel={c.title}
                        >
                          <View style={styles.courseText}>
                            <Text style={styles.courseTitle} numberOfLines={2}>
                              {c.title}
                            </Text>
                            <Text style={styles.courseMeta}>
                              {c.level}
                              {c.isPremium ? " · Premium" : ""}
                              {c.locked ? " · locked" : ""}
                            </Text>
                          </View>
                          <Ionicons name="chevron-forward" size={14} color={colors.dim} />
                        </Press>
                      ))}
                    </View>
                  )}
                </View>
              ),
            )}
            {asking && (
              <View style={styles.thinking}>
                <Text style={styles.thinkingText}>Looking through the library…</Text>
              </View>
            )}
          </View>
        )}

        {!!error && <Note text={error} bad style={styles.error} />}
      </ScrollView>

      <View style={[styles.composer, { paddingHorizontal: gutter }]}>
        <TextInput
          style={styles.input}
          value={question}
          onChangeText={setQuestion}
          placeholder="Ask a question…"
          placeholderTextColor={colors.dim}
          multiline
          maxLength={500}
          onSubmitEditing={() => void send()}
        />
        <Press
          style={[styles.send, (asking || question.trim().length < 3) && styles.sendBusy]}
          onPress={() => void send()}
          disabled={asking || question.trim().length < 3}
          accessibilityLabel="Send question"
        >
          <Ionicons name="arrow-up" size={18} color={colors.onAccent} />
        </Press>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 24 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  glyph: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  headText: { flex: 1, gap: 2 },
  title: { color: colors.text, fontSize: 20, fontWeight: "800", letterSpacing: -0.4 },
  subtitle: { color: colors.muted, fontSize: 12 },
  empty: { marginTop: 8 },
  suggestions: { gap: 8, marginTop: -8 },
  suggestion: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  suggestionText: { color: colors.text, fontSize: 13, flex: 1 },
  thread: { gap: 14, marginTop: 20 },
  me: {
    alignSelf: "flex-end",
    maxWidth: "86%",
    backgroundColor: colors.accentSoft,
    borderRadius: radius.md,
    borderTopRightRadius: 4,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  meText: { color: colors.text, fontSize: 14, lineHeight: 20 },
  answer: {
    alignSelf: "stretch",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 14,
    gap: 9,
  },
  answerHead: { flexDirection: "row", alignItems: "center", gap: 5 },
  answerWho: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 0.4 },
  modeBadge: {
    color: colors.dim,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.6,
    marginLeft: "auto",
  },
  answerText: { color: colors.body, fontSize: 14, lineHeight: 21 },
  notice: { marginTop: 2 },
  citations: { gap: 5, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 8 },
  citation: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  citationText: { color: colors.dim, fontSize: 11.5, lineHeight: 16, flex: 1 },
  courses: { gap: 6 },
  course: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.sm,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  courseText: { flex: 1, gap: 1 },
  courseTitle: { color: colors.text, fontSize: 13, fontWeight: "600" },
  courseMeta: { color: colors.dim, fontSize: 10.5, textTransform: "capitalize" },
  thinking: { paddingVertical: 8 },
  thinkingText: { color: colors.dim, fontSize: 12.5 },
  error: { marginTop: 14 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingTop: 10,
    paddingBottom: Platform.OS === "ios" ? 26 : 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.bg,
  },
  input: {
    flex: 1,
    maxHeight: 130,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 14,
  },
  send: {
    width: 46,
    height: 46,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBusy: { opacity: 0.45 },
});
