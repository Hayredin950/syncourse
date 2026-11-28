import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import React, { useState } from "react";
import {
  Linking,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Empty, Failed } from "../components/Empty";
import { Note, Toast, useToast } from "../components/Note";
import { Press } from "../components/Press";
import { Sk } from "../components/Skeleton";
import { Text, TextInput } from "../components/Type";
import * as api from "../lib/api";
import { useAuth } from "../lib/auth";
import { colors, radius } from "../lib/tokens";
import type { SupportSettings, SupportTicket } from "../lib/types";

const FALLBACK: SupportSettings = {
  email: "",
  telegram: "https://t.me/syncourse1",
  groupUrl: "https://t.me/syncourse_chat",
  phone: null,
  whatsapp: null,
  hours: null,
  note: null,
};

const handleOf = (url: string | null): string => {
  if (!url) return "";
  return url.replace(/^https?:\/\/(t\.me\/|wa\.me\/)?/i, "@").replace(/\/$/, "");
};

function day(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * A real support destination.
 *
 * Every channel is read from the API's editable contact card, so the operator
 * can change an email or add a phone number from Admin → Settings and this
 * screen follows immediately. The form opens a ticket that reaches the support
 * inbox and the operator's Telegram; signed-in readers can follow the thread.
 */
export default function SupportScreen() {
  const { user, token } = useAuth();
  const { note, say } = useToast();
  const { width } = useWindowDimensions();
  const gutter = Math.max(16, Math.round((width - 720) / 2));

  const settingsQuery = useQuery({ queryKey: ["support", "settings"], queryFn: api.supportSettings });
  const settings: SupportSettings = { ...FALLBACK, ...(settingsQuery.data ?? {}) };

  const ticketsQuery = useQuery({
    queryKey: ["support", "tickets"],
    queryFn: api.mySupportTickets,
    enabled: !!token,
  });
  const tickets = ticketsQuery.data ?? [];

  const [form, setForm] = useState({ name: "", email: "", subject: "", message: "" });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openId, setOpenId] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [replying, setReplying] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const submit = async () => {
    setError(null);
    if (form.message.trim().length < 4) {
      setError("Please describe what you need help with.");
      return;
    }
    setSending(true);
    try {
      await api.createSupportTicket({
        name: form.name.trim() || undefined,
        email: form.email.trim() || user?.email || undefined,
        subject: form.subject.trim() || undefined,
        message: form.message.trim(),
      });
      setForm({ name: "", email: "", subject: "", message: "" });
      say("Message sent — we'll reply by email");
      if (token) await ticketsQuery.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your message. Try again.");
    } finally {
      setSending(false);
    }
  };

  const sendReply = async (ticket: SupportTicket) => {
    const text = reply.trim();
    if (text.length < 2) return;
    setReplying(true);
    setReplyError(null);
    try {
      await api.replySupportTicket(ticket.id, text);
      setReply("");
      setOpenId(null);
      say("Reply sent");
      await ticketsQuery.refetch();
    } catch (e) {
      setReplyError(e instanceof Error ? e.message : "Could not send your reply. Try again.");
    } finally {
      setReplying(false);
    }
  };

  const channels = [
    settings.email && {
      key: "email",
      icon: "mail-outline" as const,
      title: "Email us",
      detail: settings.email,
      href: `mailto:${settings.email}`,
      cta: "Write an email",
    },
    settings.telegram && {
      key: "telegram",
      icon: "paper-plane-outline" as const,
      title: "Telegram channel",
      detail: handleOf(settings.telegram),
      href: settings.telegram,
      cta: "Open the channel",
    },
    settings.groupUrl && {
      key: "group",
      icon: "chatbubbles-outline" as const,
      title: "Community group",
      detail: handleOf(settings.groupUrl),
      href: settings.groupUrl,
      cta: "Join the group",
    },
    settings.whatsapp && {
      key: "whatsapp",
      icon: "logo-whatsapp" as const,
      title: "WhatsApp",
      detail: settings.whatsapp,
      href: `https://wa.me/${settings.whatsapp.replace(/[^\d]/g, "")}`,
      cta: "Message on WhatsApp",
    },
    settings.phone && {
      key: "phone",
      icon: "call-outline" as const,
      title: "Phone",
      detail: settings.phone,
      href: `tel:${settings.phone.replace(/[^\d+]/g, "")}`,
      cta: "Call us",
    },
  ].filter(Boolean) as {
    key: string;
    icon: keyof typeof Ionicons.glyphMap;
    title: string;
    detail: string;
    href: string;
    cta: string;
  }[];

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingHorizontal: gutter }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={settingsQuery.isRefetching || ticketsQuery.isRefetching}
            onRefresh={() => {
              void settingsQuery.refetch();
              if (token) void ticketsQuery.refetch();
            }}
            tintColor={colors.accent}
          />
        }
      >
        <Text style={styles.eyebrow}>SUPPORT</Text>
        <Text style={styles.title}>Talk to a person</Text>
        <Text style={styles.lede}>
          Ask about a download, a payment, or a course that will not open. The form opens a ticket that
          reaches the team; the channels below are the fastest way in.
        </Text>
        {!!settings.hours && <Text style={styles.hours}>Hours · {settings.hours}</Text>}
        {!!settings.note && <Text style={styles.noteText}>{settings.note}</Text>}

        {settingsQuery.isLoading ? (
          <View style={styles.skeletons}>
            {[0, 1, 2].map((i) => (
              <Sk key={i} style={styles.channelSk} />
            ))}
          </View>
        ) : (
          <View style={styles.channels}>
            {channels.map((c) => (
              <Press
                key={c.key}
                style={styles.channel}
                onPress={() => void Linking.openURL(c.href)}
                accessibilityLabel={`${c.title}: ${c.detail}`}
              >
                <View style={styles.channelIcon}>
                  <Ionicons name={c.icon} size={19} color={colors.accent} />
                </View>
                <View style={styles.channelText}>
                  <Text style={styles.channelTitle}>{c.title}</Text>
                  <Text style={styles.channelDetail} numberOfLines={1}>
                    {c.detail}
                  </Text>
                </View>
                <Ionicons name="open-outline" size={15} color={colors.dim} />
              </Press>
            ))}
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Open a ticket</Text>
          <Text style={styles.cardLede}>
            {token
              ? "We reply to your account email. Add a subject so it is easy to find later."
              : "Add an email address so we can send you the answer."}
          </Text>

          <TextInput
            style={styles.input}
            value={form.name}
            onChangeText={set("name")}
            placeholder="Your name (optional)"
            placeholderTextColor={colors.dim}
          />
          {!token && (
            <TextInput
              style={styles.input}
              value={form.email}
              onChangeText={set("email")}
              placeholder="Email address"
              placeholderTextColor={colors.dim}
              autoCapitalize="none"
              keyboardType="email-address"
              autoCorrect={false}
            />
          )}
          <TextInput
            style={styles.input}
            value={form.subject}
            onChangeText={set("subject")}
            placeholder="Subject (optional)"
            placeholderTextColor={colors.dim}
          />
          <TextInput
            style={[styles.input, styles.textarea]}
            value={form.message}
            onChangeText={set("message")}
            placeholder="What do you need help with?"
            placeholderTextColor={colors.dim}
            multiline
            textAlignVertical="top"
          />

          {!!error && <Note text={error} bad style={styles.note} />}

          <Press
            style={[styles.button, sending && styles.buttonBusy]}
            onPress={submit}
            disabled={sending}
            accessibilityLabel="Send support message"
          >
            <Ionicons name="send" size={14} color={colors.onAccent} />
            <Text style={styles.buttonText}>{sending ? "Sending…" : "Send message"}</Text>
          </Press>
        </View>

        {!!token && (
          <View style={styles.mine}>
            <Text style={styles.sectionTitle}>YOUR CONVERSATIONS</Text>
            {ticketsQuery.isLoading ? (
              <View style={styles.skeletons}>
                {[0, 1].map((i) => (
                  <Sk key={i} style={styles.ticketSk} />
                ))}
              </View>
            ) : ticketsQuery.error ? (
              <Failed title="Could not load your tickets" onRetry={() => ticketsQuery.refetch()} />
            ) : tickets.length === 0 ? (
              <Empty
                icon="chatbubble-ellipses-outline"
                title="No conversations yet"
                body="A ticket you open here will stay in this list, with every reply."
              />
            ) : (
              <View style={styles.tickets}>
                {tickets.map((ticket) => {
                  const open = openId === ticket.id;
                  return (
                    <View key={ticket.id} style={styles.ticket}>
                      <Press
                        style={styles.ticketHead}
                        onPress={() => {
                          setOpenId(open ? null : ticket.id);
                          setReply("");
                          setReplyError(null);
                        }}
                        accessibilityLabel={`${ticket.subject}, ${ticket.status}`}
                      >
                        <View style={styles.ticketHeadText}>
                          <Text style={styles.ticketSubject} numberOfLines={2}>
                            {ticket.subject}
                          </Text>
                          <Text style={styles.ticketMeta}>
                            {ticket.status} · {day(ticket.lastMessageAt)}
                          </Text>
                        </View>
                        <Ionicons
                          name={open ? "chevron-up" : "chevron-down"}
                          size={16}
                          color={colors.dim}
                        />
                      </Press>

                      {open && (
                        <View style={styles.thread}>
                          {ticket.messages.map((m) => {
                            const fromTeam = m.direction !== "user";
                            return (
                              <View
                                key={m.id}
                                style={[styles.bubble, fromTeam ? styles.bubbleTeam : styles.bubbleMe]}
                              >
                                <Text style={styles.bubbleWho}>
                                  {fromTeam ? m.authorName || "Syncourse support" : "You"} · {day(m.createdAt)}
                                </Text>
                                <Text style={styles.bubbleBody}>{m.body}</Text>
                              </View>
                            );
                          })}

                          {!!replyError && <Note text={replyError} bad style={styles.note} />}

                          <TextInput
                            style={[styles.input, styles.replyInput]}
                            value={reply}
                            onChangeText={setReply}
                            placeholder="Write a reply…"
                            placeholderTextColor={colors.dim}
                            multiline
                            textAlignVertical="top"
                          />
                          <Press
                            style={[styles.button, replying && styles.buttonBusy]}
                            onPress={() => sendReply(ticket)}
                            disabled={replying}
                            accessibilityLabel="Send reply"
                          >
                            <Text style={styles.buttonText}>{replying ? "Sending…" : "Reply"}</Text>
                          </Press>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}
      </ScrollView>
      <Toast note={note} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingVertical: 16, paddingBottom: 52 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  title: { color: colors.text, fontSize: 26, fontWeight: "800", letterSpacing: -0.6, marginTop: 6 },
  lede: { color: colors.muted, fontSize: 13.5, lineHeight: 20, marginTop: 6, maxWidth: 620 },
  hours: { color: colors.dim, fontSize: 12, marginTop: 8 },
  noteText: { color: colors.muted, fontSize: 12.5, lineHeight: 18, marginTop: 6 },
  skeletons: { gap: 8, marginTop: 18 },
  channelSk: { height: 66, borderRadius: radius.md },
  channels: { gap: 8, marginTop: 18 },
  channel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  channelIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  channelText: { flex: 1, gap: 2 },
  channelTitle: { color: colors.text, fontSize: 14, fontWeight: "700" },
  channelDetail: { color: colors.muted, fontSize: 12 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    marginTop: 22,
    gap: 9,
  },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: "800" },
  cardLede: { color: colors.muted, fontSize: 12.5, lineHeight: 18, marginBottom: 3 },
  input: {
    backgroundColor: colors.bg,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingHorizontal: 13,
    paddingVertical: 11,
    fontSize: 13.5,
    minHeight: 44,
  },
  textarea: { minHeight: 110 },
  note: { marginTop: 2 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: colors.accent,
    borderRadius: radius.pill,
    minHeight: 46,
    marginTop: 4,
  },
  buttonBusy: { opacity: 0.6 },
  buttonText: { color: colors.onAccent, fontSize: 13.5, fontWeight: "800" },
  mine: { marginTop: 26 },
  sectionTitle: { color: colors.dim, fontSize: 11, fontWeight: "800", letterSpacing: 1, marginBottom: 8 },
  ticketSk: { height: 66, borderRadius: radius.md },
  tickets: { gap: 8 },
  ticket: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden",
  },
  ticketHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 12,
    minHeight: 62,
  },
  ticketHeadText: { flex: 1, gap: 2 },
  ticketSubject: { color: colors.text, fontSize: 14, fontWeight: "700" },
  ticketMeta: { color: colors.dim, fontSize: 11.5, textTransform: "capitalize" },
  thread: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    padding: 13,
    gap: 9,
  },
  bubble: { borderRadius: radius.md, padding: 11, gap: 3, maxWidth: "92%" },
  bubbleMe: { alignSelf: "flex-end", backgroundColor: colors.accentSoft },
  bubbleTeam: { alignSelf: "flex-start", backgroundColor: colors.surfaceRaised },
  bubbleWho: { color: colors.dim, fontSize: 10.5 },
  bubbleBody: { color: colors.body, fontSize: 13, lineHeight: 19 },
  replyInput: { minHeight: 76 },
});
