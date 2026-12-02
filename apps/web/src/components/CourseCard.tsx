"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bookmark, Check, Crown, Download, Eye, Star, Play } from "lucide-react";
import { NewRibbon } from "@/components/NewBadge";
import type { CourseSummary } from "@/lib/types";
import { compact, formatDuration } from "@/lib/format";
import { CoverImage } from "@/components/CoverImage";
import { CourseDownloadSheet } from "@/components/CourseDownloadSheet";
import { Toast } from "@/components/Toast";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/useToast";
import { post } from "@/lib/api";

export function hueFromString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}

/**
 * Course cover — the branded gradient and its glyph always render, and the real
 * image sits on top of them when one arrives.
 *
 * It used to be `thumbnailUrl ? <img> : <mark>`, which decided from whether a
 * URL exists rather than whether the picture loaded: a cover that was blocked,
 * slow or gone took the mark away with it and left a flat coloured box. That is
 * the state every card on the site fell into when Cloudinary could not be
 * reached. See `CoverImage` — it removes itself on failure, uncovering this.
 */
export function CoverArt({
  course,
  large = false,
  badges = true,
}: {
  course: CourseSummary;
  large?: boolean;
  badges?: boolean;
}) {
  const hue = hueFromString(course.slug || course.id);
  const icon =
    course.contentType === "mini-course" ? "⚡" : course.contentType === "cheat-sheet" ? "📄" : course.contentType === "roadmap" ? "🗺️" : "🎓";

  return (
    <div
      className={`cover ${large ? "cover-wide" : ""}`}
      style={
        {
          "--cover-a": `hsl(${hue} 42% 18%)`,
          "--cover-b": `hsl(${(hue + 55) % 360} 50% 9%)`,
        } as React.CSSProperties
      }
    >
      <span className="cover__ph" aria-hidden>
        {icon}
      </span>
      <CoverImage
        src={course.thumbnailUrl}
        transform={{ width: large ? 420 : 280, height: large ? 350 : 420 }}
        alt={course.title}
        className="absolute inset-0 h-full w-full object-cover"
        style={{ zIndex: 0 }}
      />
      {badges && (
        <>
          {/* Premium's amber corner ribbon. For the week after publishing the
              NEW ribbon takes the same corner — "fresh" outranks "locked". */}
          {course.isPremium && !course.isNew && (
            <div
              aria-label="Premium course"
              className="pointer-events-none absolute left-0 top-0 z-[10] h-24 w-24 overflow-hidden"
            >
              <div className="absolute -left-12 top-5 w-40 -rotate-45 border-y border-amber-300/60 bg-gradient-to-r from-amber-600 via-amber-500 to-yellow-500 py-1 text-center text-[10px] font-extrabold uppercase tracking-[0.14em] text-amber-950 shadow-[0_2px_10px_rgba(0,0,0,.35)]">
                <Crown size={10} className="mr-1 inline-block align-[-1px]" aria-hidden />
                Premium
              </div>
            </div>
          )}
          {/* Deliberately loud: a small corner pill got missed. The ribbon is
              inlined via `NewRibbon` because the shared CSS is immutable-cached. */}
          {course.isNew && <NewRibbon />}
          {/* The real head start this drop still has. The date is in the title
              so the badge says something checkable, not just "early access". */}
          {course.earlyAccessUntil && (
            <div
              aria-label={`Premium members first until ${new Date(course.earlyAccessUntil).toLocaleDateString()}`}
              title={`Premium members first until ${new Date(course.earlyAccessUntil).toLocaleDateString()}`}
              style={{
                position: "absolute",
                right: 8,
                bottom: 8,
                zIndex: 11,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                padding: "4px 8px",
                borderRadius: 999,
                background: "rgba(14,13,11,.86)",
                border: "1px solid rgba(243,143,39,.55)",
                color: "#F39027",
                fontFamily: "var(--app-font-mono, monospace)",
                fontSize: 9.5,
                fontWeight: 800,
                letterSpacing: ".06em",
                textTransform: "uppercase",
                backdropFilter: "blur(6px)",
              }}
            >
              <Crown size={9} aria-hidden /> Members first
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function CourseCard({
  course,
  rank,
  fill,
  wide,
}: {
  course: CourseSummary;
  rank?: number;
  fill?: boolean;
  wide?: boolean;
}) {
  const router = useRouter();
  const { token, user } = useAuth();
  // Start from what the API already knows. The old `useState(false)` made the
  // first click on an already-saved course perform an unsave while the icon
  // still said "save".
  const [saved, setSaved] = useState(Boolean(course.saved));
  /* Trailers are opt-in. A card that starts moving on its own is hostile, so
     the setting gates it and hover is the trigger; touch devices never see it. */
  const [hovering, setHovering] = useState(false);
  const [previewBroken, setPreviewBroken] = useState(false);
  const trailerOn =
    !!user?.settings?.previewAutoplay && !!course.previewVideoUrl && !previewBroken;
  const [saving, setSaving] = useState(false);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const { toast, setToast } = useToast();
  useEffect(() => {
    setSaved(Boolean(course.saved));
  }, [course.saved]);

  // Only the facts this course actually has. Level is always known; a runtime
  // usually is not, and printing the separator anyway left every card reading
  // "All Levels · —". Joined here rather than emitted as sibling spans so there
  // is no separator without something on both sides of it.
  const facts = [
    // "All Levels" is the default and says nothing; printing it on every card
    // turned the grid into a wall of the same two words.
    course.level === "All Levels" ? null : course.level,
    formatDuration(course.durationMin),
  ].filter(Boolean);

  const toggleSave = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${course.slug}`));
      return;
    }
    if (saving) return;
    // Optimistic flip, rolled back with a real message if the request fails.
    const prior = saved;
    setSaved(!prior);
    setSaving(true);
    try {
      const result = await post<{ saved?: boolean }>(`/courses/${course.slug}/save`);
      if (typeof result?.saved === "boolean") setSaved(result.saved);
    } catch (err) {
      setSaved(prior);
      setToast(err instanceof Error ? err.message : "Could not update your library");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Link
      href={`/courses/${course.slug}`}
      className={`course-card ${fill ? "course-card-fill" : ""}`}
      data-testid={`card-course-${course.slug}`}
      onMouseEnter={() => trailerOn && setHovering(true)}
      onMouseLeave={() => setHovering(false)}
      onFocus={() => trailerOn && setHovering(true)}
      onBlur={() => setHovering(false)}
    >
      <div className="cover-wrap" style={{ position: "relative" }}>
        <CoverArt course={course} large={wide} />
        {trailerOn && hovering && (
          <video
            className="pointer-events-none absolute inset-0 z-[1] h-full w-full object-cover"
            src={course.previewVideoUrl ?? undefined}
            muted
            autoPlay
            loop
            playsInline
            preload="metadata"
            aria-hidden
            onError={() => {
              setPreviewBroken(true);
              setHovering(false);
            }}
          />
        )}
        {/* The reel mark and the New pill both want the top-left corner. The
            badge wins for its week; the mark returns afterwards. */}
        {!course.isPremium && !course.isNew && (
          <span className="poster-mark" aria-hidden>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="12" cy="12" r="9" />
              <circle cx="13.5" cy="13.5" r="3.2" />
            </svg>
          </span>
        )}
        {rank !== undefined && (
          <span
            className="cover-badge rank"
            style={{
              position: "absolute",
              left: 8,
              ...(course.isPremium ? { top: "auto", bottom: 8 } : { top: 6 }),
              zIndex: 2,
            }}
          >
            {rank}
          </span>
        )}
        {/* hover quick actions — desktop only */}
        <div className="quick-actions">
          <button
            onClick={toggleSave}
            title={saved ? "Remove from your library" : "Save for later"}
            className="quick-action"
            aria-label="Save"
          >
            {saved ? <Check size={15} /> : <Bookmark size={15} />}
          </button>
          <button
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              router.push(`/courses/${course.slug}`);
            }}
            title="Preview"
            className="quick-action"
            aria-label="Preview"
          >
            <Eye size={15} />
          </button>
          <button
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDownloadOpen(true);
            }}
            title="Download materials"
            className="quick-action"
            aria-label="Download"
          >
            <Download size={15} />
          </button>
        </div>
      </div>
      <div className="card-title">{course.title}</div>
      <div className="card-meta">
        {/* An unrated course scored 0.0 out of five, which is worse than saying
            nothing: it reads as a verdict rather than as a course nobody has
            reviewed yet. */}
        {course.ratingCount > 0 && course.ratingAvg > 0 && (
          <span className="rating">
            <Star size={12} fill="currentColor" /> {course.ratingAvg.toFixed(1)}
          </span>
        )}
        {facts.length > 0 && <span>{facts.join(" · ")}</span>}
      </div>
    </Link>
    {downloadOpen && (
      <CourseDownloadSheet
        slug={course.slug}
        title={course.title}
        onClose={() => setDownloadOpen(false)}
      />
    )}
    <Toast message={toast} />
    </>
  );
}

export function CourseRow({
  course,
  onOpen,
}: {
  course: CourseSummary;
  /** Fired when the row is followed — used by search to learn from choices. */
  onOpen?: () => void;
}) {
  // A row that reads "0 downloads" is telling the reader nothing, and the
  // separator must not survive when the fact after it is gone.
  const facts = [
    course.downloadCount > 0 ? `${compact(course.downloadCount)} downloads` : null,
    formatDuration(course.durationMin),
  ].filter(Boolean);
  return (
    <Link
      href={`/courses/${course.slug}`}
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-lg p-2 transition-colors hover:bg-surface-hover"
    >
      <div className="h-[72px] w-[48px] shrink-0 overflow-hidden rounded-md" style={{ position: "relative" }}>
        <CoverArt course={course} badges={false} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-1 text-sm font-medium text-text">{course.title}</div>
        <div className="line-clamp-1 text-xs text-muted">{course.description}</div>
        <div className="mt-1 flex items-center gap-1.5 text-[11px]">
          {course.ratingCount > 0 && course.ratingAvg > 0 && (
            <>
              <Star size={11} fill="currentColor" className="rating" />
              <span className="rating">{course.ratingAvg.toFixed(1)}</span>
              {facts.length > 0 && <span className="text-dim">·</span>}
            </>
          )}
          {facts.length > 0 && <span>{facts.join(" · ")}</span>}
        </div>
      </div>
      <Play size={14} className="text-dim" />
    </Link>
  );
}
