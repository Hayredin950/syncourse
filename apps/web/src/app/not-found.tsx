"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Sk } from "@/components/Skeleton";
import { CourseDetailView } from "./courses/[slug]/page-client";
import { ResourceDetailView } from "./resources/[slug]/page-client";
import LecturerPage from "./lecturers/[slug]/page-client";
import PublisherPage from "@/components/PublisherPage";
import CertificatePage from "./certificates/[serial]/page-client";
import PathDetailPage from "./paths/[id]/page-client";
import LessonPage from "./courses/[slug]/lessons/[lessonId]/page-client";
import ProfilePage from "./u/[username]/page-client";

/**
 * Smart 404 — Cloudflare Pages serves this page for ANY unmatched URL.
 *
 * That build is a static export (`STATIC_EXPORT=1`), so a course, resource,
 * lecturer, channel, path, lesson or certificate created after the last build
 * (via the Telegram bot or the admin console) has no pre-built HTML file.
 * Instead of a dead 404, this page detects a detail URL, verifies the row exists
 * on the API by rendering the real view, and shows that view's own not-found
 * state if the slug is genuinely dead — so new content goes live instantly with
 * zero redeploys.
 *
 * This is the fallback only for the exported build. The Vercel deployment is a
 * Next.js server, where every one of these routes renders on demand and never
 * reaches this page.
 */
type Hit =
  | { kind: "course"; slug: string }
  | { kind: "resource"; slug: string }
  | { kind: "lecturer"; slug: string }
  | { kind: "publisher"; slug: string }
  | { kind: "certificate"; slug: string }
  | { kind: "path"; slug: string }
  | { kind: "lesson"; slug: string; lessonId: string }
  | { kind: "profile"; slug: string };

/** First capture group is the slug. */
const ROUTES: [RegExp, Hit["kind"]][] = [
  [/^\/courses\/([^/]+)\/?$/, "course"],
  [/^\/resources\/([^/]+)\/?$/, "resource"],
  [/^\/lecturers\/([^/]+)\/?$/, "lecturer"],
  // The publishers route renders the same organization row as /organizations.
  [/^\/organizations\/([^/]+)\/?$/, "publisher"],
  [/^\/publishers\/([^/]+)\/?$/, "publisher"],
  // Certificates are issued after the build, so a shared serial is always a
  // fallback hit on the exported build.
  [/^\/certificates\/([^/]+)\/?$/, "certificate"],
  [/^\/paths\/([^/]+)\/?$/, "path"],
  // A reader profile is created after the build, so a shared /u/<handle> is
  // always a fallback hit on the exported build.
  [/^\/u\/([^/]+)\/?$/, "profile"],
  // A lesson belongs to a course; the first group is the course slug.
  [/^\/courses\/([^/]+)\/lessons\/([^/]+)\/?$/, "lesson"],
];

export default function NotFound() {
  const [hit, setHit] = useState<Hit | null | undefined>(undefined);

  useEffect(() => {
    const path = window.location.pathname;
    for (const [pattern, kind] of ROUTES) {
      const match = path.match(pattern);
      if (match) {
        if (kind === "lesson") {
          setHit({
            kind,
            slug: decodeURIComponent(match[1]),
            lessonId: decodeURIComponent(match[2]),
          });
        } else {
          setHit({ kind, slug: decodeURIComponent(match[1]) } as Hit);
        }
        return;
      }
    }
    setHit(null);
  }, []);

  if (hit === undefined) {
    return (
      <main className="page" role="status" aria-busy="true">
        <span className="sk-label">Checking that link…</span>
        <Sk className="sk-title" w={45} />
        <div className="sk-text">
          <Sk className="sk-line" />
          <Sk className="sk-line" w={60} />
        </div>
      </main>
    );
  }
  if (hit === null) {
    return (
      <main className="page">
        <div style={{ padding: "18vh 20px 12vh", textAlign: "center" }}>
          <div style={{ fontSize: 42, marginBottom: 10 }} aria-hidden>
            🧭
          </div>
          <p className="eyebrow">404</p>
          <h1 className="display" style={{ fontSize: "clamp(32px, 6vw, 48px)", margin: "8px 0 0" }}>
            This link went quiet.
          </h1>
          <p className="muted" style={{ margin: "10px auto 0", maxWidth: "46ch", lineHeight: 1.6 }}>
            The page may have moved, or the address may have a typo. The catalogue is still here.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", marginTop: 22 }}>
            <Link href="/browse" className="btn primary">
              Browse the catalogue
            </Link>
            <Link href="/search" className="btn ghost">
              Search instead
            </Link>
          </div>
        </div>
      </main>
    );
  }
  // Looks like a detail URL — render the real page, which fetches from the API
  // and shows its own not-found state if the slug is genuinely dead.
  switch (hit.kind) {
    case "course":
      return <CourseDetailView slug={hit.slug} />;
    case "resource":
      return <ResourceDetailView slug={hit.slug} />;
    case "lecturer":
      return <LecturerPage slug={hit.slug} />;
    case "publisher":
      return <PublisherPage slug={hit.slug} backHref="/organizations" />;
    case "certificate":
      return <CertificatePage serial={hit.slug} />;
    case "path":
      return <PathDetailPage id={hit.slug} />;
    case "lesson":
      return <LessonPage slug={hit.slug} lessonId={hit.lessonId} />;
    case "profile":
      return <ProfilePage slug={hit.slug} />;
  }
}
