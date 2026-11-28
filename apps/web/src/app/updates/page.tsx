"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { get } from "@/lib/api";
import { Markdown } from "@/components/Markdown";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import type { ReleaseNote } from "@/lib/types";

interface Feed {
  latest: { id: string; version: string; title: string; publishedAt: string } | null;
  updates: ReleaseNote[];
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * "What's new" — every shipped change, newest first.
 *
 * Release notes are written in the admin console, so this page needs no deploy
 * to stay current. It is public on purpose: a reader deciding whether to trust
 * a small product should be able to see that it is still being worked on.
 */
export default function UpdatesPage() {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    get<Feed>("/updates")
      .then(setFeed)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load updates"));
  }, []);

  return (
    <main className="page" style={{ maxWidth: 820 }}>
      <MobileHeader title="What's new" />
      <BackButton fallback="/" />
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 6 }}>
        <Sparkles size={20} className="rating" />
        <h1 style={{ margin: 0 }}>What&apos;s new</h1>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Product changes, fixes and improvements — written by the team, newest first.
      </p>

      {error && <p className="muted">{error}</p>}
      {!feed && !error && <p className="muted">Loading…</p>}
      {feed && feed.updates.length === 0 && (
        <div className="dark-panel dark-panel--pad" style={{ marginTop: 20 }}>
          <p className="muted" style={{ margin: 0 }}>
            No release notes yet. The first one will appear here.
          </p>
        </div>
      )}

      <div style={{ display: "grid", gap: 16, marginTop: 20 }}>
        {feed?.updates.map((note) => (
          <article key={note.id} className="dark-panel dark-panel--pad">
            <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
              <span className="badge">v{note.version}</span>
              <h2 style={{ margin: 0, fontSize: 17 }}>{note.title}</h2>
              <span className="muted" style={{ fontSize: 11.5, marginLeft: "auto" }}>
                {day(note.publishedAt)}
              </span>
            </div>
            <div style={{ marginTop: 10 }}>
              <Markdown text={note.body} />
            </div>
          </article>
        ))}
      </div>
    </main>
  );
}
