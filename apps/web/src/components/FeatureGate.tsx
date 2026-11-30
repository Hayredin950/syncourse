"use client";

import Link from "next/link";
import { ArrowLeft, Lock } from "lucide-react";
import { useFeatures } from "@/lib/features";

/**
 * Route-level gate for a feature surface.
 *
 * When the server says this viewer may not see the feature, the route renders a
 * plain "not available" page instead of the feature. Importing the page module
 * is not enough to bypass it: the data behind the page is filtered server-side
 * as well, so even the empty shell cannot leak a title or a count.
 */
export default function FeatureGate({
  feature,
  children,
}: {
  feature: string;
  children: React.ReactNode;
}) {
  const { canSee, loading } = useFeatures();

  // Waiting one paint beats flashing a locked screen for staff queued for
  // preview, or a page for a reader who is about to be told it is not released.
  if (loading) {
    return (
      <main className="wrap" style={{ padding: "80px 20px", textAlign: "center" }} aria-busy="true">
        <p className="muted">Loading…</p>
      </main>
    );
  }

  if (canSee(feature)) return <>{children}</>;

  return (
    <main className="wrap" style={{ padding: "72px 20px" }}>
      <div
        className="card"
        style={{ maxWidth: 520, margin: "0 auto", padding: "36px 28px", textAlign: "center" }}
      >
        <span
          style={{
            display: "inline-flex",
            padding: 12,
            borderRadius: 999,
            background: "var(--surface-2, rgba(255,255,255,.05))",
          }}
        >
          <Lock size={20} />
        </span>
        <h1 style={{ fontSize: 22, margin: "16px 0 6px" }}>Not available yet</h1>
        <p className="muted" style={{ margin: "0 auto", maxWidth: "42ch" }}>
          This part of Syncourse is not open to everyone yet. Check back soon — it
          will appear here the moment it is released.
        </p>
        <Link href="/" className="btn primary" style={{ marginTop: 20, display: "inline-flex" }}>
          <ArrowLeft size={14} /> Back to home
        </Link>
      </div>
    </main>
  );
}
