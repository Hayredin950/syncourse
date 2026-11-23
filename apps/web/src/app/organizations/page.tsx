"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { get } from "@/lib/api";
import { plural } from "@/lib/format";
import type { OrganizationRow } from "@/lib/types";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { PublisherCard } from "@/components/EntityCard";
import { SkEntities } from "@/components/Skeleton";
import { LoadError } from "@/components/LoadError";
import { useUrlState } from "@/lib/useUrlState";

export default function OrganizationsPage() {
  const [orgs, setOrgs] = useState<OrganizationRow[]>([]);
  const [loading, setLoading] = useState(true);
  /* Without this a dropped request rendered "No channels yet", which reads as an
     empty catalogue rather than as a failure you can retry. */
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useUrlState("q", "");
  const [sort, setSort] = useUrlState("sort", "name");

  const load = useCallback(() => {
    setLoading(true);
    setFailed(false);
    get<OrganizationRow[]>("/organizations")
      .then(setOrgs)
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const next = needle
      ? orgs.filter(
          (o) =>
            o.name.toLowerCase().includes(needle) ||
            (o.description ?? "").toLowerCase().includes(needle),
        )
      : [...orgs];
    if (sort === "subscribers") next.sort((a, b) => b.subscribers - a.subscribers);
    else if (sort === "courses") next.sort((a, b) => b.courseCount - a.courseCount);
    else if (sort === "z-a") next.sort((a, b) => b.name.localeCompare(a.name));
    else next.sort((a, b) => a.name.localeCompare(b.name));
    return next;
  }, [orgs, query, sort]);

  return (
    <main className="page">
      <MobileHeader title="Channels & Schools" />
      <div style={{ marginBottom: 14 }}>
        <BackButton fallback="/" />
      </div>
      <span className="eyebrow">Publishers</span>
      <h1 className="display page-title">
        Channels &amp; Schools
      </h1>
      <p className="muted mono" style={{ fontSize: 11, margin: 0 }}>
        {loading ? "…" : failed ? "—" : plural(orgs.length, "publisher")}
      </p>

      {!loading && !failed && orgs.length > 0 && (
        <div className="filters" style={{ marginTop: 16 }}>
          <input
            className="filter-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search channels and schools"
            aria-label="Search publishers"
          />
          <div className="pills" role="group" aria-label="Sort publishers">
            {([
              ["name", "A–Z"],
              ["z-a", "Z–A"],
              ["courses", "Most courses"],
              ["subscribers", "Most subscribers"],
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
          <SkEntities n={12} label="Loading channels" />
        ) : failed ? (
          <LoadError title="We couldn't load the channels" onRetry={load} />
        ) : orgs.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">🏫</div>
            <h3 style={{ margin: "0 0 6px" }}>No channels yet</h3>
            <p>Channels and schools appear here once their courses go live.</p>
          </div>
        ) : shown.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">🔍</div>
            <h3 style={{ margin: "0 0 6px" }}>No channel matches that</h3>
            <button type="button" className="btn" onClick={() => setQuery("")}>Clear search</button>
          </div>
        ) : (
          <div className="grid">
            {shown.map((o) => (
              <PublisherCard key={o.id} org={o} />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
