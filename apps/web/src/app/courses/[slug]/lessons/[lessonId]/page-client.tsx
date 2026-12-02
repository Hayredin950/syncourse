"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/lib/useToast";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { get, post } from "@/lib/api";
import type { LessonDetail } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { openAssistant } from "@/lib/assistantDock";
import { SkRows } from "@/components/Skeleton";
import { MobileHeader } from "@/components/Nav";
import { formatSec, mediaTitle } from "@/lib/format";
import { Toast } from "@/components/Toast";

// Static export: real lesson URLs are served at runtime via the SPA fallback (_redirects).
export async function generateStaticParams() {
  return [{ slug: "course", lessonId: "lesson" }];
}

export default function LessonPage({
  slug: slugProp,
  lessonId: lessonIdProp,
}: { slug?: string; lessonId?: string } = {}) {
  const params = useParams<{ slug: string; lessonId: string }>();
  const slug = slugProp ?? params.slug;
  const lessonId = lessonIdProp ?? params.lessonId;
  const router = useRouter();
  const { token, user } = useAuth();
  const autoplayNext = user?.settings?.autoplayNext ?? false;

  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  /** Separate from `!lesson`: a failed fetch left the skeleton running forever. */
  const [gone, setGone] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [tab, setTab] = useState<"watch" | "notes">("watch");
  const { toast, setToast } = useToast();
  const [videoError, setVideoError] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  /** Lesson completion is free; the certificate later is the Premium part. */
  const [progress, setProgress] = useState<{
    total: number;
    completed: number;
    pct: number;
    lessons: { id: string; completed: boolean }[];
  } | null>(null);
  const [marking, setMarking] = useState(false);

  useEffect(() => {
    get<LessonDetail>(`/lessons/${lessonId}`)
      .then(setLesson)
      .catch(() => setGone(true));
    get<typeof progress>(`/courses/${slug}/progress`)
      .then(setProgress)
      .catch(() => undefined);
  }, [lessonId, slug]);

  const loadVideo = async () => {
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}/lessons/${lessonId}`));
      return;
    }
    try {
      const r = await get<{ url: string }>(`/lessons/${lessonId}/video-url`);
      setVideoUrl(r.url);
      setVideoError(false);
    } catch (e: any) {
      setVideoError(true);
      setToast(e.message || "Sign in to watch this lesson");
    }
  };

  const recordDownload = async (quality: string) => {
    if (!token) return;
    try {
      await post(`/lessons/${lessonId}/download`, { quality });
    } catch {
      /* non-fatal */
    }
  };

  /**
   * "Fast download" used to call `recordDownload` and nothing else: it counted a
   * download that never happened and the page said nothing back. These variant
   * rows carry no URL — they are metadata about files that live on Telegram — so
   * the only honest action is the one the bot performs. `/download-to-telegram`
   * records the event itself, and hands back a bot deep link when the account
   * has never opened the chat.
   */
  const sendToTelegram = async (label: string) => {
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}/lessons/${lessonId}`));
      return;
    }
    setSending(label);
    try {
      const r = await post<{ sent: boolean; message: string; botUrl?: string }>(
        `/lessons/${lessonId}/download-to-telegram`,
        {},
      );
      setToast(r.message);
      if (r.botUrl) window.open(r.botUrl, "_blank", "noopener");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not reach Telegram — try again");
    } finally {
      setSending(null);
    }
  };

  const downloadFile = async (attachmentId: string, fileName: string) => {
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}/lessons/${lessonId}`));
      return;
    }
    try {
      const r = await get<{ url: string; fileName: string }>(`/lessons/${lessonId}/file-url?attachmentId=${attachmentId}`);
      const a = document.createElement("a");
      a.href = r.url;
      // `a.download` keeps the real name — the file on disk should be what the
      // server called it. The toast is for a person, so it gets the readable one.
      a.download = r.fileName || fileName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setToast(`Downloading ${mediaTitle({ fileName: r.fileName || fileName }, "file")}…`);
      void recordDownload(r.fileName || fileName);
    } catch (e: any) {
      setToast(e.message || "Download failed — sign in and try again");
    }
  };

  /**
   * Copies the lesson's own URL. It used to be labelled "IDM / 1DM", which
   * promised a direct file link — there isn't one, the files are on Telegram —
   * and it failed silently wherever `navigator.clipboard` is absent.
   */
  const copyLink = async () => {
    const url = `${window.location.origin}/courses/${slug}/lessons/${lessonId}`;
    try {
      await navigator.clipboard.writeText(url);
      setToast("Lesson link copied");
    } catch {
      setToast("Couldn't copy — the address bar has the link");
    }
  };

  const toggleComplete = async () => {
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}/lessons/${lessonId}`));
      return;
    }
    const done = progress?.lessons.find((l) => l.id === lessonId)?.completed ?? false;
    setMarking(true);
    try {
      const r = await post<{
        total: number;
        completed: number;
        pct: number;
        lessons: { id: string; completed: boolean }[];
      }>(`/lessons/${lessonId}/progress`, { completed: !done });
      setProgress(r);
      setToast(done ? "Marked as not complete" : "Lesson complete — nice work");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not save your progress");
    } finally {
      setMarking(false);
    }
  };

  /* N / P move through the course without reaching for the mouse. The check on
     the event target keeps the shortcut out of the notes and the assistant box. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "n" && lesson?.nextLesson) {
        router.push(`/courses/${slug}/lessons/${lesson.nextLesson.id}`);
      } else if (event.key === "p" && lesson?.previousLesson) {
        router.push(`/courses/${slug}/lessons/${lesson.previousLesson.id}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lesson, router, slug]);

  if (gone) {
    return (
      <main className="page" style={{ maxWidth: 860 }}>
        <MobileHeader title="Lesson" />
        <div className="empty-state" style={{ marginTop: 30 }}>
          <div className="empty-icon">🔍</div>
          <span className="eyebrow">Lesson unavailable</span>
          <h1 className="display" style={{ fontSize: 22, margin: "6px 0 4px" }}>
            This lesson isn&apos;t here
          </h1>
          <p>It may have been moved or unpublished. The course itself is still available.</p>
          <Link href={`/courses/${slug}`} className="btn primary" style={{ display: "inline-block", marginTop: 14 }}>
            Back to the course
          </Link>
        </div>
      </main>
    );
  }

  if (!lesson) {
    return (
      <main className="page" style={{ maxWidth: 860 }}>
        <MobileHeader title="Lesson" />
        <SkRows n={5} label="Loading the lesson" />
      </main>
    );
  }

  const done = progress?.lessons.find((l) => l.id === lessonId)?.completed ?? false;

  return (
    <main className="page" style={{ maxWidth: 860 }}>
      {/* No `overflow: hidden` on this wrapper: `overflow` makes the panel itself
          the scroll container the sticky header below resolves against, and the
          panel never scrolls — so the header stayed put and slid away with the
          page. Nothing needs clipping either; every child sits inside `p-4`. */}
      <div className="dark-panel" style={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}>
      {/* `--sticky-top` is the site's one "clears the topbar" number; the 74px
          here was a fourth guess at it. */}
      <div className="sticky top-[var(--sticky-top)] z-10 rounded-t-[inherit] border-b border-border bg-[#141310]/95 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-2 text-xs">
          <Link href={`/courses/${slug}`} className="font-medium text-accent">
            ← {lesson.course.title}
          </Link>
        </div>
        <div className="mt-0.5 line-clamp-1 text-sm font-semibold text-text">
          {lesson.sectionTitle ? `${lesson.sectionTitle} — ` : ""}
          {lesson.title}
        </div>
        <div className="mt-0.5 text-[11px] text-dim">
          {formatSec(lesson.durationSec)} · {lesson.isPreview ? "Preview" : "Full lesson"}
        </div>
      </div>

      <div className="flex border-b border-border">
        {(["watch", "notes"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            aria-pressed={tab === t}
            className={`min-h-[44px] flex-1 text-sm font-medium ${tab === t ? "border-b-2 border-accent text-text" : "text-dim"}`}
          >
            {t === "watch" ? "Watch" : `Notes (${lesson.notes.length})`}
          </button>
        ))}
      </div>

      {tab === "watch" ? (
        <div className="p-4">
          {videoUrl ? (
            <video
              controls
              autoPlay
              className="w-full rounded-lg bg-black"
              src={videoUrl}
              onError={() => setVideoError(true)}
              onEnded={() => {
                // Watching a lesson to the end is completion; don't make the
                // reader press a second button for the thing they just did.
                if (!done) void toggleComplete();
                if (autoplayNext && lesson.nextLesson) {
                  router.push(`/courses/${slug}/lessons/${lesson.nextLesson.id}`);
                }
              }}
            />
          ) : (
            <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-lg border border-border bg-surface p-6 text-center">
              {videoError ? (
                <>
                  <div className="text-2xl">🔒</div>
                  <div className="text-sm font-medium text-text">This lesson is locked</div>
                  <div className="text-xs text-muted">Unlock this course with a pass or a one-time purchase to watch it.</div>
                </>
              ) : (
                <>
                  <div className="text-2xl">▶</div>
                  <div className="text-sm text-muted">Tap play to watch this lesson</div>
                </>
              )}
              {/* Was one button labelled "Go to course" that called `loadVideo`
                  again, with a second "Go to course →" link under it saying the
                  same thing. Locked gets the link; unlocked gets the retry. */}
              {videoError ? (
                <Link
                  href={`/courses/${slug}`}
                  className="rounded-full bg-accent px-5 py-2 text-sm font-bold text-black hover:bg-accent-hover"
                >
                  Go to course
                </Link>
              ) : (
                <button
                  onClick={loadVideo}
                  className="min-h-[40px] rounded-full bg-accent px-5 py-2 text-sm font-bold text-black hover:bg-accent-hover"
                >
                  Play lesson
                </button>
              )}
            </div>
          )}

          {/* Course-order navigation. It also makes the autoplay setting
              visible: if it is on, the next lesson says so before it starts. */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-surface px-3 py-2.5 text-xs">
            {lesson.previousLesson ? (
              <Link href={`/courses/${slug}/lessons/${lesson.previousLesson.id}`} className="font-semibold text-accent">
                ← Previous
              </Link>
            ) : (
              <span className="text-dim">Start of course</span>
            )}
            <span className="min-w-0 flex-1 text-dim">
              {lesson.nextLesson ? (
                <>
                  Up next <span className="font-medium text-text">{lesson.nextLesson.title}</span>
                  {autoplayNext && <span className="ml-1 text-accent">· autoplays</span>}
                </>
              ) : (
                "Last lesson in this course"
              )}
            </span>
            {lesson.nextLesson && (
              <Link href={`/courses/${slug}/lessons/${lesson.nextLesson.id}`} className="font-semibold text-accent">
                Next →
              </Link>
            )}
            <span className="w-full text-[10px] text-dim">
              Keyboard: <kbd>N</kbd> next · <kbd>P</kbd> previous
            </span>
          </div>

          {/* Progress + the lesson-level AI shortcut. Both free: the paywall is
              the certificate, not the tracking. */}
          <div className="mt-4 rounded-lg border border-border bg-surface p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-text">
                  {done ? "Completed" : "Mark this lesson complete"}
                </div>
                <div className="text-[11px] text-dim">
                  {progress
                    ? `${progress.completed} of ${progress.total} lessons · ${progress.pct}%`
                    : "Sign in to keep your place across devices"}
                </div>
              </div>
              <button
                onClick={toggleComplete}
                disabled={marking}
                className={`min-h-[40px] shrink-0 rounded-full px-4 py-1.5 text-xs font-bold ${
                  done
                    ? "border border-accent text-accent"
                    : "bg-accent text-black hover:bg-accent-hover"
                }`}
              >
                {marking ? "Saving…" : done ? "✓ Complete" : "Mark complete"}
              </button>
            </div>
            {progress && progress.total > 0 && (
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-raised">
                <div className="h-full bg-accent" style={{ width: `${progress.pct}%` }} />
              </div>
            )}
            <button
              type="button"
              onClick={() =>
                openAssistant({
                  courseSlug: slug,
                  question: `Explain this lesson: ${lesson.title}`,
                })
              }
              className="mt-3 inline-block text-left text-xs font-semibold text-accent"
            >
              ✨ Explain this lesson with the study assistant →
            </button>
          </div>

          {/* lesson attachments — ZIPs, PDFs (the actual downloadable files) */}
          {lesson.attachments.length > 0 && (
            <div className="mt-4">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-dim">Download course files</div>
              <div className="space-y-2">
                {lesson.attachments.map((a) => (
                  <div key={a.id} className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3">
                    <span className="text-lg">📦</span>
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-1 text-sm font-medium text-text">{mediaTitle(a, "Course file")}</div>
                      <div className="text-[11px] text-dim">
                        {a.fileType} · {a.sizeMb > 0 ? `${a.sizeMb.toFixed(1)} MB` : "size unknown"}
                      </div>
                    </div>
                    <button
                      onClick={() => downloadFile(a.id, a.fileName)}
                      className="min-h-[40px] shrink-0 rounded-full bg-accent px-4 py-1.5 text-xs font-bold text-black hover:bg-accent-hover"
                    >
                      ⬇ Download
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* files / download variants */}
          {lesson.files.length > 0 && (
            <div className="mt-4">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-dim">Available downloads</div>
              <div className="space-y-2">
                {lesson.files.map((f) => (
                  <div key={f.id} className="rounded-lg border border-border bg-surface p-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-text">{f.label}</span>
                      {f.isBest && <span className="rounded bg-accent px-1 text-[9px] font-bold text-black">BEST</span>}
                      {f.hasSubtitles && <span className="rounded bg-surface-raised px-1 text-[9px] text-muted">SUB</span>}
                      {f.audio && <span className="rounded bg-surface-raised px-1 text-[9px] text-muted">{f.audio}</span>}
                      <span className="ml-auto text-[11px] text-dim">
                        {f.sizeMb.toFixed(1)} MB · {f.codec ?? f.format}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                      <button
                        onClick={() => sendToTelegram(f.label)}
                        disabled={sending !== null}
                        className="min-h-[36px] rounded-full bg-accent px-3 py-1 font-bold text-black disabled:opacity-60"
                      >
                        {sending === f.label ? "Sending…" : "⚡ Send to Telegram"}
                      </button>
                      <button
                        onClick={copyLink}
                        className="min-h-[36px] rounded-full border border-border px-3 py-1 text-muted hover:text-text"
                      >
                        Copy lesson link
                      </button>
                      {/* Built from the route params rather than `window.location`:
                          this component is prerendered for the static export, and
                          reading `window` during render is a build-time crash
                          waiting for the day the early return above changes. */}
                      <a
                        href={`https://t.me/share/url?url=${encodeURIComponent(
                          `${process.env.NEXT_PUBLIC_APP_URL ?? "https://syncourse.pages.dev"}/courses/${slug}/lessons/${lessonId}`,
                        )}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-h-[36px] items-center rounded-full border border-border px-3 py-1 text-muted hover:text-text"
                      >
                        Share on Telegram
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {lesson.notes.length === 0 &&
            (lesson.locked ? (
              <div className="rounded-lg border border-border bg-surface p-4 text-center">
                <div className="text-sm font-medium text-text">These notes are part of Premium</div>
                <div className="mt-1 text-xs text-muted">
                  The lesson outline is free; the notes and downloadable files need an active plan.
                </div>
                <Link
                  href="/premium"
                  className="mt-3 inline-flex rounded-full bg-accent px-4 py-2 text-xs font-bold text-black"
                >
                  Go Premium
                </Link>
              </div>
            ) : (
              <div className="text-center text-sm text-dim">No notes for this lesson yet.</div>
            ))}
          {lesson.notes.map((n) => (
            <div key={n.id} className="overflow-hidden rounded-lg border border-border bg-surface">
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <div className="text-sm font-semibold text-text">{n.title}</div>
                {n.isCheatsheet && (
                  <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[9px] font-bold text-accent">CHEAT-SHEET</span>
                )}
              </div>
              <div className="px-4 py-3">
                {/* `prose-sm prose-invert` are typography-plugin classes and this
                    app has no typography plugin, so they were doing nothing — and
                    Tailwind's preflight sets `list-style: none`, which is why the
                    bullets of every note were missing. The arbitrary variants
                    below are the styling; the `ul` rules are the fix. */}
                <div
                  className="max-w-none text-sm leading-relaxed text-muted [&_h3]:mt-3 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:text-text [&_li]:my-1 [&_p]:my-2 [&_strong]:text-text [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(n.richText) }}
                />
                {n.imageUrls.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {n.imageUrls.map((u, i) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={i} src={u} alt={`Note image ${i + 1}`} className="w-full rounded-md" loading="lazy" />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Toast message={toast} />
      </div>
    </main>
  );
}

/** Tiny markdown renderer for the seeded notes (headings, bold, lists). */
function renderMarkdown(md: string): string {
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = escape(md).split("\n");
  const out: string[] = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("### ")) {
      closeList();
      out.push(`<h3>${line.slice(4)}</h3>`);
    } else if (line.startsWith("## ")) {
      closeList();
      out.push(`<h3>${line.slice(3)}</h3>`);
    } else if (line.startsWith("- ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      const item = line.slice(2);
      const [term, ...rest] = item.split(":");
      const body = rest.join(":");
      out.push(
        `<li><strong>${term.trim()}</strong>${body ? `: ${body.trim()}` : ""}</li>`,
      );
    } else if (line === "") {
      closeList();
    } else {
      closeList();
      out.push(`<p>${line}</p>`);
    }
  }
  closeList();
  return out.join("");
}
