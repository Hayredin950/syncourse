"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronRight, Star } from "lucide-react";
import { get } from "@/lib/api";
import type { CourseSummary } from "@/lib/types";
import { CourseRow } from "@/components/CourseCard";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { SkHero } from "@/components/Skeleton";

interface PathDetail {
  id: string;
  title: string;
  description: string;
  coverUrl: string | null;
  courseCount: number;
  ratingAvg: number;
  totalVotes: number;
  courses: (CourseSummary & { totalLessons?: number; completedLessons?: number; pct?: number })[];
  progress: {
    totalLessons: number;
    completedLessons: number;
    pct: number;
    next: { courseSlug: string; courseTitle: string; lessonId: string; lessonTitle: string } | null;
  };
}

export default function PathDetailPage({ id: idProp }: { id?: string } = {}) {
  const params = useParams<{ id: string }>();
  const id = idProp ?? params.id;
  const [path, setPath] = useState<PathDetail | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!id) return;
    get<PathDetail>(`/learning-paths/${id}`)
      .then(setPath)
      .catch(() => setError(true));
  }, [id]);

  if (error) {
    return (
      <main className="page">
        <MobileHeader title="Learning path" />
        <BackButton fallback="/paths" />
        <div className="dark-panel dark-panel--pad-xl" style={{ textAlign: "center" }}>
          <h3>Learning path not found</h3>
          <p className="muted">It may have been removed.</p>
          <Link href="/paths" className="btn">All learning paths</Link>
        </div>
      </main>
    );
  }

  if (!path) {
    return (
      <main className="page">
        <MobileHeader title="Learning path" />
        <BackButton fallback="/paths" />
        <SkHero label="Loading the learning path" />
      </main>
    );
  }

  return (
    <main className="page">
      <MobileHeader title="Learning path" />
      <BackButton fallback="/paths" />

      {/* Franchise-style hero */}
      <div
        className="hero"
        style={{
          minHeight: 260,
          background: path.coverUrl
            ? `linear-gradient(180deg, rgba(14,13,11,.35), rgba(14,13,11,.94)), url(${path.coverUrl}) center/cover`
            : "linear-gradient(135deg, hsl(196 40% 24%), #12100e 70%)",
        }}
      >
        <div className="hero-content">
          <span className="eyebrow">Learning path · {path.courseCount} courses</span>
          <h1 className="display page-title">{path.title}</h1>
          {path.description && <p>{path.description}</p>}
          <div className="detail-meta">
            {path.totalVotes > 0 && (
              <>
                <span><Star size={13} fill="currentColor" className="rating" /> {path.ratingAvg.toFixed(1)} avg</span>
                <span>{path.totalVotes.toLocaleString()} votes</span>
              </>
            )}
            <span>{path.courseCount} courses</span>
          </div>
        </div>
      </div>

      {/* Course list — franchise-style numbered entries */}
      <section className="rail">
        <div className="section-head">
          <h2>Courses in this path</h2>
          {path.progress && path.progress.totalLessons > 0 && (
            <span className="muted mono" style={{ fontSize: 10 }}>
              {path.progress.completedLessons}/{path.progress.totalLessons} lessons
            </span>
          )}
        </div>

        {path.progress && path.progress.totalLessons > 0 && (
          <div className="dark-panel dark-panel--pad" style={{ marginBottom: 14 }}>
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-raised">
              <div className="h-full bg-accent" style={{ width: `${path.progress.pct}%` }} />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="muted" style={{ fontSize: 12 }}>{path.progress.pct}% of this path complete</span>
              {path.progress.next ? (
                <Link
                  href={`/courses/${path.progress.next.courseSlug}/lessons/${path.progress.next.lessonId}`}
                  className="btn primary"
                  style={{ fontSize: 12 }}
                >
                  {path.progress.completedLessons > 0 ? "Continue path" : "Start this path"} ·{" "}
                  {path.progress.next.lessonTitle} <ChevronRight size={13} style={{ display: "inline", verticalAlign: "middle" }} />
                </Link>
              ) : (
                <span className="rating" style={{ fontSize: 12, fontWeight: 700 }}>Path complete</span>
              )}
            </div>
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {path.courses.map((c, i) => (
            <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span
                style={{
                  minWidth: 28,
                  textAlign: "center",
                  fontSize: 13,
                  fontWeight: 700,
                  color: "hsl(var(--primary))",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {i + 1}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <CourseRow course={c} />
              </div>
              <Link
                href={`/courses/${c.slug}`}
                aria-label={`Open ${c.title}`}
                className="icon-btn"
                style={{ flexShrink: 0 }}
              >
                <ChevronRight size={16} />
              </Link>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
