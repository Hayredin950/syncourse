"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, Crown, Send, Sparkles } from "lucide-react";
import Modal from "@/components/Modal";
import { get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { TelegramLinkStatus, TelegramLinkToken } from "@/lib/types";

interface TopicRow {
  slug: string;
  name: string;
}

/**
 * A three-step welcome, shown once per account.
 *
 * Every step is optional: the "Skip" link finishes the flow and sets
 * `onboardedAt`, so a reader who does not care is never asked again. The
 * Telegram step is the useful one — bot downloads need the link — but it still
 * does not block browsing the site.
 */

const FALLBACK_INTERESTS = [
  "Programming",
  "Data & AI",
  "Design",
  "Business",
  "Mathematics",
  "Science",
  "Languages",
  "Exam prep",
  "Ethiopian university",
  "Books",
];

const STEPS = ["Interests", "Telegram", "Plan"] as const;

export default function Onboarding() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, token, refresh, isPremium } = useAuth();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [topics, setTopics] = useState<TopicRow[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  /** The plan step is a real choice: Premium takes the reader to checkout. */
  const [wantsPremium, setWantsPremium] = useState(false);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const eligible =
    Boolean(token && user) &&
    !user?.onboardedAt &&
    !pathname?.startsWith("/auth") &&
    !pathname?.startsWith("/admin");

  useEffect(() => {
    if (!eligible) return;
    const timer = setTimeout(() => setOpen(true), 900);
    return () => clearTimeout(timer);
  }, [eligible]);

  useEffect(() => {
    if (!open) return;
    get<TopicRow[]>("/categories")
      .then((rows) =>
        setTopics(
          rows.length
            ? rows.slice(0, 18).map((c) => ({ slug: c.slug, name: c.name }))
            : FALLBACK_INTERESTS.map((name) => ({ slug: name.toLowerCase(), name })),
        ),
      )
      .catch(() =>
        setTopics(FALLBACK_INTERESTS.map((name) => ({ slug: name.toLowerCase(), name }))),
      );
  }, [open]);

  const stopPolling = useCallback(() => {
    if (poll.current) {
      clearInterval(poll.current);
      poll.current = null;
    }
    setWaiting(false);
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const connect = async () => {
    setLinking(true);
    try {
      const minted = await post<TelegramLinkToken>("/telegram/link");
      window.open(minted.link, "_blank", "noopener,noreferrer");
      stopPolling();
      setWaiting(true);
      let tries = 0;
      poll.current = setInterval(async () => {
        tries += 1;
        try {
          const status = await get<TelegramLinkStatus>("/telegram/link");
          if (status.linked) {
            stopPolling();
            await refresh();
          }
        } catch {
          // A dropped poll is not a failed link; keep waiting until the cap.
        }
        if (tries >= 90) stopPolling();
      }, 2000);
    } catch {
      // The step is optional; a failed mint must not trap the reader here.
      stopPolling();
    } finally {
      setLinking(false);
    }
  };

  const finish = async (skipped = false) => {
    setSaving(true);
    stopPolling();
    try {
      await post("/users/me/onboarding", { interests: skipped ? [] : picked });
      await refresh();
      setOpen(false);
      if (!skipped && wantsPremium) router.push("/premium");
    } catch {
      // Closing is better than a dialog that cannot be dismissed; the next
      // visit simply asks again.
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const toggle = (slug: string) =>
    setPicked((current) =>
      current.includes(slug) ? current.filter((s) => s !== slug) : current.length >= 8 ? current : [...current, slug],
    );

  return (
    <Modal
      open
      onClose={() => void finish(true)}
      title="Welcome to Syncourse"
      subtitle={`Step ${step + 1} of ${STEPS.length} · ${STEPS[step]}`}
      width={520}
      footer={
        <div className="sheet-foot__row">
          <button type="button" className="btn ghost" onClick={() => void finish(true)} disabled={saving}>
            Skip
          </button>
          {step > 0 && (
            <button type="button" className="btn" onClick={() => setStep((s) => s - 1)} disabled={saving}>
              Back
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" className="btn primary btn--grow" onClick={() => setStep((s) => s + 1)}>
              Continue
            </button>
          ) : (
            <button type="button" className="btn primary btn--grow" onClick={() => void finish()} disabled={saving}>
              {saving ? "Saving…" : "Start learning"}
            </button>
          )}
        </div>
      }
    >
      {step === 0 && (
        <div>
          <p className="muted" style={{ marginTop: 0, fontSize: 13, lineHeight: 1.55 }}>
            Pick a few topics so the home page can put the useful shelves first. You can still browse
            everything, and change this later in your profile.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>
            {topics.map((topic) => {
              const on = picked.includes(topic.slug);
              return (
                <button
                  key={topic.slug}
                  type="button"
                  onClick={() => toggle(topic.slug)}
                  className={`btn ${on ? "primary" : ""}`}
                  style={{ borderRadius: 999, padding: "8px 14px", fontSize: 12.5 }}
                  aria-pressed={on}
                >
                  {on && <Check size={12} />} {topic.name}
                </button>
              );
            })}
          </div>
          <p className="muted" style={{ fontSize: 11.5, marginBottom: 0 }}>
            {picked.length}/8 selected
          </p>
        </div>
      )}

      {step === 1 && (
        <div>
          <div className="dark-panel dark-panel--pad" style={{ display: "flex", gap: 12 }}>
            <Send size={20} className="rating" style={{ flexShrink: 0 }} />
            <div style={{ fontSize: 13, lineHeight: 1.55 }}>
              <strong>Connect Telegram</strong>
              <p className="muted" style={{ margin: "4px 0 0" }}>
                The bot delivers course files to a direct chat. The link is single-use, expires in
                10 minutes, and can be moved to another Telegram account at any time.
              </p>
            </div>
          </div>
          {user?.telegramLinked ? (
            <p className="muted" style={{ marginTop: 14, display: "flex", gap: 6, alignItems: "center" }}>
              <Check size={14} /> Telegram is connected.
            </p>
          ) : (
            <button
              type="button"
              className="btn primary"
              style={{ marginTop: 14 }}
              onClick={() => void connect()}
              disabled={linking || waiting}
            >
              <Send size={13} /> {waiting ? "Waiting for Telegram…" : linking ? "Opening…" : "Connect Telegram"}
            </button>
          )}
        </div>
      )}

      {step === 2 && (
        <div style={{ display: "grid", gap: 10 }}>
          <p className="muted" style={{ marginTop: 0, fontSize: 13, lineHeight: 1.55 }}>
            Both plans browse the same catalogue. Premium adds the parts that cost us money to keep
            running — not a different library.
          </p>
          <button
            type="button"
            className="dark-panel dark-panel--pad"
            aria-pressed={!wantsPremium}
            onClick={() => setWantsPremium(false)}
            style={{
              display: "flex",
              gap: 12,
              textAlign: "left",
              color: "inherit",
              border: !wantsPremium ? "1px solid hsl(var(--primary))" : "1px solid transparent",
              cursor: "pointer",
            }}
          >
            <Sparkles size={20} style={{ flexShrink: 0 }} />
            <div style={{ fontSize: 13 }}>
              <strong>Free {!wantsPremium && <Check size={12} />}</strong>
              <p className="muted" style={{ margin: "4px 0 0" }}>
                Browse, search, save, review and download every free pack.
              </p>
            </div>
          </button>
          <button
            type="button"
            className="dark-panel dark-panel--pad"
            aria-pressed={wantsPremium}
            onClick={() => setWantsPremium(true)}
            style={{
              display: "flex",
              gap: 12,
              textAlign: "left",
              color: "inherit",
              border: wantsPremium ? "1px solid hsl(var(--primary))" : "1px solid transparent",
              cursor: "pointer",
            }}
          >
            <Crown size={20} className="rating" style={{ flexShrink: 0 }} />
            <div style={{ fontSize: 13 }}>
              <strong>Premium {wantsPremium && <Check size={12} />}</strong>
              <p className="muted" style={{ margin: "4px 0 0" }}>
                Unlocks Premium packs, one-tap vault delivery, resume and offline library.
                {isPremium ? " Your pass is already active." : ""}
              </p>
              {!isPremium && (
                <span className="mono" style={{ fontSize: 11, display: "inline-block", marginTop: 8 }}>
                  Choosing this finishes the welcome and opens the Premium page.
                </span>
              )}
            </div>
          </button>
        </div>
      )}

    </Modal>
  );
}
