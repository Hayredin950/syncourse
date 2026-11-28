"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Search, Sparkles } from "lucide-react";
import { get } from "@/lib/api";
import type { CourseSummary } from "@/lib/types";
import { CourseCard } from "@/components/CourseCard";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { Menu } from "@/components/Menu";
import { SkCard } from "@/components/Skeleton";
import { useAuth } from "@/lib/auth";

interface ForYou {
  source: "personalised" | "popular" | string;
  courses: CourseSummary[];
}

/**
 * The full "For you" shelf.
 *
 * The home rail shows a slice; this page is where a reader can see the whole
 * set without a carousel. The ranking is the same explainable profile the
 * course pages use — categories, tags, lecturers and level, nudged by what the
 * reader saved, downloaded, liked, rated and clicked. No embeddings, no model
 * call, so it costs nothing to render and nothing to explain.
 */
export default function ForYouPage() {
  const { user, loading } = useAuth();
  const [data, setData] = useState<ForYou | null>(null);
  const [error, setError] = useState(false);
  const [q, setQ] = useState("");
  const [level, setLevel] = useState("all");
  const [sort, setSort] = useState("match");

  useEffect(() => {
    if (loading) return;
    if (!user) {
      setData(null);
      return;
    }
    get<ForYou>("/recommendations/for-you?limit=24")
      .then(setData)
      .catch(() => setError(true));
  }, [user, loading]);

  const courses = data?.courses ?? [];
  const levels = useMemo(
    () => Array.from(new Set(courses.map((c) => c.level).filter(Boolean))),
    [courses],
  );
  /* The API already ordered by relevance. Filtering and re-sorting happen here
     because the whole shelf is in memory — a round trip per keystroke would
     only add latency. */
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const next = courses.filter((c) => {
      if (level !== "all" && c.level !== level) return false;
      if (!needle) return true;
      return (
        c.title.toLowerCase().includes(needle) ||
        (c.description ?? "").toLowerCase().includes(needle) ||
        c.categoryNames.some((n) => n.toLowerCase().includes(needle))
      );
    });
    if (sort === "rating") return [...next].sort((a, b) => b.ratingAvg - a.ratingAvg);
    if (sort === "newest") return [...next].sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || ""));
    if (sort === "downloads") return [...next].sort((a, b) => b.downloadCount - a.downloadCount);
    if (sort === "a-z") return [...next].sort((a, b) => a.title.localeCompare(b.title));
    return next;
  }, [courses, q, level, sort]);

  return (
    <main className="page">
      <MobileHeader title="For you" />
      <BackButton fallback="/" />
      <div className="page-head">
        <div className="page-head__main">
          <span className="eyebrow">
            <Sparkles size={12} style={{ display: "inline", verticalAlign: "middle", marginRight: 5 }} />
            Picked for you
          </span>
          <h1 className="display page-head__title">Your next course</h1>
          <p className="muted" style={{ margin: 0, maxWidth: "58ch" }}>
            {data?.source === "personalised"
              ? "Built from what you have saved, downloaded and rated — the topics and lecturers you keep coming back to."
              : "Popular right now. Save, download or rate a course and this shelf starts reading your taste."}
          </p>
        </div>
      </div>

      {loading || (user && !data && !error) ? (
        <div className="grid" aria-busy="true">
          {Array.from({ length: 8 }, (_, i) => (
            <SkCard key={i} />
          ))}
        </div>
      ) : !user ? (
        <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center", marginTop: 24 }}>
          <Sparkles size={28} className="rating" />
          <h2 style={{ margin: "12px 0 6px", fontSize: 20 }}>Sign in to get your shelf</h2>
          <p className="muted" style={{ maxWidth: "52ch", margin: "0 auto 18px" }}>
            Recommendations come from your own activity — the courses you save, download and rate. Until
            then this is just the popular list.
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
            <Link href="/auth?next=/recommendations" className="btn primary">
              Sign in
            </Link>
            <Link href="/browse" className="btn">
              Browse instead
            </Link>
          </div>
        </div>
      ) : error ? (
        <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center", marginTop: 24 }}>
          <h2 style={{ margin: "0 0 6px", fontSize: 20 }}>Could not load your shelf</h2>
          <p className="muted" style={{ margin: "0 0 16px" }}>
            The catalogue is still there — try again, or browse while it wakes up.
          </p>
          <Link href="/browse" className="btn">
            Browse the catalogue
          </Link>
        </div>
      ) : courses.length === 0 ? (
        <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center", marginTop: 24 }}>
          <h2 style={{ margin: "0 0 6px", fontSize: 20 }}>Nothing to recommend yet</h2>
          <p className="muted" style={{ margin: "0 0 16px" }}>
            Save or download a course and a shelf appears here on the next visit.
          </p>
          <Link href="/browse" className="btn primary">
            Find a first course
          </Link>
        </div>
      ) : (
        <>
          <div className="filters browse-toolbar" style={{ marginTop: 18 }}>
            <input
              className="filter-search"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search your shelf…"
              aria-label="Search recommendations"
            />
            <Menu
              value={level}
              onChange={setLevel}
              label="Filter by level"
              prefix="Level"
              options={[
                { value: "all", label: "All levels" },
                ...levels.map((l) => ({ value: l, label: l })),
              ]}
            />
            <Menu
              value={sort}
              onChange={setSort}
              label="Sort recommendations"
              prefix="Sort"
              options={[
                { value: "match", label: "Best match" },
                { value: "rating", label: "Top rated" },
                { value: "newest", label: "Newest" },
                { value: "downloads", label: "Most downloaded" },
                { value: "a-z", label: "A–Z" },
              ]}
            />
          </div>
          {shown.length === 0 ? (
            <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center", marginTop: 18 }}>
              <Search size={26} className="rating" />
              <h2 style={{ margin: "10px 0 6px", fontSize: 20 }}>Nothing matches those filters</h2>
              <p className="muted" style={{ margin: "0 0 16px" }}>Try a broader word or another level.</p>
              <button
                className="btn"
                onClick={() => {
                  setQ("");
                  setLevel("all");
                  setSort("match");
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="grid" style={{ marginTop: 22 }}>
              {shown.map((c) => (
                <CourseCard key={c.id} course={c} fill />
              ))}
            </div>
          )}
        </>
      )}
    </main>
  );
}
