"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { TopNav, Footer, BottomNav } from "@/components/Nav";
import Modal from "@/components/Modal";
import AssistantDock from "@/components/AssistantDock";
import LegalConsent from "@/components/LegalConsent";
import TelegramConnectPrompt from "@/components/TelegramConnectPrompt";
import Onboarding from "@/components/Onboarding";
import FeatureReleaseDialog from "@/components/FeatureReleaseDialog";

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAdmin = pathname?.startsWith("/admin");
  const isAssistant = pathname?.startsWith("/assistant");
  // Sign-in is a focused, full-screen task; a chat bubble over it is noise.
  const isAuth = pathname?.startsWith("/auth");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // One search shortcut for the whole site. Desktop lands the caret in the top
  // bar; a phone has no top bar, so it opens the search page, which already
  // focuses its own field. Dialogs own the keyboard while they are open.
  useEffect(() => {
    if (isAdmin) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "k") return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const field = document.querySelector<HTMLInputElement>("[data-global-search]");
      if (field) {
        event.preventDefault();
        field.focus();
        field.select();
        return;
      }
      if (pathname?.startsWith("/search")) return;
      event.preventDefault();
      router.push("/search");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isAdmin, pathname, router]);

  /* `/` jumps to search, `?` shows the shortcut sheet — the two keys people
     reach for without being told. Both stand down while a field has focus so
     typing a question mark still types one. */
  useEffect(() => {
    if (isAdmin) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const el = event.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);
      if (typing) return;
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key === "/") {
        const field = document.querySelector<HTMLInputElement>("[data-global-search]");
        if (field) {
          event.preventDefault();
          field.focus();
          field.select();
        } else if (!pathname?.startsWith("/search")) {
          event.preventDefault();
          router.push("/search");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isAdmin, pathname, router]);

  /* The footer links to this sheet; an event keeps the footer free of Shell's
     state. */
  useEffect(() => {
    const open = () => setShortcutsOpen(true);
    window.addEventListener("syncourse:shortcuts", open);
    return () => window.removeEventListener("syncourse:shortcuts", open);
  }, []);

  /* Installable web app. The manifest supplies the name, icons and standalone
     display; this worker is the piece Chrome also requires before it offers
     "Install". It forwards requests to the network, so it never serves a stale
     deploy. Development is skipped so a broken worker cannot survive a reload. */
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }, []);

  // The console is a full application, not a page of the site: it brings its own
  // breadcrumb bar, its own nav and its own "back to site" exit. Rendering the
  // public top bar above it stacked two navigations — and since both are sticky,
  // the admin bar spent every scroll hidden behind the public one.
  return (
    <div className="site-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      {!isAdmin && <TopNav />}
      <div id="main-content" className="site-main" tabIndex={-1}>
        {children}
      </div>
      {!isAdmin && <Footer />}
      {!isAdmin && <BottomNav />}
      {!isAdmin && !isAssistant && !isAuth && <AssistantDock />}
      {!isAdmin && !isAuth && <TelegramConnectPrompt />}
      {!isAdmin && !isAuth && <Onboarding />}
      {!isAdmin && !isAuth && <FeatureReleaseDialog />}
      <Modal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title="Keyboard shortcuts"
        subtitle="Everything on the site can be reached without a mouse."
        width={460}
      >
        <ul className="shortcut-list">
          {[
            ["Ctrl / ⌘ + K", "Focus the search box"],
            ["/", "Jump to search from anywhere"],
            ["Enter", "Open the highlighted result"],
            ["↑ / ↓", "Move through search suggestions"],
            ["Esc", "Close a menu, sheet or dialog"],
            ["Tab / Shift + Tab", "Move between controls"],
            ["?", "Open this list"],
          ].map(([key, what]) => (
            <li key={key}>
              <kbd>{key}</kbd>
              <span>{what}</span>
            </li>
          ))}
        </ul>
      </Modal>
      <LegalConsent />
    </div>
  );
}
