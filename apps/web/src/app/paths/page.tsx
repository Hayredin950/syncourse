"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { get } from "@/lib/api";
import { plural } from "@/lib/format";
import type { LearningPathRow } from "@/lib/types";
import { CoverImage } from "@/components/CoverImage";
import { MobileHeader } from "@/components/Nav";
import { SkCards } from "@/components/Skeleton";
import { LoadError } from "@/components/LoadError";
import { useUrlState } from "@/lib/useUrlState";
import BackButton from "@/components/BackButton";

export default function PathsPage() {
  const [paths, setPaths] = useState<LearningPathRow[]>([]);
  const [loading, setLoading] = useState(true);
  /* A failed request used to land on the empty state below, which says the first
     paths "are on the way" — reassuring, and wrong. */
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useUrlState("q", "");
  const [sort, setSort] = useUrlState("sort", "title");

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    get<LearningPathRow[]>("/learning-paths")
      .then(setPaths)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const next = needle
      ? paths.filter(
          (p) =>
            p.title.toLowerCase().includes(needle) ||
            (p.description ?? "").toLowerCase().includes(needle),
        )
      : [...paths];
    if (sort === "courses") next.sort((a, b) => b.courseCount - a.courseCount);
    else if (sort === "rating") next.sort((a, b) => b.ratingAvg - a.ratingAvg);
    else next.sort((a, b) => a.title.localeCompare(b.title));
    return next;
  }, [paths, query, sort]);

  return (
    <main className="page">
      <MobileHeader title="Learning paths" />
      <BackButton fallback="/" />
      <span className="eyebrow">Learning paths</span>
      <h1 className="display page-head__title">
        Featured learning paths
      </h1>
      <p className="muted mono" style={{ fontSize: 11, margin: 0 }}>
        {loading ? "…" : failed ? "—" : plural(paths.length, "path")}
      </p>

      {!loading && !failed && paths.length > 0 && (
        <div className="filters" style={{ marginTop: 16 }}>
          <input
            className="filter-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search learning paths"
            aria-label="Search learning paths"
          />
          <div className="pills" role="group" aria-label="Sort learning paths">
            {([
              ["title", "A–Z"],
              ["courses", "Most courses"],
              ["rating", "Top rated"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                className={`badge ${sort === value ? "primary" : ""}`}
                onClick={() => setSort(value)}
                aria-pressed={sort === value}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div style={{ marginTop: 24 }}>
          <SkCards n={3} grid="path-grid" label="Loading learning paths" />
        </div>
      ) : failed ? (
        <div style={{ marginTop: 24 }}>
          <LoadError title="We couldn't load the learning paths" onRetry={load} />
        </div>
      ) : paths.length === 0 ? (
        <div className="empty-state" style={{ marginTop: 24 }}>
          <div className="empty-icon">🗺️</div>
          <h3 style={{ margin: "0 0 6px" }}>No learning paths yet</h3>
          <p>A path stitches several courses into one order worth following. The first ones are on the way.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state" style={{ marginTop: 24 }}>
          <div className="empty-icon">🔍</div>
          <h3 style={{ margin: "0 0 6px" }}>No path matches that</h3>
          <button type="button" className="btn" onClick={() => setQuery("")}>Clear search</button>
        </div>
      ) : (
        <div className="path-grid" style={{ marginTop: 24 }}>
          {shown.map((p) => (
            <Link key={p.id} href={`/paths/${p.id}`} className="dark-panel path-card">
              <span className="eyebrow">Learning path</span>
              <h3 style={{ margin: "14px 0 8px", fontSize: 17 }}>{p.title}</h3>
              {p.description && <p className="muted" style={{ margin: 0, fontSize: 11 }}>{p.description}</p>}
              {p.courses.length > 0 && (
                <div className="path-card__strip">
                  {p.courses.slice(0, 4).map((c) => (
                    <div key={c.id} className="cover" style={{ aspectRatio: "0.8", borderRadius: "var(--r-xs)", margin: 0 }}>
                      {/* Glyph behind the poster, not instead of it — see CoverImage. */}
                      <span className="cover__ph" style={{ fontSize: 16 }} aria-hidden>🎓</span>
                      <CoverImage src={c.thumbnailUrl} transform={{ width: 200, height: 250 }} alt={c.title} />
                    </div>
                  ))}
                </div>
              )}
              <p className="muted" style={{ margin: "12px 0 0", fontSize: 11 }}>
                {p.courseCount} courses
                {p.totalVotes > 0 && ` · ★ ${p.ratingAvg.toFixed(1)} avg · ${p.totalVotes.toLocaleString()} votes`}
              </p>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
