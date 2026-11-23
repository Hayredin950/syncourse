"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { get } from "@/lib/api";
import { plural } from "@/lib/format";
import type { LecturerRow } from "@/lib/types";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { LecturerCard } from "@/components/EntityCard";
import { SkEntities } from "@/components/Skeleton";
import { LoadError } from "@/components/LoadError";
import { useUrlState } from "@/lib/useUrlState";

export default function LecturersPage() {
  const [lecturers, setLecturers] = useState<LecturerRow[]>([]);
  const [loading, setLoading] = useState(true);
  /* A dropped request used to render "No lecturers yet", which is a claim about
     the catalogue rather than about the connection. */
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useUrlState("q", "");
  const [sort, setSort] = useUrlState("sort", "name");

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    get<LecturerRow[]>("/lecturers")
      .then(setLecturers)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const next = needle
      ? lecturers.filter(
          (l) =>
            l.name.toLowerCase().includes(needle) ||
            (l.credentials ?? "").toLowerCase().includes(needle) ||
            (l.bio ?? "").toLowerCase().includes(needle),
        )
      : [...lecturers];
    if (sort === "courses") next.sort((a, b) => b.courseCount - a.courseCount);
    else if (sort === "a-z") next.sort((a, b) => b.name.localeCompare(a.name));
    else next.sort((a, b) => a.name.localeCompare(b.name));
    return next;
  }, [lecturers, query, sort]);

  return (
    <main className="page">
      <MobileHeader title="Lecturers" />
      <div style={{ marginBottom: 14 }}>
        <BackButton fallback="/" />
      </div>
      <span className="eyebrow">Instructors</span>
      <h1 className="display page-title">
        Lecturers
      </h1>
      <p className="muted mono" style={{ fontSize: 11, margin: 0 }}>
        {loading ? "…" : failed ? "—" : plural(lecturers.length, "instructor")}
      </p>

      {!loading && !failed && lecturers.length > 0 && (
        <div className="filters" style={{ marginTop: 16 }}>
          <input
            className="filter-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search lecturers"
            aria-label="Search lecturers"
          />
          <div className="pills" role="group" aria-label="Sort lecturers">
            {([
              ["name", "A–Z"],
              ["z-a", "Z–A"],
              ["courses", "Most courses"],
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

      <div style={{ marginTop: 24 }}>
        {loading ? (
          <SkEntities n={12} label="Loading lecturers" />
        ) : failed ? (
          <LoadError title="We couldn't load the lecturers" onRetry={load} />
        ) : lecturers.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">🧑‍🏫</div>
            <h3 style={{ margin: "0 0 6px" }}>No lecturers yet</h3>
            <p>Instructors appear here as soon as their first course is published.</p>
          </div>
        ) : shown.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">🔍</div>
            <h3 style={{ margin: "0 0 6px" }}>No lecturer matches that</h3>
            <button type="button" className="btn" onClick={() => setQuery("")}>Clear search</button>
          </div>
        ) : (
          <div className="grid">
            {shown.map((l) => (
              <LecturerCard key={l.id} lecturer={l} />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
