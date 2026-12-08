"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/lib/useToast";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  Clock,
  Crown,
  Download,
  Heart,
  ListPlus,
  Lock,
  MessageCircle,
  Pencil,
  Play,
  Share2,
  Star,
  Trash2,
} from "lucide-react";
import { del, get, patch, post, apiUrl, ApiError } from "@/lib/api";
import type { CourseDetail, CourseSummary, ReviewRow, TelegramFile } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { openAssistant } from "@/lib/assistantDock";
import { rememberCourse } from "@/lib/recentCourses";
import { StarPicker } from "@/components/StarRating";
import StaffEditLink from "@/components/StaffEditLink";
import { formatDuration, formatSec, compact, formatDate, plural, isOpaqueFileName, mediaTitle } from "@/lib/format";
import { hueFromString, CourseCard } from "@/components/CourseCard";
import { CoverImage } from "@/components/CoverImage";
import { ArchivePreview } from "@/components/ArchivePreview";
import Modal from "@/components/Modal";
import { AddToListSheet } from "@/components/AddToListSheet";
import { NewTag } from "@/components/NewBadge";
import { MobileHeader } from "@/components/Nav";
import BackButton from "@/components/BackButton";
import { SkHero } from "@/components/Skeleton";
import { Toast } from "@/components/Toast";

const BOT_USERNAME = "syncourse_bot";

/**
 * Bot deep links.
 *
 * `dl_<slug>` opens the bot's own picker for the whole course — the long-standing
 * behaviour, kept for "Download all". `dlf_<linkId>` sends exactly one
 * attachment and `dlmod_<linkId>` sends the module that attachment belongs to;
 * both address a `TelegramCourseLink` by id because a `/start` payload is capped
 * at 64 characters and positional addressing breaks on re-import.
 */
const botLink = (payload: string) => `https://t.me/${BOT_USERNAME}?start=${payload}`;

/** Regroup the flat attachment list into the modules the bot delivers. */
function groupTelegramFiles(files: TelegramFile[]) {
  const groups: { key: string; title: string | null; files: TelegramFile[]; sizeMb: number }[] = [];
  const byKey = new Map<string, (typeof groups)[number]>();
  const sorted = [...files].sort(
    (a, b) => (a.moduleOrder ?? 0) - (b.moduleOrder ?? 0) || a.partIndex - b.partIndex,
  );
  for (const f of sorted) {
    const key = f.moduleTitle ?? "__ungrouped__";
    let g = byKey.get(key);
    if (!g) {
      g = { key, title: f.moduleTitle, files: [], sizeMb: 0 };
      byKey.set(key, g);
      groups.push(g);
    }
    g.files.push(f);
    g.sizeMb += f.fileSizeMb ?? 0;
  }
  return groups;
}

interface CourseProgress {
  unitType: "lesson" | "file" | "none";
  unitLabel: "lesson" | "module";
  total: number;
  completed: number;
  pct: number;
  premiumActive: boolean;
  downloaded: boolean;
  certificate: { serial: string; issuedAt: string; verifyUrl: string; pdfUrl: string } | null;
  units: {
    id: string;
    title: string;
    sectionTitle: string | null;
    sizeMb: number | null;
    completed: boolean;
  }[];
  lessons: { id: string; title: string; completed: boolean }[];
}

interface CourseAccessInfo {
  price: {
    tier: "small" | "normal" | "big";
    priceEtb: number;
    extraDownloadEtb: number;
    extraDownloadOffered: boolean;
    memberPrices: Record<string, number>;
    phase: string;
  };
  access: {
    canDownload: boolean;
    reason: "free" | "owned" | "subscription" | "legacy" | "locked" | "quota";
    owned: boolean;
    premiumActive: boolean;
    quota: { used: number; limit: number; remaining: number } | null;
    extraDownloadOffered: boolean;
    extraDownloadEtb: number;
    memberPriceEtb: number | null;
    memberDiscountPct: number;
    extraDownloads: { used: number; limit: number } | null;
    memberPurchases: { used: number; limit: number } | null;
  };
}

export default function CoursePage() {
  const { slug } = useParams<{ slug: string }>();
  return <CourseDetailView slug={slug ?? ""} />;
}

/**
 * Full course detail, driven by a slug prop so it can be rendered both by the
 * static route (via useParams) AND by the smart 404 fallback for courses that
 * were created after the last build (no redeploy needed).
 */
export function CourseDetailView({ slug }: { slug: string }) {
  const router = useRouter();
  const { user, token, isPremium } = useAuth();

  const [course, setCourse] = useState<CourseDetail | null>(null);
  const [similar, setSimilar] = useState<CourseSummary[]>([]);
  const [error, setError] = useState(false);
  /** A real 404 is different from a server that is waking. */
  const [notFound, setNotFound] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [liked, setLiked] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [myRating, setMyRating] = useState(0);
  const [reviewText, setReviewText] = useState("");
  const [containsSpoilers, setContainsSpoilers] = useState(false);
  // `course.reviews` is only the first page. These track the real thread length
  // and which page the expanded list has reached.
  const [reviewTotal, setReviewTotal] = useState(0);
  const [reviewPage, setReviewPage] = useState(1);
  const [reviewsExpanded, setReviewsExpanded] = useState(false);
  const [reviewsBusy, setReviewsBusy] = useState(false);
  const { toast, setToast } = useToast();
  const [coverBusy, setCoverBusy] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  /** Live per-course price and this reader's entitlement. */
  const [access, setAccess] = useState<CourseAccessInfo | null>(null);
  const [buying, setBuying] = useState<"course" | "extra_download" | null>(null);
  /** Real lesson completion; certificates come from the same endpoint. */
  const [progress, setProgress] = useState<CourseProgress | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [markingUnit, setMarkingUnit] = useState<string | null>(null);
  const [progressOpen, setProgressOpen] = useState(false);
  // The file list can run to dozens of modules; four is enough to show what
  // the pack contains without pushing reviews and the aside past a screenful.
  const [filesExpanded, setFilesExpanded] = useState(false);
  // Must be declared above every early return: a hook that only runs once the
  // course has loaded changes the hook count between renders.
  const fileModules = useMemo(() => groupTelegramFiles(course?.telegramFiles ?? []), [course]);
  // A Telegram import creates one lesson-less Section per detected module purely
  // so the course has *some* structure. Those rows said "0 lessons / — total"
  // and repeated the file list underneath, so only sections that really contain
  // lessons count as a curriculum.
  const curriculum = useMemo(
    () => (course?.sections ?? []).filter((s) => s.lessons.length > 0),
    [course],
  );

  useEffect(() => {
    let alive = true;
    const load = () => {
      get<CourseProgress>(`/courses/${slug}/progress`)
        .then((p) => {
          if (alive) setProgress(p);
        })
        .catch(() => undefined);
    };
    load();
    // The download happens in Telegram, in another tab. When the reader comes
    // back the bot has recorded the delivery, so the Mark buttons can unlock
    // without a full page reload.
    const onFocus = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [slug]);

  // The real price and this reader's access. Public, so a signed-out visitor
  // sees the price before being asked to sign in; signing in re-runs the same
  // request and only changes the access half, never the price.
  useEffect(() => {
    let alive = true;
    const load = () =>
      get<CourseAccessInfo>(`/payments/course/${encodeURIComponent(slug)}/access`)
        .then((r) => {
          if (alive) setAccess(r);
        })
        .catch(() => undefined);
    load();
    // Checkout opens in another tab; when the reader comes back the bank may
    // already have confirmed, so refresh the entitlement without a reload.
    const onFocus = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [slug, token]);

  const buyCourse = async (kind: "course" | "extra_download") => {
    if (!token) {
      router.push(`/auth?next=${encodeURIComponent(`/courses/${slug}`)}`);
      return;
    }
    // Open the tab on the click itself: browsers block a popup created after an
    // await, which would make checkout silently do nothing.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setBuying(kind);
    try {
      const r = await post<{ checkoutUrl?: string }>(
        `/payments/course/${encodeURIComponent(slug)}/checkout`,
        { kind },
      );
      if (r.checkoutUrl) {
        if (tab) tab.location.href = r.checkoutUrl;
        else window.location.href = r.checkoutUrl;
      } else {
        tab?.close();
      }
      setToast(
        "Finish the transfer on the secure page, then come back here. Access unlocks when the bank confirms — nothing is charged twice.",
      );
    } catch (e) {
      tab?.close();
      setToast(e instanceof Error ? e.message : "Could not start the checkout");
    } finally {
      setBuying(null);
    }
  };

  const toggleUnit = async (unitId: string, done: boolean) => {
    if (!token) {
      router.push(`/auth?next=${encodeURIComponent(`/courses/${slug}`)}`);
      return;
    }
    setMarkingUnit(unitId);
    try {
      const r = await post<CourseProgress>(`/courses/${slug}/progress`, {
        unitId,
        completed: !done,
      });
      setProgress(r);
      setToast(done ? "Marked as not complete" : "Marked complete");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not save your progress");
    } finally {
      setMarkingUnit(null);
    }
  };

  const issueCertificate = async () => {
    setIssuing(true);
    try {
      const r = await post<{ serial: string; issuedAt: string; verifyUrl: string; pdfUrl: string }>(
        `/courses/${slug}/certificate`,
        {},
      );
      setProgress((p) =>
        p
          ? {
              ...p,
              certificate: {
                serial: r.serial,
                issuedAt: r.issuedAt,
                verifyUrl: `/certificates/${r.serial}`,
                pdfUrl: `${apiUrl()}/api/certificates/${r.serial}/pdf`,
              },
            }
          : p,
      );
      setToast("Certificate issued");
    } catch (e) {
      setToast(e instanceof Error ? e.message : "Could not issue the certificate");
    } finally {
      setIssuing(false);
    }
  };

  useEffect(() => {
    let alive = true;
    setError(false);
    setNotFound(false);
    setSlow(false);
    const hint = setTimeout(() => {
      if (alive) setSlow(true);
    }, 6_000);
    get<CourseDetail>(`/courses/${slug}`)
      .then((d) => {
        if (!alive) return;
        setCourse(d);
        rememberCourse(d);
        setOpenSection(d.sections[0]?.id ?? null);
        // Hydrate the action row from the server. Without this the buttons always
        // opened as "Save"/"Like" — you could like a course, reload, and be
        // offered the same button again as if nothing had happened.
        setSaved(d.saved);
        setLiked(d.liked);
        setLikeCount(d.likeCount);
        setMyRating(d.myRating);
        setReviewTotal(d.reviewTotal ?? d.reviews.length);
        // Related courses are chosen by the recommendation service, which
        // weighs categories, tags, lecturers and level together. The old
        // fallback queried one category and then one lecturer, so a course
        // tagged "Search" could sit beside a Flutter course — and the heading
        // promised "More like this". Only a genuine subject match renders now;
        // a short rail is better than a mislabelled one.
        get<{ courses: CourseSummary[]; source: string }>(
          `/recommendations/similar/${encodeURIComponent(slug)}?limit=8`,
        )
          .then((r) => {
            if (!alive) return;
            setSimilar(r.source === "related" ? r.courses.filter((c) => c.id !== d.id) : []);
          })
          .catch(() => {});
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
          setNotFound(true);
        } else {
          setError(true);
        }
      })
      .finally(() => clearTimeout(hint));
    return () => {
      alive = false;
      clearTimeout(hint);
    };
  }, [slug, loadAttempt]);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 2500);
  };

  /**
   * Expand the review thread in place. Page 1 replaces the preview (so the
   * order changes from "top 12" to "top 10" once), later pages append.
   */
  const loadReviews = async (page: number) => {
    if (!course) return;
    setReviewsBusy(true);
    try {
      const res = await get<{ total: number; page: number; reviews: ReviewRow[] }>(
        `/courses/${course.id}/reviews?sort=top&page=${page}`,
      );
      setReviewTotal(res.total);
      setReviewPage(res.page);
      setReviewsExpanded(true);
      setCourse((c) => {
        if (!c) return c;
        const keep = page === 1 ? [] : c.reviews;
        const seen = new Set(keep.map((r) => r.id));
        return { ...c, reviews: [...keep, ...res.reviews.filter((r) => !seen.has(r.id))] };
      });
    } catch {
      flash("Could not load more reviews");
    } finally {
      setReviewsBusy(false);
    }
  };

  const requireAuth = () => {
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}`));
      return false;
    }
    return true;
  };

  const onSave = async () => {
    if (!requireAuth()) return;
    try {
      const r = await post<{ saved: boolean }>(`/courses/${slug}/save`);
      setSaved(r.saved);
      flash(r.saved ? "Saved for later" : "Removed from your library");
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onLike = async () => {
    if (!requireAuth()) return;
    try {
      const r = await post<{ liked: boolean; likeCount: number }>(`/courses/${slug}/like`);
      setLiked(r.liked);
      setLikeCount(r.likeCount);
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onRate = async (stars: number) => {
    if (!requireAuth()) return;
    try {
      const r = await post<{ ratingAvg: number }>(`/courses/${slug}/rate`, { stars });
      setMyRating(stars);
      setCourse((c) => (c ? { ...c, ratingAvg: r.ratingAvg } : c));
      flash("Thanks for rating!");
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onPostReview = async () => {
    if (!requireAuth() || !reviewText.trim()) return;
    try {
      const review = await post<ReviewRow>(`/courses/${slug}/reviews`, {
        body: reviewText,
        containsSpoilers,
      });
      setCourse((c) => (c ? { ...c, reviews: [review, ...c.reviews] } : c));
      setReviewTotal((n) => n + 1);
      setReviewText("");
      setContainsSpoilers(false);
      flash("Review posted");
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onUpvote = async (id: string) => {
    if (!requireAuth()) return;
    try {
      const r = await post<{ upvoted: boolean; upvotes: number }>(`/discussion/${id}/upvote`);
      setCourse((c) =>
        c
          ? {
              ...c,
              reviews: c.reviews.map((rv) => (rv.id === id ? { ...rv, upvoted: r.upvoted, upvotes: r.upvotes } : rv)),
            }
          : c,
      );
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onReplyToReview = async (parentId: string, body: string) => {
    if (!requireAuth() || !body.trim()) return;
    try {
      const reply = await post<ReviewRow>(`/courses/${slug}/reviews`, { body, parentId });
      setCourse((c) =>
        c
          ? {
              ...c,
              reviews: c.reviews.map((rv) =>
                rv.id === parentId
                  ? { ...rv, replyCount: rv.replyCount + 1, replies: [...(rv.replies ?? []), reply] }
                  : rv,
              ),
            }
          : c,
      );
      flash("Reply posted");
    } catch (e: any) {
      flash(e.message);
    }
  };

  /**
   * Edit one's own review or reply. Patches the row in place rather than
   * refetching the course: the reader is looking at the card they just changed,
   * and a full reload would jump them back to the top of the page.
   */
  const onEditReview = async (id: string, body: string) => {
    try {
      const r = await patch<{ body: string; editedAt: string | null }>(`/reviews/${id}`, { body });
      setCourse((c) =>
        c
          ? {
              ...c,
              reviews: c.reviews.map((rv) =>
                rv.id === id
                  ? { ...rv, body: r.body, editedAt: r.editedAt }
                  : { ...rv, replies: rv.replies?.map((rep) => (rep.id === id ? { ...rep, body: r.body, editedAt: r.editedAt } : rep)) },
              ),
            }
          : c,
      );
      flash("Review updated");
    } catch (e: any) {
      flash(e.message);
    }
  };

  /**
   * Delete one's own review or reply. Deleting a top-level review cascades to its
   * replies on the API side, so the whole card goes; deleting a reply only drops
   * that row and decrements the counter its parent prints.
   */
  const onDeleteReview = async (id: string) => {
    try {
      await del(`/reviews/${id}`);
      if (course?.reviews.some((rv) => rv.id === id)) setReviewTotal((n) => Math.max(0, n - 1));
      setCourse((c) => {
        if (!c) return c;
        const wasTopLevel = c.reviews.some((rv) => rv.id === id);
        if (wasTopLevel) return { ...c, reviews: c.reviews.filter((rv) => rv.id !== id) };
        return {
          ...c,
          reviews: c.reviews.map((rv) => {
            if (!rv.replies?.some((rep) => rep.id === id)) return rv;
            return {
              ...rv,
              replies: rv.replies.filter((rep) => rep.id !== id),
              replyCount: Math.max(0, rv.replyCount - 1),
            };
          }),
        };
      });
      flash("Deleted");
    } catch (e: any) {
      flash(e.message);
    }
  };

  const onShare = () => {
    if (navigator.share) {
      void navigator.share({ title: course?.title, url: window.location.href });
    } else {
      void navigator.clipboard?.writeText(window.location.href);
      flash("Link copied");
    }
  };

  const onCoverFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!token) {
      router.push("/auth?next=" + encodeURIComponent(`/courses/${slug}`));
      return;
    }
    setCoverBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error("Could not read file"));
        reader.readAsDataURL(file);
      });
      const up = await post<{ url: string }>("/images/upload", { dataUrl });
      await post(`/admin/courses/${slug}/cover`, { thumbnailUrl: up.url, bannerUrl: up.url });
      setCourse((c) => (c ? { ...c, thumbnailUrl: up.url, bannerUrl: up.url } : c));
      flash("Cover updated ✨");
    } catch (err: any) {
      flash(err?.message || "Upload failed");
    } finally {
      setCoverBusy(false);
    }
  };

  if (error) {
    return (
      <main className="page">
        <MobileHeader title="Course" />
        <div className="empty-state" style={{ padding: "48px 24px" }}>
          <div className="empty-icon">{notFound ? "🔎" : "📡"}</div>
          <h3 style={{ margin: "0 0 6px" }}>
            {notFound ? "We can't find that course" : "We couldn't load this course"}
          </h3>
          <p>
            {notFound
              ? "It may have been unpublished, or the link may be out of date."
              : "The connection dropped on the way to our servers. The page will keep trying."}
          </p>
          {notFound ? (
            <Link href="/browse" className="btn" style={{ marginTop: 18 }}>
              Browse the catalogue
            </Link>
          ) : (
            <button
              className="btn primary"
              style={{ marginTop: 18 }}
              onClick={() => setLoadAttempt((n) => n + 1)}
            >
              Try again
            </button>
          )}
        </div>
      </main>
    );
  }

  if (!course) {
    return (
      <main className="page">
        <MobileHeader title="Course" />
        <SkHero label="Loading the course" />
        {slow && (
          <p style={{ margin: "10px 2px 0", fontSize: 13, opacity: 0.75 }} role="status">
            Waking the server. After a quiet spell the first visit can take up to a minute.
          </p>
        )}
      </main>
    );
  }

  const hue = hueFromString(course.slug);
  const firstLesson = course.sections[0]?.lessons[0];
  // A Premium pack must be locked everywhere, not only on the hero button: the
  // course-files section and the download sheet used to expose the same bot
  // links to every reader, so the server gate was the only thing stopping them.
  // The server decides; `isPremium` is only the fallback for an older API.
  const lockState = access?.access ?? course.access;
  // The server's answer is the truth for both paid packs and free courses in
  // their 7-day Premium-first window. Falling back to `isPremium` only keeps an
  // older API from unlocking a paid pack.
  const downloadLocked = lockState ? !lockState.canDownload : course.isPremium && !isPremium;
  // A free course inside its early-access window is locked for a few days, not
  // for sale. Say when it opens instead of showing a purchase button.
  const earlyAccessUntil = course.earlyAccessUntil ? new Date(course.earlyAccessUntil) : null;
  const earlyAccessLocked =
    downloadLocked && !course.isPremium && !!earlyAccessUntil && earlyAccessUntil > new Date();
  const earlyAccessDate = earlyAccessUntil
    ? earlyAccessUntil.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;
  const extraDownloadEtb = lockState?.extraDownloadEtb ?? access?.price.extraDownloadEtb ?? 99;
  const coursePriceEtb = access?.price.priceEtb;
  const extraDownloadOffered = lockState?.extraDownloadOffered ?? access?.price.extraDownloadOffered ?? true;
  const memberPriceEtb = lockState?.memberPriceEtb ?? null;
  const memberDiscountPct = lockState?.memberDiscountPct ?? 0;
  const quotaLeft = lockState?.quota?.remaining ?? null;
  // Both extra routes are capped in a rolling 30 days. The server refuses at the
  // limit, so the buttons must stop offering what it will reject.
  const rentalsLeft = Math.max(
    0,
    (lockState?.extraDownloads?.limit ?? 2) - (lockState?.extraDownloads?.used ?? 0),
  );
  const memberBuysLeft = Math.max(
    0,
    (lockState?.memberPurchases?.limit ?? 5) - (lockState?.memberPurchases?.used ?? 0),
  );
  const rentalAvailable = extraDownloadOffered && rentalsLeft > 0;
  const memberBuyAvailable = memberPriceEtb == null || memberBuysLeft > 0;
  const progressWord = progress?.unitLabel === "module" ? "modules" : "lessons";
  const progressOne = progress?.unitLabel === "module" ? "module" : "lesson";
  // Every teacher credited, falling back to the single-lecturer field so the page
  // still names someone if it is talking to an API that predates co-teaching.
  const teachers = course.lecturers?.length ? course.lecturers : course.lecturer ? [course.lecturer] : [];

  return (
    <main className="page">
      <MobileHeader title="Course detail" />
      <BackButton fallback="/browse" />

      {/* hero */}
      <div
        className="detail-hero"
        style={{
          background: `linear-gradient(135deg, hsl(${(hue + 40) % 360} 42% 16%), hsl(${hue} 50% 9%) 47%, #201712)`,
        }}
      >
        {/* The gradient above is the hero's backstop: the banner lies over it and
            takes itself away if it never loads, rather than the page deciding by
            whether a URL exists. See CoverImage. */}
        <CoverImage
          className="detail-hero__img"
          src={course.bannerUrl || course.thumbnailUrl}
          transform={{ width: 1600, height: 900 }}
          alt={course.title}
          eager
        />
        <div className="hero-content detail-hero__content">
          <span className="eyebrow">
            {course.isNew && <NewTag style={{ marginRight: 8 }} />}
            {course.categoryNames.join(" · ") || "Course"} · {course.level}
          </span>
          <h1 className="display" style={{ fontSize: "clamp(30px,4vw,52px)" }}>{course.title}</h1>
          <p>{course.description}</p>
          <div className="detail-meta">
            <span>
              <Star size={14} fill="currentColor" className="rating" />{" "}
              {course.ratingCount > 0
                ? `${course.ratingAvg.toFixed(1)} · ${compact(course.ratingCount)} ratings`
                : "Not yet rated"}
            </span>
            {course.durationMin > 0 && <span>{formatDuration(course.durationMin)}</span>}
            {course.lessonCount > 0 && <span>{course.lessonCount} lessons</span>}
            <span>{course.language || "English"}</span>
          </div>

          {/* Stream / download and the watchlist actions live on the artwork, as
              phono does — the image is the page's identity, not a banner above it. */}
          <div className="detail-actions">
            <div className="actions">
              {firstLesson && (
                <Link href={`/courses/${course.slug}/lessons/${firstLesson.id}`} className="hero-cta">
                  <Play size={18} fill="currentColor" /> Start course
                </Link>
              )}
              {/* The archive *is* the course, so downloading is the primary action
                  whenever there are no lessons to open on the site. A Premium
                  pack shows its badge but sends a free reader to the upgrade
                  page instead of a download that the server will refuse. */}
              {downloadLocked ? (
                earlyAccessLocked ? (
                  <span className={firstLesson ? "hero-dl" : "hero-cta"} title="Premium members get this course first">
                    <Clock size={18} /> Opens to everyone {earlyAccessDate}
                  </span>
                ) : lockState?.reason === "quota" && rentalAvailable ? (
                  <button
                    onClick={() => void buyCourse("extra_download")}
                    className={firstLesson ? "hero-dl" : "hero-cta"}
                    disabled={buying !== null}
                  >
                    <ZapInline /> Rent · {extraDownloadEtb} ETB
                  </button>
                ) : lockState?.reason === "quota" && memberBuyAvailable ? (
                  <button
                    onClick={() => void buyCourse("course")}
                    className={firstLesson ? "hero-dl" : "hero-cta"}
                    disabled={buying !== null}
                  >
                    <ZapInline /> Keep it · {memberPriceEtb ?? coursePriceEtb} ETB
                  </button>
                ) : lockState?.reason === "quota" ? (
                  <Link href="/premium" className={firstLesson ? "hero-dl" : "hero-cta"}>
                    <ZapInline /> This month&apos;s extras are used
                  </Link>
                ) : (
                  <Link href="/premium" className={firstLesson ? "hero-dl" : "hero-cta"}>
                    <ZapInline /> Unlock with Premium
                  </Link>
                )
              ) : (
                <button onClick={() => setDownloadOpen(true)} className={firstLesson ? "hero-dl" : "hero-cta"}>
                  <Download size={18} /> Download
                </button>
              )}
              {course.previewVideoUrl && (
                <a href={course.previewVideoUrl} target="_blank" rel="noreferrer" className="hero-dl">
                  <SparklesInline /> Preview
                </a>
              )}
              {/* Opens the dock scoped to this course, so "what does this
                  cover?" answers from these transcripts without leaving the
                  page the reader is deciding on. */}
              <button
                type="button"
                className="hero-dl"
                onClick={() => openAssistant({ courseSlug: course.slug, courseTitle: course.title })}
                aria-label={`Ask the study assistant about ${course.title}`}
              >
                <SparklesInline /> Ask about this
              </button>
            </div>
            {/* The icon carries the state, not the label. A button that swaps "Like"
                for "Liked" makes you read a word to find out what you did; a filled
                heart and a count you can watch tick up says it at a glance, and the
                label stays put so the row doesn't reflow under your thumb. */}
            <div className="icon-actions">
              <button className="icon-btn" onClick={onSave} aria-pressed={saved} data-on={saved || undefined}>
                {saved ? <BookmarkCheck size={14} fill="currentColor" /> : <Bookmark size={14} />} Save
              </button>
              <button
                className="icon-btn"
                onClick={() => (token ? setListOpen(true) : router.push(`/auth?next=/courses/${slug}`))}
              >
                <ListPlus size={14} /> List
              </button>
              <button className="icon-btn" onClick={onLike} aria-pressed={liked} data-on={liked || undefined}>
                <Heart size={14} fill={liked ? "currentColor" : "none"} />
                <span>Like</span>
                {likeCount > 0 && <span className="icon-btn__count">{compact(likeCount)}</span>}
              </button>
              <button className="icon-btn" onClick={onShare}>
                <Share2 size={14} /> Share
              </button>
            </div>
          </div>
        </div>
        {user?.isStaff && (
          <div className="detail-admin">
            <StaffEditLink
              href={`/admin/courses/edit?slug=${course.slug}&from=${encodeURIComponent(`/courses/${course.slug}`)}`}
              label="Edit in admin"
            />
            <button className="btn ghost" onClick={() => coverInputRef.current?.click()} disabled={coverBusy}>
              {coverBusy ? "Uploading…" : "✎ Edit cover"}
            </button>
            <input ref={coverInputRef} type="file" accept="image/*" className="hidden" onChange={onCoverFile} />
          </div>
        )}
      </div>

      <div className="detail-columns">
        <div>
          {/* A premium course shows its real price and the exact next step.
              The subscription cap is explained here rather than promised and
              then refused at download time. */}
          {downloadLocked && lockState && (
            <div className="dark-panel dark-panel--pad" style={{ marginBottom: 18 }}>
              {earlyAccessLocked ? (
                <>
                  <strong style={{ display: "block", fontSize: 14 }}>
                    <Clock size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }} />
                    Premium members get this course first
                  </strong>
                  <p className="muted" style={{ margin: "4px 0 12px", fontSize: 12.5, lineHeight: 1.55 }}>
                    This free course opens to everyone on {earlyAccessDate}. Until then it is part of
                    the 7-day early-access window, so the files stay with members. No purchase is
                    needed — come back on {earlyAccessDate}.
                  </p>
                  <Link href="/premium" className="btn">
                    See what Premium includes
                  </Link>
                </>
              ) : lockState.reason === "quota" ? (
                <>
                  <strong style={{ display: "block", fontSize: 14 }}>
                    Both included downloads are used this month
                  </strong>
                  <p className="muted" style={{ margin: "4px 0 12px", fontSize: 12.5, lineHeight: 1.55 }}>
                    A subscription includes {lockState.quota?.limit ?? 2} course downloads every 30
                    days. You can rent this course until the pass ends, buy it at the member price and
                    keep it for 180 days, or wait for the allowance to reset.
                  </p>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {rentalAvailable && (
                      <button
                        className="btn"
                        onClick={() => void buyCourse("extra_download")}
                        disabled={buying !== null}
                      >
                        {buying === "extra_download"
                          ? "Opening checkout…"
                          : `Rent until pass ends · ${extraDownloadEtb} ETB`}
                      </button>
                    )}
                    {memberBuyAvailable ? (
                      <button
                        className="btn primary"
                        onClick={() => void buyCourse("course")}
                        disabled={buying !== null || (memberPriceEtb == null && coursePriceEtb == null)}
                      >
                        {buying === "course"
                          ? "Opening checkout…"
                          : memberPriceEtb != null
                            ? `Keep it · ${memberPriceEtb} ETB`
                            : `Buy this course · ${coursePriceEtb ?? "—"} ETB`}
                      </button>
                    ) : (
                      <Link href="/premium" className="btn">
                        Wait for next month&apos;s allowance
                      </Link>
                    )}
                  </div>
                  <p className="muted" style={{ margin: "10px 0 0", fontSize: 11.5, lineHeight: 1.55 }}>
                    The rental ends with your pass. Buying keeps the course for 180 days from
                    purchase, even if the pass ends first.
                    {memberPriceEtb != null
                      ? ` Member price ${memberPriceEtb} ETB (${memberDiscountPct}% off ${coursePriceEtb ?? ""} ETB).`
                      : ""}
                    {!extraDownloadOffered
                      ? " The rental is not offered on a small course because the member price is already lower."
                      : ""}
                    {!memberBuyAvailable
                      ? ` The ${lockState.memberPurchases?.limit ?? 5} member-priced purchases this month are used.`
                      : ""}
                    {rentalAvailable
                      ? ` ${rentalsLeft} of ${lockState.extraDownloads?.limit ?? 2} rentals left this month.`
                      : " The extra rentals this month are used."}
                  </p>
                </>
              ) : (
                <>
                  <strong style={{ display: "block", fontSize: 14 }}>
                    {coursePriceEtb != null
                      ? `Get this course · ${coursePriceEtb} ETB`
                      : "Get this course"}
                  </strong>
                  <p className="muted" style={{ margin: "4px 0 12px", fontSize: 12.5, lineHeight: 1.55 }}>
                    One payment unlocks this course for 180 days and keeps it even if a subscription
                    later ends. Or{" "}
                    <Link href="/premium" style={{ textDecoration: "underline" }}>
                      subscribe
                    </Link>{" "}
                    for two course downloads a month, a {memberDiscountPct || 10}–20% member price on
                    extra courses and every other premium course.
                  </p>
                  <button
                    className="btn primary"
                    onClick={() => void buyCourse("course")}
                    disabled={buying !== null || coursePriceEtb == null}
                  >
                    {buying === "course"
                      ? "Opening checkout…"
                      : coursePriceEtb != null
                        ? `Buy this course · ${coursePriceEtb} ETB`
                        : "Checkout unavailable"}
                  </button>
                </>
              )}
            </div>
          )}

          {/* info table */}
          <div className="info-table">
            {course.prerequisites && (
              <>
                <b>PREREQUISITES</b>
                <span>{course.prerequisites}</span>
              </>
            )}
            {course.audience.length > 0 && (
              <>
                <b>TARGET AUDIENCE</b>
                <span>{course.audience.join(", ")}</span>
              </>
            )}
            <b>TAGS</b>
            <span className="pills">
              {course.tags.map((t) => (
                <Link key={t} href={`/search?q=${encodeURIComponent(t)}`} className="badge tag-pill">
                  {t}
                </Link>
              ))}
              {course.tags.length === 0 && <span className="muted">—</span>}
            </span>
          </div>

          {/* instructors — avatar grid, every name clickable (phonofilm Actors) */}
          {teachers.length > 0 && (
            <section className="rail">
              <div className="section-head"><h2>{teachers.length > 1 ? "Instructors" : "Instructor"}</h2></div>
              <div className="instructor-grid">
                {teachers.map((l) => (
                  <Link key={l.id} href={`/lecturers/${l.slug}`} className="instructor-card">
                    <div className="instructor-card__avatar">
                      {l.name.charAt(0)}
                      <CoverImage src={l.photoUrl} transform={{ width: 120, height: 120 }} alt={l.name} />
                    </div>
                    <span className="instructor-card__name">{l.name}</span>
                    <span className="instructor-card__role">Instructor</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* published by — logo grid (phonofilm Studios) */}
          {course.organization && (
            <section className="rail">
              <div className="section-head"><h2>Published by</h2></div>
              <div className="publisher-grid">
                <Link href={`/publishers/${course.organization.slug}`} className="publisher-row">
                  <span className="publisher-row__logo">
                    {course.organization.name.charAt(0)}
                    <CoverImage src={course.organization.logoUrl} transform={{ width: 64, height: 64 }} alt={course.organization.name} />
                  </span>
                  <span>
                    <strong>{course.organization.name}</strong>
                    <small className="muted">Publisher · {compact(course.organization.subscribers)} learners</small>
                  </span>
                </Link>
              </div>
            </section>
          )}

          {/* Progress is tracked here, free. The certificate is the Premium
              artefact, and it is only offered once every unit is marked.
              Archive courses have no lessons, so each Telegram file is a unit.
              The summary stays compact; the long module list is opt-in. */}
          {progress && progress.total > 0 && (
            <section className="rail">
              <div className="section-head">
                <h2>Your progress</h2>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setProgressOpen((open) => !open)}
                  aria-expanded={progressOpen}
                  style={{ fontSize: 12 }}
                >
                  {progressOpen ? "Hide details" : "Details"}
                  <ChevronDown
                    size={14}
                    style={{
                      display: "inline",
                      verticalAlign: "middle",
                      marginLeft: 4,
                      transform: progressOpen ? "rotate(180deg)" : "none",
                      transition: "transform .18s ease",
                    }}
                  />
                </button>
              </div>
              <div className="dark-panel dark-panel--pad">
                <div className="flex items-center gap-4">
                  <ProgressRing pct={progress.pct} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <strong style={{ fontSize: 24, lineHeight: 1 }}>{progress.pct}%</strong>
                      <span className="muted mono" style={{ fontSize: 10 }}>
                        {progress.completed}/{progress.total} {progressWord}
                      </span>
                      {progress.certificate && (
                        <span className="badge" style={{ fontSize: 9 }}>Certificate earned</span>
                      )}
                    </div>
                    <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-surface-raised">
                      <div
                        className="h-full rounded-full bg-accent"
                        style={{ width: `${progress.pct}%`, transition: "width .3s ease" }}
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {progress.downloaded || progress.unitType !== "file"
                          ? "Progress is saved to your account"
                          : "Download the course to unlock marking"}
                      </span>
                      {(() => {
                        const next = progress.lessons.find((l) => !l.completed);
                        return next ? (
                          <Link
                            href={`/courses/${course.slug}/lessons/${next.id}`}
                            className="btn primary"
                            style={{ fontSize: 11, padding: "6px 11px" }}
                          >
                            {progress.completed > 0 ? "Continue" : "Start"} <ArrowRight size={12} style={{ display: "inline", verticalAlign: "middle" }} />
                          </Link>
                        ) : null;
                      })()}
                    </div>
                  </div>
                </div>

                {progress.unitType === "file" && !progress.downloaded && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
                    <span style={{ fontSize: 12 }}>
                      <strong>Download first.</strong>{" "}
                      <span className="muted">Progress can only be marked after the files are delivered to your Telegram.</span>
                    </span>
                    {downloadLocked ? (
                      earlyAccessLocked ? (
                        <span className="muted" style={{ fontSize: 11 }}>
                          Files open {earlyAccessDate}
                        </span>
                      ) : (
                        <Link href="/premium" className="btn primary" style={{ fontSize: 11, padding: "6px 11px" }}>
                          <Crown size={12} /> Unlock Premium
                        </Link>
                      )
                    ) : (
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => setDownloadOpen(true)}
                        style={{ fontSize: 11, padding: "6px 11px" }}
                      >
                        <Download size={12} /> Download course
                      </button>
                    )}
                  </div>
                )}

                {progressOpen && (
                  <>
                    {/* Archive courses: the visible list of modules to tick off. A
                        lesson-mode course already lists them in the curriculum. */}
                    {progress.unitType === "file" && (
                      <div className="mt-4 flex flex-col gap-1.5">
                        {progress.units.map((u) => {
                          const locked = !u.completed && !progress.downloaded;
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => void toggleUnit(u.id, u.completed)}
                              disabled={markingUnit === u.id || locked}
                              className="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-left hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <span
                                aria-hidden
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold ${
                                  u.completed
                                    ? "border-accent bg-accent text-black"
                                    : "border-border text-transparent"
                                }`}
                              >
                                ✓
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13px] font-medium text-text">
                                  {u.title}
                                </span>
                                <span className="block text-[11px] text-dim">
                                  {u.sectionTitle ? `${u.sectionTitle} · ` : ""}
                                  {u.sizeMb ? `${u.sizeMb} MB · ` : ""}
                                  {u.completed
                                    ? "Completed"
                                    : locked
                                      ? "Download first"
                                      : "Mark when you have the file"}
                                </span>
                              </span>
                              <span className="shrink-0 text-[11px] font-semibold text-accent">
                                {markingUnit === u.id
                                  ? "Saving…"
                                  : u.completed
                                    ? "Undo"
                                    : locked
                                      ? <Lock size={12} aria-label="Download first" />
                                      : "Mark"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="mt-4 border-t border-border pt-3">
                      {progress.certificate ? (
                        <div className="flex flex-wrap items-center gap-3">
                          <span style={{ fontSize: 13 }}>
                            <strong>Certificate of completion</strong>{" "}
                            <span className="muted mono" style={{ fontSize: 10 }}>{progress.certificate.serial}</span>
                          </span>
                          <Link href={`/certificates/${progress.certificate.serial}`} className="btn" style={{ fontSize: 12 }}>
                            View &amp; verify
                          </Link>
                          <a
                            href={`${apiUrl()}/api/certificates/${progress.certificate.serial}/pdf`}
                            className="btn"
                            style={{ fontSize: 12 }}
                          >
                            Download PDF
                          </a>
                        </div>
                      ) : progress.completed === progress.total ? (
                        progress.premiumActive ? (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span style={{ fontSize: 13 }}>
                              Every {progressOne} is done. <strong>Issue your certificate.</strong>
                            </span>
                            <button
                              className="btn primary"
                              onClick={issueCertificate}
                              disabled={issuing}
                              style={{ fontSize: 12 }}
                            >
                              {issuing ? "Issuing…" : "Get my certificate"}
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span style={{ fontSize: 13 }}>
                              Every {progressOne} is done. <strong>Certificates are a Premium feature.</strong>
                            </span>
                            <Link href="/premium" className="btn primary" style={{ fontSize: 12 }}>
                              Unlock certificates
                            </Link>
                          </div>
                        )
                      ) : (
                        <span className="muted" style={{ fontSize: 12 }}>
                          Mark every {progressOne} complete to earn a certificate. Tracking is free; issuing
                          the certificate is part of Premium.
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            </section>
          )}

          {/* curriculum — only for courses that are actually watched in the app.
              A Telegram archive has no lessons, and the placeholder sections its
              import creates duplicated the file list below. */}
          {curriculum.length > 0 && (
          <section className="rail">
            <div className="section-head">
              <h2>
                Curriculum · {plural(curriculum.length, "module")}
              </h2>
              {course.durationMin > 0 && (
                <span className="muted mono" style={{ fontSize: 10 }}>
                  {formatDuration(course.durationMin)} total
                </span>
              )}
            </div>
            <div className="accordion">
              {curriculum.map((s, i) => (
                <div className="accordion-item" key={s.id}>
                  <button className="accordion-trigger" onClick={() => setOpenSection(openSection === s.id ? null : s.id)}>
                    <span>
                      <span className="eyebrow" style={{ marginRight: 10 }}>{String(i + 1).padStart(2, "0")}</span>
                      {s.title} <span className="muted" style={{ fontSize: 11 }}>· {plural(s.lessons.length, "lesson")}</span>
                    </span>
                    {openSection === s.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  {openSection === s.id && (
                    <div className="lesson-list">
                      {s.lessons.map((l) => (
                        <Link key={l.id} href={`/courses/${course.slug}/lessons/${l.id}`} className="lesson">
                          <span>{l.isPreview ? "▶" : String(l.orderIndex + 1).padStart(2, "0")}</span>
                          <span>{l.title}</span>
                          <span className="muted" style={{ marginLeft: "auto" }}>{formatSec(l.durationSec)}</span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
          )}

          {/* downloads analytics — only once there is something to count. A course
              published this morning was rendering four zeros under a heading that
              claims popularity, plus a sparkline that says "No recent download
              activity" about it. Absent is better than empty here. */}
          {course.downloads.total > 0 && (
          <section className="rail">
            <div className="section-head">
              <h2>Downloads on Syncourse</h2>
            </div>
            <div className="dark-panel dark-panel--pad">
              {/* Wraps: four numbers at 28px apart overflowed a 320px phone, and
                  a stat strip that scrolls sideways hides the last stat. */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: "18px 28px" }}>
                {[
                  ["TOTAL", compact(course.downloads.total)],
                  ["LAST 30 DAYS", compact(course.downloads.last30)],
                  ["LAST 7 DAYS", compact(course.downloads.last7)],
                  ["TODAY", String(course.downloads.today)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <strong style={{ fontSize: 20 }}>{value}</strong>
                    <div className="muted mono" style={{ fontSize: 9 }}>{label}</div>
                  </div>
                ))}
              </div>
              {/* 14-day trend sparkline (phonofilm: chart under the stat numbers) */}
              <div style={{ marginTop: 14 }}>
                <Sparkline data={course.downloads.sparkline ?? []} />
                <div className="muted mono" style={{ fontSize: 9, marginTop: 6 }}>Last 14 days</div>
              </div>
            </div>
          </section>
          )}

          {/* telegram files — the actual course content delivered via Telegram */}
          {course.telegramFiles && course.telegramFiles.length > 0 && (
            <section className="rail" id="files">
              <div className="section-head">
                <h2>Course files</h2>
                {downloadLocked ? (
                  <span className="badge" title={earlyAccessLocked ? "Premium members first" : "Premium members only"}>
                    {earlyAccessLocked ? (
                      <Clock size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 4 }} />
                    ) : (
                      <Crown size={12} style={{ display: "inline", verticalAlign: "-2px", marginRight: 4 }} />
                    )}
                    {earlyAccessLocked ? "Early access" : "Premium"}
                  </span>
                ) : (
                  <a
                    className="btn primary files-cta"
                    href={botLink(`dl_${course.slug}`)}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setToast("Opening Telegram — the bot will send everything")}
                  >
                    <Download size={13} /> Download all
                  </a>
                )}
              </div>
              <div className="files-panel">
                {downloadLocked ? (
                  <div style={{ padding: "22px 18px", textAlign: "center" }}>
                    <Lock size={26} className="rating" style={{ margin: "0 auto 10px" }} />
                    <h3 style={{ margin: "0 0 6px", fontSize: 16 }}>
                      {earlyAccessLocked ? "Premium members get these files first" : "These files are part of Premium"}
                    </h3>
                    <p className="muted" style={{ fontSize: 13, margin: "0 auto 16px", maxWidth: 420 }}>
                      {earlyAccessLocked ? (
                        <>
                          {plural(course.telegramFiles.length, "file")} in{" "}
                          {plural(fileModules.length, "module")} open to everyone on {earlyAccessDate}.
                          Until then the list stays visible but the files are for members.
                        </>
                      ) : (
                        <>
                          {plural(course.telegramFiles.length, "file")} in{" "}
                          {plural(fileModules.length, "module")} unlock with an active Syncourse Premium plan.
                          Your progress and saved courses stay free.
                        </>
                      )}
                    </p>
                    <Link href="/premium" className="btn primary">
                      <Crown size={14} /> Unlock with Premium
                    </Link>
                    {/* The module list is the promotion. A locked reader keeps
                        the titles, part counts and sizes; the API already nulls
                        the file id, name and Telegram handle, so there is
                        nothing here that can start a download. */}
                    <div className="file-preview" aria-label="Modules in this course">
                      {(filesExpanded ? fileModules : fileModules.slice(0, 4)).map((m, mi) => (
                        <div className="file-module" key={m.key}>
                          <div className="file-module__head">
                            <span className="file-module__index">{String(mi + 1).padStart(2, "0")}</span>
                            <span className="file-module__title">{m.title ?? "Course archive"}</span>
                            <span className="file-module__meta mono">
                              {plural(m.files.length, "part")}
                              {m.sizeMb > 0 ? ` · ${Math.round(m.sizeMb)} MB` : ""}
                            </span>
                            <span className="file-preview__lock">
                              <Lock size={11} /> Locked
                            </span>
                          </div>
                          {/* The manifest is the promotional table of contents
                              the API already sends to locked readers: names,
                              kinds and sizes of the files inside each archive.
                              It starts collapsed, so the module list stays a
                              quick scan rather than a wall of filenames. */}
                          {m.files.map((f) =>
                            f.manifest ? (
                              <div className="file-preview__archive" key={`${m.key}-${f.partIndex}`}>
                                {m.files.length > 1 && (
                                  <span className="file-preview__part mono">
                                    Part {String(f.partIndex).padStart(2, "0")}
                                  </span>
                                )}
                                <ArchivePreview manifest={f.manifest} />
                              </div>
                            ) : null,
                          )}
                        </div>
                      ))}
                      {fileModules.length > 4 && (
                        <button
                          type="button"
                          className="btn ghost"
                          onClick={() => setFilesExpanded((v) => !v)}
                          aria-expanded={filesExpanded}
                          style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
                        >
                          <ChevronDown
                            size={14}
                            style={{
                              transform: filesExpanded ? "rotate(180deg)" : undefined,
                              transition: "transform .15s ease",
                            }}
                          />
                          {filesExpanded
                            ? "Show fewer modules"
                            : `Show all ${fileModules.length} modules`}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                <p className="files-note">
                  Delivered by <strong>@{BOT_USERNAME}</strong> straight to your Telegram chat. Tap a part
                  and only that file is sent — nothing else.
                </p>
                {(filesExpanded ? fileModules : fileModules.slice(0, 4)).map((m, mi) => (
                  <div className="file-module" key={m.key}>
                    <div className="file-module__head">
                      <span className="file-module__index">{String(mi + 1).padStart(2, "0")}</span>
                      <span className="file-module__title">{m.title ?? "Course archive"}</span>
                      <span className="file-module__meta mono">
                        {plural(m.files.length, "part")}
                        {m.sizeMb > 0 ? ` · ${Math.round(m.sizeMb)} MB` : ""}
                      </span>
                      {m.files.length > 1 && (
                        <a
                          className="btn file-btn file-all-btn"
                          href={botLink(`dlmod_${m.files[0].id}`)}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => setToast(`Opening Telegram — all ${m.files.length} parts`)}
                        >
                          <Download size={13} /> All parts
                        </a>
                      )}
                    </div>
                    <div className="file-rows">
                      {m.files.map((f) => (
                        <div className="file-row" key={f.id}>
                          <span className="file-row__num mono">{String(f.partIndex).padStart(2, "0")}</span>
                          <span className="file-row__body">
                            <span className="file-row__name">{mediaTitle(f, `Part ${f.partIndex}`)}</span>
                            <span className="file-row__meta mono">
                              {f.fileSizeMb ? `${f.fileSizeMb} MB` : "Telegram attachment"}
                            </span>
                          </span>
                          <a
                            className="btn primary file-btn"
                            href={botLink(`dlf_${f.id}`)}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => setToast(`Opening Telegram — part ${f.partIndex}`)}
                          >
                            <Download size={13} /> Download
                          </a>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                {fileModules.length > 4 && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => setFilesExpanded((v) => !v)}
                    aria-expanded={filesExpanded}
                    style={{ width: "100%", justifyContent: "center", marginTop: 4 }}
                  >
                    <ChevronDown
                      size={14}
                      style={{
                        transform: filesExpanded ? "rotate(180deg)" : undefined,
                        transition: "transform .15s ease",
                      }}
                    />
                    {filesExpanded
                      ? "Show fewer modules"
                      : `Show all ${fileModules.length} modules`}
                  </button>
                )}
                  </>
                )}
              </div>
            </section>
          )}
        </div>

        <aside>
          {/* how it's rated */}
          <div className="dark-panel rating-block">
            <span className="eyebrow">How it&apos;s rated</span>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 12 }}>
              <strong style={{ fontSize: 36 }}>{course.ratings.avg.toFixed(1)}</strong>
              <span className="muted">/ 5</span>
            </div>
            <div className="rating" style={{ fontSize: 11, marginTop: 2 }}>
              <Star size={13} fill="currentColor" style={{ display: "inline" }} /> Overall rating · {compact(course.ratings.count)} votes
            </div>
            {course.ratings.count > 0 ? (
              <div className="bars">
                {[5, 4, 3, 2, 1].map((n) => {
                  const count = course.ratings.distribution[n] ?? 0;
                  const max = Math.max(1, ...Object.values(course.ratings.distribution));
                  const pct = (count / max) * 92;
                  return (
                    <i
                      key={n}
                      style={{ height: `${Math.max(pct, count > 0 ? 8 : 4)}%`, opacity: count > 0 ? 0.8 : 0.18 }}
                      title={`${n}★ · ${count}`}
                    />
                  );
                })}
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 11, margin: "16px 0 0" }}>No ratings yet — be the first to rate this course.</p>
            )}
            <p className="muted mono" style={{ fontSize: 10, margin: "12px 0 0" }}>
              Source + community · {compact(course.ratings.count)} ratings
            </p>
            <div style={{ marginTop: 14 }}>
              <StarPicker value={myRating} onChange={onRate} />
            </div>
          </div>

          {/* reviews — unified: stars + upvote + reply on the same card (phonofilm) */}
          <div style={{ marginTop: 25 }}>
            <div className="section-head">
              <h2>Reviews · {reviewTotal || course.reviews.length}</h2>
              <span className="muted" style={{ fontSize: 12 }}>
                <span className="rating"><Star size={12} fill="currentColor" style={{ display: "inline" }} /> {course.ratings.avg.toFixed(1)}</span>
                <span style={{ marginLeft: 6 }}>{compact(course.ratings.count)} ratings</span>
              </span>
              <button className="btn" onClick={() => document.getElementById("review-box")?.scrollIntoView({ behavior: "smooth" })}>
                <MessageCircle size={13} /> Write
              </button>
            </div>
            {course.reviews.length === 0 && (
              <div className="dark-panel dark-panel--pad-lg" style={{ textAlign: "center" }}>
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>No reviews yet — start the thread.</p>
              </div>
            )}
            {(reviewsExpanded ? course.reviews : course.reviews.slice(0, 8)).map((r) => (
              <ReviewCard
                key={r.id}
                review={r}
                onUpvote={onUpvote}
                onReply={onReplyToReview}
                onEdit={onEditReview}
                onDelete={onDeleteReview}
              />
            ))}
            {(reviewsExpanded ? reviewTotal > course.reviews.length : reviewTotal > 8) && (
              <button
                type="button"
                className="btn"
                style={{ width: "100%", justifyContent: "center", marginTop: 10 }}
                disabled={reviewsBusy}
                onClick={() => void loadReviews(reviewsExpanded ? reviewPage + 1 : 1)}
              >
                {reviewsBusy
                  ? "Loading reviews…"
                  : reviewsExpanded
                    ? `Load more reviews (${course.reviews.length} of ${reviewTotal})`
                    : `Show all ${reviewTotal} reviews`}
              </button>
            )}
            </div>

          {/* review composer */}
          <div id="review-box" className="dark-panel dark-panel--pad" style={{ marginTop: 22 }}>
            <h3 style={{ fontSize: 15 }}>Share a thought</h3>
            {token ? (
              <>
                <textarea
                  rows={4}
                  className="form-input"
                  placeholder="What did this course change for you?"
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                />
                <label className="badge" style={{ margin: "5px 0 15px" }}>
                  <input type="checkbox" checked={containsSpoilers} onChange={(e) => setContainsSpoilers(e.target.checked)} /> Contains spoilers
                </label>
                <button className="btn primary" onClick={onPostReview} disabled={!reviewText.trim()}>
                  Post review
                </button>
              </>
            ) : (
              <p className="muted" style={{ fontSize: 12 }}>
                <Link href="/auth" style={{ color: "hsl(var(--primary))", fontWeight: 700 }}>Sign in</Link> to rate and review.
              </p>
            )}
          </div>

        </aside>
      </div>

      {/* similar */}
      {similar.length > 0 && (
        <section className="rail">
          <div className="section-head">
            <h2>More like this</h2>
            <Link href="/browse">See all <ChevronRight size={14} style={{ verticalAlign: "middle" }} /></Link>
          </div>
          <div className="rail-row">
            {similar.map((c) => (
              <CourseCard key={c.id} course={c} />
            ))}
          </div>
        </section>
      )}

      {downloadOpen && !downloadLocked && (
        /* The tallest dialog on the site — a course with eight modules is a long
           list — so it leans on the panel's pinned header rather than scrolling
           its own title away, and the Telegram row stays at the top where the
           answer to "how do I get this" belongs. */
        <Modal
          open
          onClose={() => setDownloadOpen(false)}
          title="Available downloads"
          subtitle={
            <>
              Lesson files are served through short-lived signed links.{" "}
              <span className="rating">Lesson files and downloads are included with Premium.</span>
            </>
          }
          width={560}
        >
            {downloadLocked ? (
              // A locked reader sees the module list and what is inside, but no
              // delivery link. The server also withholds every file id, so this
              // card is a signpost rather than the only thing standing in the way.
              <div className="dark-panel dark-panel--pad" style={{ textAlign: "center" }}>
                <Lock size={22} className="rating" style={{ margin: "0 auto 8px" }} />
                <strong style={{ display: "block", fontSize: 13 }}>Files unlock with Premium</strong>
                <p className="muted" style={{ margin: "4px 0 0", fontSize: 11.5, lineHeight: 1.55 }}>
                  The module list stays visible so you can see what the course contains. Open the
                  course files section for the current price and the exact next step.
                </p>
              </div>
            ) : (
              <>
                {/* download via Telegram bot — the bot delivers the course file from its topic */}
                <a
                  href={botLink(`dl_${course.slug}`)}
                  target="_blank"
                  rel="noreferrer"
                  className="dark-panel dark-panel--row"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    border: "1px solid hsl(var(--primary) / .35)",
                    background: "hsl(var(--primary) / .08)" }}
                >
                  <SendInline />
                  <span style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>
                    Get this course via Telegram
                    <span className="muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: 11 }}>
                      sent straight to your chat
                    </span>
                  </span>
                  <ChevronRight size={14} className="muted" />
                </a>

                {/* Telegram-linked files — surfaced when the bot has attached files to this course */}
                {course.telegramFiles && course.telegramFiles.length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <h4 style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, color: "hsl(var(--muted-foreground))" }}>Linked files from Telegram</h4>
                    {course.telegramFiles.map((f) => (
                      <div key={f.id ?? `${f.moduleOrder}-${f.partIndex}`}>
                        {f.id ? (
                          <a
                            href={botLink(`dlf_${f.id}`)}
                            target="_blank"
                            rel="noreferrer"
                            className="dark-panel dark-panel--pad-sm"
                            style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 6 }}
                          >
                            <Download size={14} className="rating" />
                            <span style={{ flex: 1 }}>
                              {f.moduleTitle ? `${f.moduleTitle} · Part ${f.partIndex}` : `Part ${f.partIndex}`}
                              {f.fileName && !isOpaqueFileName(f.fileName) && (
                                <span className="muted mono" style={{ marginLeft: 6, fontSize: 10 }}>{f.fileName}</span>
                              )}
                              {f.fileSizeMb && <span className="muted mono" style={{ marginLeft: 4, fontSize: 10 }}>{f.fileSizeMb} MB</span>}
                            </span>
                            <ChevronRight size={14} className="muted" />
                          </a>
                        ) : (
                          <div className="dark-panel dark-panel--pad-sm" style={{ marginTop: 6 }}>
                            <span style={{ fontSize: 12 }}>
                              {f.moduleTitle ? `${f.moduleTitle} · Part ${f.partIndex}` : `Part ${f.partIndex}`}
                            </span>
                          </div>
                        )}
                        {f.manifest && <ArchivePreview manifest={f.manifest} />}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {curriculum.map((s, si) => (
              <div key={s.id} style={{ marginTop: 12 }}>
                {/* bulk download — whole module in one click (phonofilm "Season [Download]") */}
                <div
                  className="dark-panel dark-panel--row"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    border: "1px dashed hsl(var(--primary) / .4)",
                    background: "hsl(var(--primary) / .06)" }}
                >
                  <Download size={15} className="rating" />
                  <span style={{ flex: 1, fontWeight: 700, fontSize: 13 }}>
                    Module {si + 1} — {s.title}
                    <span className="muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: 11 }}>
                      {s.lessons.length} lessons
                    </span>
                  </span>
                  {/* `?bulk=1` was read by nothing — there is no bulk-download
                      route — and an empty lessons[0] produced a broken href.
                      Link to the module's first lesson only when one exists. */}
                  {s.lessons[0] && (
                    <Link href={`/courses/${course.slug}/lessons/${s.lessons[0].id}`} className="btn primary" style={{ padding: "7px 13px", fontSize: 11 }}>
                      Open module
                    </Link>
                  )}
                  <span className="badge" title="Lesson files and downloads require Premium">
                    <ZapInline /> Premium
                  </span>
                </div>
                {/* individual lessons */}
                {s.lessons.map((l) => (
                  <Link
                    key={l.id}
                    href={`/courses/${course.slug}/lessons/${l.id}`}
                    className="dark-panel dark-panel--pad-sm"
                    style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8 }}
                  >
                    <Download size={15} className="rating" />
                    <span style={{ flex: 1 }}>{l.title}</span>
                    <span className="muted mono" style={{ fontSize: 10 }}>{formatSec(l.durationSec)}</span>
                    {/* speed-tier hint surfaced at course level (phonofilm: Premium fork visible here) */}
                    {course.isPremium && <span className="badge" style={{ fontSize: 9 }}><ZapInline /> Premium</span>}
                    <ChevronRight size={14} className="muted" />
                  </Link>
                ))}
              </div>
            ))}
        </Modal>
      )}

      {listOpen && (
        <AddToListSheet
          courseId={course.id}
          courseTitle={course.title}
          onClose={() => setListOpen(false)}
          onFlash={flash}
        />
      )}

      <Toast message={toast} />
    </main>
  );
}

function SparklesInline() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ display: "inline", verticalAlign: "middle" }}>
      <path d="M12 2l1.9 5.7L19.6 9.6l-5.7 1.9L12 17.2l-1.9-5.7L4.4 9.6l5.7-1.9L12 2z" />
    </svg>
  );
}

function SendInline() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" style={{ display: "inline", verticalAlign: "middle", color: "hsl(var(--primary))" }}>
      <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
    </svg>
  );
}

function ZapInline() {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style={{ display: "inline", verticalAlign: "middle", marginRight: 3 }}>
      <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
    </svg>
  );
}

/** Compact completion ring — one glance at the percentage without a wide bar. */
function ProgressRing({ pct }: { pct: number }) {
  const size = 54;
  const stroke = 5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.max(0, Math.min(100, pct)) / 100) * circumference;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} aria-hidden>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ transform: "rotate(-90deg)" }}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={stroke} opacity={0.14} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="hsl(var(--primary))"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset .35s ease" }}
        />
      </svg>
      <span
        className="mono"
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          placeItems: "center",
          fontSize: 11,
          fontWeight: 800,
        }}
      >
        {Math.round(pct)}%
      </span>
    </div>
  );
}

/** lightweight 14-day trend line — phonofilm sparkline under download stats */
function Sparkline({ data }: { data: number[] }) {
  const w = 220;
  const h = 34;
  if (!data || data.length < 2) {
    return <div className="muted mono" style={{ fontSize: 9, height: h }}>No recent download activity.</div>;
  }
  const max = Math.max(...data, 1);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - (v / max) * (h - 4) - 2}`).join(" ");
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <polyline
        points={pts}
        fill="none"
        stroke="hsl(var(--primary))"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <polygon points={`0,${h} ${pts} ${w},${h}`} fill="hsl(var(--primary) / .12)" />
    </svg>
  );
}

/**
 * One review body, in display or edit mode, with the author's own controls.
 *
 * Editing happens in place — a textarea exactly where the paragraph was — so the
 * thread keeps its scroll position and you can still see what you were replying
 * to while you fix a typo. A modal would cover the one thing you need to read.
 *
 * Shared by reviews and replies: a reply is the same row with a parent, so it
 * gets the same rights over its own words.
 */
function ReviewText({
  row,
  small,
  onEdit,
  onDelete,
}: {
  row: ReviewRow;
  small?: boolean;
  onEdit: (id: string, body: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row.body);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const fs = small ? 12 : undefined;

  const save = async () => {
    const body = draft.trim();
    if (!body || body === row.body) {
      setEditing(false);
      setDraft(row.body);
      return;
    }
    setBusy(true);
    try {
      await onEdit(row.id, body);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await onDelete(row.id);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (editing) {
    return (
      <div className="review-edit">
        <textarea
          className="form-input"
          rows={small ? 2 : 3}
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Edit your review"
        />
        <div className="review-edit__row">
          <button className="btn primary" disabled={busy || !draft.trim()} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
          <button
            className="btn ghost"
            disabled={busy}
            onClick={() => {
              setDraft(row.body);
              setEditing(false);
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <p style={{ fontSize: fs, margin: small ? "4px 0 0" : undefined }}>
        {row.body}
        {row.editedAt && <span className="review-edited"> · edited</span>}
      </p>
      {row.mine && (
        <div className="review-own">
          {confirming ? (
            <>
              <span className="review-own__ask">
                Delete this {small ? "reply" : "review"}
                {!small && row.replyCount > 0 ? ` and its ${plural(row.replyCount, "reply", "replies")}` : ""}?
              </span>
              <button className="link-btn danger" disabled={busy} onClick={remove}>
                {busy ? "Deleting…" : "Yes, delete"}
              </button>
              <button className="link-btn" disabled={busy} onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <>
              <button className="link-btn" onClick={() => setEditing(true)}>
                <Pencil size={11} /> Edit
              </button>
              <button className="link-btn danger" onClick={() => setConfirming(true)}>
                <Trash2 size={11} /> Delete
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

function ReviewCard({
  review,
  onUpvote,
  onReply,
  onEdit,
  onDelete,
}: {
  review: ReviewRow;
  onUpvote: (id: string) => void;
  onReply: (parentId: string, body: string) => void;
  onEdit: (id: string, body: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [show, setShow] = useState(!review.containsSpoilers);
  const [replying, setReplying] = useState(false);
  const [replyText, setReplyText] = useState("");

  return (
    <div className="review">
      <div className="review-top">
        <span>
          {review.username ? (
            <Link href={`/u/${review.username}`} style={{ fontWeight: 700, color: "inherit" }}>
              {review.userName}
            </Link>
          ) : (
            <strong>{review.userName}</strong>
          )}{" "}
          <span className="muted mono">· {formatDate(review.createdAt)}</span>
          {review.isStaff && <span className="badge" style={{ marginLeft: 6 }}>Staff</span>}
        </span>
        <span className="rating">
          {review.rating > 0 ? (
            <>
              {[1, 2, 3, 4, 5].map((n) => (
                <Star
                  key={n}
                  size={11}
                  fill={n <= review.rating ? "currentColor" : "none"}
                  style={{ display: "inline", opacity: n <= review.rating ? 1 : 0.35 }}
                />
              ))}
              <span style={{ marginLeft: 3 }}>{review.rating}.0</span>
            </>
          ) : (
            <span className="muted mono" style={{ fontSize: 10 }}>thread</span>
          )}
        </span>
      </div>
      {review.containsSpoilers && !show ? (
        <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => setShow(true)}>
          This review may contain spoilers — Show review
        </button>
      ) : (
        <ReviewText row={review} onEdit={onEdit} onDelete={onDelete} />
      )}

      {/* phonofilm review actions: upvote/downvote counter + Reply */}
      <div style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 8 }}>
        <button
          onClick={() => onUpvote(review.id)}
          className="rating"
          style={{ background: "none", border: 0, fontSize: 11, display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}
          title="Helpful"
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l8 10H4l8-10z" /></svg>
          {review.upvotes ?? 0}
          {review.upvoted ? " · upvoted" : ""}
        </button>
        <button className="link-btn" style={{ fontSize: 11 }} onClick={() => setReplying((r) => !r)}>
          Reply
        </button>
        {review.replyCount > 0 && (
          <span className="muted mono" style={{ fontSize: 10 }}>{plural(review.replyCount, "reply", "replies")}</span>
        )}
      </div>

      {replying && (
        <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
          <input
            className="form-input"
            style={{ margin: 0, flex: 1, padding: "9px 12px" }}
            placeholder="Write a reply…"
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
          />
          <button
            className="btn primary"
            style={{ padding: "9px 14px" }}
            disabled={!replyText.trim()}
            onClick={() => {
              onReply(review.id, replyText);
              setReplyText("");
              setReplying(false);
            }}
          >
            Post
          </button>
        </div>
      )}

      {review.replies?.map((rep) => (
        <div
          key={rep.id}
          style={{ marginLeft: 16, borderLeft: "2px solid hsl(var(--border))", paddingLeft: 12, marginTop: 10 }}
        >
          <div className="review-top">
            <span>
              {rep.username ? (
                <Link href={`/u/${rep.username}`} style={{ fontSize: 12, fontWeight: 700, color: "inherit" }}>
                  {rep.userName}
                </Link>
              ) : (
                <strong style={{ fontSize: 12 }}>{rep.userName}</strong>
              )}{" "}
              <span className="muted mono" style={{ fontSize: 10 }}>· {formatDate(rep.createdAt)}</span>
              {rep.isStaff && <span className="badge" style={{ marginLeft: 6 }}>Staff</span>}
            </span>
          </div>
          <ReviewText row={rep} small onEdit={onEdit} onDelete={onDelete} />
        </div>
      ))}
    </div>
  );
}
