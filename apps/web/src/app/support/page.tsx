"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Clock, Mail, MessageCircle, Phone, Send } from "lucide-react";
import { get, post } from "@/lib/api";

interface SupportSettings {
  email: string;
  telegram: string | null;
  groupUrl: string | null;
  phone: string | null;
  whatsapp: string | null;
  hours: string | null;
  note: string | null;
}

/** Used only until the operator's live card arrives; never a hardcoded claim. */
const FALLBACK: SupportSettings = {
  email: "syncourse7@gmail.com",
  telegram: "https://t.me/syncourse1",
  groupUrl: "https://t.me/syncourse_chat",
  phone: null,
  whatsapp: null,
  hours: null,
  note: null,
};

/**
 * A real support destination.
 *
 * Every channel here is read from the API's editable contact card, so the
 * operator can change an email or add a phone number from Admin → Settings and
 * this page follows immediately. The form opens a ticket that reaches the
 * support inbox and the operator's Telegram.
 */
export default function SupportPage() {
  const [settings, setSettings] = useState<SupportSettings>(FALLBACK);
  const [form, setForm] = useState({ name: "", email: "", subject: "", message: "" });
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<SupportSettings>("/support/settings")
      .then((s) => setSettings({ ...FALLBACK, ...s }))
      .catch(() => {
        /* the fallback card is still a working destination */
      });
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.message.trim().length < 4) {
      setError("Please describe what you need help with.");
      return;
    }
    setSending(true);
    try {
      const res = await post<{ id: string }>("/support/tickets", {
        name: form.name.trim() || undefined,
        email: form.email.trim() || undefined,
        subject: form.subject.trim() || undefined,
        message: form.message.trim(),
      });
      setSent(res.id);
      setForm({ name: "", email: "", subject: "", message: "" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your message. Try again.");
    } finally {
      setSending(false);
    }
  };

  const channels = [
    settings.email && {
      key: "email",
      icon: <Mail size={20} className="rating" />,
      title: "Email us",
      detail: settings.email,
      href: `mailto:${settings.email}`,
      cta: "Write an email",
    },
    settings.telegram && {
      key: "telegram",
      icon: <Send size={20} className="rating" />,
      title: "Telegram channel",
      detail: handleOf(settings.telegram),
      href: settings.telegram,
      cta: "Open the channel",
    },
    settings.groupUrl && {
      key: "group",
      icon: <MessageCircle size={20} className="rating" />,
      title: "Community group",
      detail: handleOf(settings.groupUrl),
      href: settings.groupUrl,
      cta: "Join the group",
    },
    settings.whatsapp && {
      key: "whatsapp",
      icon: <Phone size={20} className="rating" />,
      title: "WhatsApp",
      detail: settings.whatsapp,
      href: `https://wa.me/${settings.whatsapp.replace(/[^\d]/g, "")}`,
      cta: "Message on WhatsApp",
    },
    settings.phone && {
      key: "phone",
      icon: <Phone size={20} className="rating" />,
      title: "Phone",
      detail: settings.phone,
      href: `tel:${settings.phone.replace(/[^\d+]/g, "")}`,
      cta: "Call us",
    },
  ].filter(Boolean) as Array<{
    key: string;
    icon: ReactNode;
    title: string;
    detail: string;
    href: string;
    cta: string;
  }>;

  return (
    <main className="page">
      <div className="page-head">
        <div className="page-head__main">
          <span className="eyebrow">Help</span>
          <h1 className="display page-head__title">Contact support</h1>
          <p className="muted" style={{ maxWidth: 620 }}>
            Payments, Premium access, a broken download, or a file that looks wrong — tell us what
            happened and we will fix it. Include the course or resource link when you can.
          </p>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14 }}>
        {channels.map((c) => (
          <a key={c.key} href={c.href} className="dark-panel dark-panel--pad" style={{ display: "block" }}>
            {c.icon}
            <h2 style={{ fontSize: 16, margin: "12px 0 4px" }}>{c.title}</h2>
            <p className="muted" style={{ fontSize: 13, margin: 0, wordBreak: "break-word" }}>{c.detail}</p>
            <span className="btn" style={{ marginTop: 14, display: "inline-flex" }}>
              {c.cta} <ArrowRight size={13} />
            </span>
          </a>
        ))}
      </div>

      {(settings.hours || settings.note) && (
        <div className="dark-panel dark-panel--pad" style={{ marginTop: 14, display: "flex", gap: 10 }}>
          <Clock size={16} style={{ flex: "none", marginTop: 2 }} />
          <div>
            {settings.hours && <p style={{ margin: 0, fontSize: 13 }}>{settings.hours}</p>}
            {settings.note && (
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>{settings.note}</p>
            )}
          </div>
        </div>
      )}

      <div className="dark-panel dark-panel--pad" style={{ marginTop: 18 }}>
        <h2 style={{ fontSize: 16, margin: "0 0 4px" }}>Send us a message</h2>
        <p className="muted" style={{ fontSize: 13, margin: "0 0 14px" }}>
          This opens a support ticket. If you are signed in and connected on Telegram, the answer
          arrives in that chat too.
        </p>

        {sent ? (
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <CheckCircle2 size={18} style={{ color: "hsl(var(--accent))", flex: "none", marginTop: 2 }} />
            <div>
              <p style={{ margin: 0, fontSize: 14 }}>Your message is with the team.</p>
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
                Ticket <code>#{sent.slice(-6)}</code>. We reply to the contact you gave us.
              </p>
              <button className="btn" style={{ marginTop: 12 }} onClick={() => setSent(null)}>
                Send another message
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} style={{ display: "grid", gap: 8 }}>
            <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 8 }}>
              <input
                className="form-input"
                placeholder="Your name (optional)"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                maxLength={80}
              />
              <input
                className="form-input"
                type="email"
                placeholder="Email for a reply (optional)"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                maxLength={160}
              />
            </div>
            <input
              className="form-input"
              placeholder="Subject (optional)"
              value={form.subject}
              onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))}
              maxLength={160}
            />
            <textarea
              className="form-input"
              placeholder="What do you need help with?"
              value={form.message}
              onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))}
              rows={6}
              maxLength={4000}
              required
            />
            {error && <p style={{ margin: 0, fontSize: 13, color: "hsl(var(--destructive))" }}>{error}</p>}
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <button className="btn primary" type="submit" disabled={sending}>
                {sending ? "Sending…" : "Send message"} <Send size={13} />
              </button>
              <span className="muted" style={{ fontSize: 12 }}>
                Prefer chat? <Link href="/me" style={{ textDecoration: "underline" }}>Connect Telegram</Link> and use <code>/support</code> in the bot.
              </span>
            </div>
          </form>
        )}
      </div>

      <div className="dark-panel dark-panel--pad" style={{ marginTop: 18 }}>
        <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>Before you write</h2>
        <ul className="muted" style={{ fontSize: 13, lineHeight: 1.7, margin: 0, paddingLeft: 18 }}>
          <li>
            Premium access follows your account, not the device. Sign in on the account that paid,
            then connect Telegram from <Link href="/me">your account page</Link>.
          </li>
          <li>
            Bot downloads need a linked Telegram account. If the bot asks you to connect, use the
            one-time link on <Link href="/me">/me</Link>.
          </li>
          <li>
            A pack that is still being checked for the uploader&apos;s ads is held briefly. The bot
            says so instead of sending an unclean file; try again in a few minutes.
          </li>
        </ul>
      </div>
    </main>
  );
}

function handleOf(url: string): string {
  const handle = url.match(/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]+)/i)?.[1];
  return handle ? `@${handle}` : url;
}
