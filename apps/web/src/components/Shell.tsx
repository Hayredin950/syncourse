"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { TopNav, Footer, BottomNav } from "@/components/Nav";
import AssistantDock from "@/components/AssistantDock";
import LegalConsent from "@/components/LegalConsent";
import TelegramConnectPrompt from "@/components/TelegramConnectPrompt";
import Onboarding from "@/components/Onboarding";

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isAdmin = pathname?.startsWith("/admin");
  const isAssistant = pathname?.startsWith("/assistant");
  // Sign-in is a focused, full-screen task; a chat bubble over it is noise.
  const isAuth = pathname?.startsWith("/auth");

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
      <LegalConsent />
    </div>
  );
}
