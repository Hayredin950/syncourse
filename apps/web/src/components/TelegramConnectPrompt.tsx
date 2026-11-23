"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Send, ShieldCheck } from "lucide-react";
import Modal from "@/components/Modal";
import { Toast } from "@/components/Toast";
import { get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/useToast";
import type { TelegramLinkStatus, TelegramLinkToken } from "@/lib/types";

const DISMISS_KEY = "syncourse:telegram-prompt-dismissed";
const REMIND_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * First-login nudge for the Telegram link.
 *
 * Bot downloads need a numeric Telegram id, but a new reader only discovers
 * that when a download refuses to start. This asks once after sign-in, lets
 * them connect without leaving the page, and comes back after a few days if
 * they dismiss it without connecting.
 */
export default function TelegramConnectPrompt() {
  const pathname = usePathname();
  const { user, token, refresh } = useAuth();
  const { toast, setToast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const eligible =
    Boolean(token && user) &&
    Boolean(user?.onboardedAt) &&
    !user?.telegramLinked &&
    !user?.telegramUsername &&
    !pathname?.startsWith("/auth") &&
    !pathname?.startsWith("/me") &&
    !pathname?.startsWith("/admin");

  useEffect(() => {
    if (!eligible) return;
    let dismissedAt = 0;
    try {
      dismissedAt = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    } catch {
      dismissedAt = 0;
    }
    if (Date.now() - dismissedAt < REMIND_AFTER_MS) return;
    const timer = setTimeout(() => setOpen(true), 1200);
    return () => clearTimeout(timer);
  }, [eligible]);

  const stopPolling = useCallback(() => {
    if (poll.current) {
      clearInterval(poll.current);
      poll.current = null;
    }
    setWaiting(false);
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const connect = async () => {
    setBusy(true);
    try {
      const minted = await post<TelegramLinkToken>("/telegram/link");
      window.open(minted.link, "_blank", "noopener,noreferrer");
      setWaiting(true);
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
            setOpen(false);
            setToast("Telegram connected — bot downloads are unlocked");
            return;
          }
        } catch {
          // A dropped poll is not a failed link; keep waiting until the cap.
        }
        if (tries >= 90) stopPolling();
      }, 2000);
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not start the Telegram link");
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // Private mode still gets the dialog; it just is not remembered.
    }
    stopPolling();
    setOpen(false);
  };

  if (!open) return <Toast message={toast} />;

  return (
    <>
      <Modal
        open
        onClose={dismiss}
        title="Connect Telegram"
        subtitle="One tap links this account to the bot. Free and Premium downloads both use it."
        width={440}
        footer={
          <div className="sheet-foot__row">
            <button type="button" className="btn" onClick={dismiss}>
              Not now
            </button>
            <button type="button" className="btn primary btn--grow" onClick={() => void connect()} disabled={busy || waiting}>
              <Send size={13} /> {waiting ? "Waiting for Telegram…" : busy ? "Opening…" : "Connect Telegram"}
            </button>
          </div>
        }
      >
        <div className="dark-panel dark-panel--pad" style={{ display: "flex", gap: 12 }}>
          <ShieldCheck size={20} className="rating" style={{ flexShrink: 0 }} />
          <div style={{ fontSize: 13, lineHeight: 1.55 }}>
            <strong>Why connect?</strong>
            <p className="muted" style={{ margin: "4px 0 0" }}>
              The bot delivers files to a Telegram chat, so it needs to know which Syncourse account
              is asking. The link is single-use, expires in 10 minutes, and can be moved to another
              Telegram account from your account page at any time.
            </p>
          </div>
        </div>
      </Modal>
      <Toast message={toast} />
    </>
  );
}
