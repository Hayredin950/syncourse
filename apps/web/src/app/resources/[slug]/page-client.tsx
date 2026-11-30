"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  ExternalLink,
  Eye,
  ImageOff,
  Maximize2,
  Paperclip,
  Send,
  Share2,
  X,
} from "lucide-react";
import { get, post } from "@/lib/api";
import type { ResourceDetail, ResourceMedia } from "@/lib/types";
import { Markdown, markdownHeadings } from "@/components/Markdown";
import { MobileHeader } from "@/components/Nav";
import { SkHero } from "@/components/Skeleton";
import { attachmentUrl, videoPoster } from "@/lib/cloudinary";
import { CoverImage } from "@/components/CoverImage";
import { compact, formatDate, mediaTitle, plural } from "@/lib/format";
import { ResourceCard, mediaMeta, resourceTint, typeMeta } from "@/components/ResourceCard";
import { ArchivePreview } from "@/components/ArchivePreview";
import { useToast } from "@/lib/useToast";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { Toast } from "@/components/Toast";
import StaffEditLink from "@/components/StaffEditLink";

/** The host, for a link whose stored name is a storage key or missing entirely. */
function hostOf(url: string | null): string {
  if (!url) return "Link";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Link";
  }
}

/**
 * One sheet in the gallery.
 *
 * The tile used to be a bare `<img width:100%; height:auto>`, which makes the
 * button's height a function of a picture that may never paint — on a phone a
 * stalled request collapsed the whole tile to a 2px hairline with nothing to
 * click and nothing to explain why. The box now carries its own `aspect-ratio`
 * and the image fills it, so the grid has its final shape before a single byte
 * of image arrives; a failure swaps in a label rather than leaving a gap.
 *
 * Nothing stores the dimensions, so the box opens at the portrait ratio a
 * scanned sheet almost always has and corrects itself from `naturalWidth` on
 * load — a landscape diagram ends up in a landscape slot without being the
 * thing that decides whether the slot exists.
 */
function Shot({
  item,
  index,
  onOpen,
  onDownload,
}: {
  item: ResourceMedia;
  index: number;
  onOpen: () => void;
  onDownload: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState<string | null>(null);
  const label = mediaTitle(item, `Sheet ${index + 1}`);
  return (
    <div className="res-shot">
      <button
        type="button"
        className="res-shot__open"
        onClick={onOpen}
        aria-label={`Enlarge ${label}`}
        title={label}
        style={ratio ? ({ "--shot-ratio": ratio } as React.CSSProperties) : undefined}
      >
        <span className="res-shot__frame">
          {/* The failure panel and the picture are siblings, not branches of a
              ternary on `item.url`: the panel shows only once `CoverImage` has
              exhausted both the transformed URL and the original, so a screenshot
              that is merely slow is not pre-emptively declared broken. */}
          {failed && (
            <span className="res-shot__fail">
              <ImageOff size={17} />
              <span className="res-shot__fail-name">{label}</span>
              <small>Image did not load</small>
            </span>
          )}
          <CoverImage
            src={item.url}
            transform={{ width: 1000 }}
            alt={item.caption ?? label}
            eager={index < 2}
            onSettled={(ok) => setFailed(!ok)}
            onNaturalSize={(w, h) => setRatio(`${w} / ${h}`)}
          />
          <span className="res-shot__zoom">
            <Maximize2 size={13} />
          </span>
        </span>
      </button>
      {/* The picture is the download: the button sits on it, not in a list at
          the bottom of the page. A sibling of the button because an anchor may
          not live inside one. */}
      <a
        className="res-shot__dl"
        href={attachmentUrl(item.url) ?? item.telegramUrl ?? "#"}
        target="_blank"
        rel="noreferrer"
        onClick={onDownload}
        aria-label={`Download ${label}`}
        title={`Download ${label}`}
      >
        <Download size={14} />
      </a>
    </div>
  );
}

/**
 * A resource, in full.
 *
 * Nothing here is behind a Telegram deep link: a cheat-sheet is small enough to
 * publish outright, so the page shows the images at full size, plays the video,
 * reads the PDF inline and renders the markdown body — and only then offers the
 * files for keeping. The whole view is driven by a slug prop so the static route
 * and the smart 404 can both render it.
 */

/** Kinds with no inline viewer — they get a row in the files panel and nothing else. */
const PLAIN_KINDS = ["doc", "sheet", "slide", "archive", "code", "other"];

export default function ResourcePageClient() {
  const { slug } = useParams<{ slug: string }>();
  return <ResourceDetailView slug={slug ?? ""} />;
}

export function ResourceDetailView({ slug }: { slug: string }) {
  const [r, setR] = useState<ResourceDetail | null>(null);
  const [error, setError] = useState(false);
  const [shot, setShot] = useState<number | null>(null);
  /** The URL of the sheet whose full-size fetch gave up, so the viewer can say so. */
  const [shotFailed, setShotFailed] = useState<string | null>(null);
  const { toast, setToast } = useToast();

  useEffect(() => {
    if (!slug) return;
    get<ResourceDetail>(`/resources/${slug}`)
      .then(setR)
      .catch(() => setError(true));
  }, [slug]);

  const media = r?.media ?? [];
  const images = useMemo(() => media.filter((m) => m.kind === "image" && m.url), [media]);
  const lightbox = useFocusTrap<HTMLDivElement>(shot !== null);

  // The lightbox covers the page, so the page underneath must not scroll away
  // while the reader is paging through screenshots.
  useEffect(() => {
    if (shot === null) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [shot === null]);
  // A video or recording with no mirrored URL is still attached: the bot holds
  // the original, so it gets a card and a Telegram link instead of vanishing.
  const videos = useMemo(() => media.filter((m) => m.kind === "video"), [media]);
  const audio = useMemo(() => media.filter((m) => m.kind === "audio"), [media]);
  const pdfs = useMemo(() => media.filter((m) => m.kind === "pdf"), [media]);
  const links = useMemo(() => media.filter((m) => m.kind === "link" && m.url), [media]);

  /* A video-only resource has no cover in the post, so the banner used to be a
     flat tint. Use the video's own frame instead: a Cloudinary still where one
     can be addressed, otherwise the video element itself paused on its first
     frame by the fragment in its `src`. */
  const heroVideo = useMemo(() => videos.find((m) => m.url) ?? null, [videos]);
  const heroPoster = r?.coverUrl ?? videoPoster(heroVideo?.url, { width: 1600 });

  /* The lightbox is a `role="dialog" aria-modal` overlay, and Escape is how one
     of those closes. Arrows too, since it already has prev/next buttons. */
  useEffect(() => {
    if (shot === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShot(null);
      else if (e.key === "ArrowLeft") setShot((i) => (i === null ? i : (i - 1 + images.length) % images.length));
      else if (e.key === "ArrowRight") setShot((i) => (i === null ? i : (i + 1) % images.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shot, images.length]);
  // Images, video, audio and PDFs carry their own download control next to the
  // thing they download. Only kinds with no inline surface — a doc, a sheet, an
  // archive — need the list, and a Telegram-held file stays in it: a missing
  // mirror URL is not a missing attachment.
  const extras = useMemo(
    () => media.filter((m) => m.kind !== "link" && PLAIN_KINDS.includes(m.kind)),
    [media],
  );
  const toc = useMemo(
    () => markdownHeadings(r?.bodyMd).filter((h) => h.depth <= 2),
    [r?.bodyMd],
  );

  const flash = useCallback(
    (msg: string) => {
      setToast(msg);
      setTimeout(() => setToast(""), 2200);
    },
    [setToast],
  );

  /** Views and downloads are counted apart, so "opened" and "kept" stay distinct. */
  const noteDownload = useCallback(() => {
    void post(`/resources/${slug}/download`).catch(() => undefined);
  }, [slug]);

  const onShare = () => {
    if (navigator.share) {
      void navigator.share({ title: r?.title, url: window.location.href });
      return;
    }
    void navigator.clipboard?.writeText(window.location.href);
    flash("Link copied");
  };

  if (error || !r) {
    return (
      <main className="page">
        <MobileHeader title="Resource" />
        <Link href="/resources" className="res-back">
          <ArrowLeft size={13} /> Resources
        </Link>
        {error ? (
          <div className="dark-panel res-empty">
            <h3>This resource is not here.</h3>
            <p className="muted">It may have been unpublished, or the link is wrong.</p>
            <Link className="btn" href="/resources">
              Back to the library
            </Link>
          </div>
        ) : (
          <SkHero label="Loading the resource" />
        )}
      </main>
    );
  }

  const meta = typeMeta(r.type);
  const Glyph = meta.icon;
  const updated = formatDate(r.updatedAt) !== formatDate(r.publishedAt);
  const nothingPublished = !r.locked && !r.bodyMd.trim() && media.length === 0;

  return (
    <main className="page res-detail">
      <MobileHeader title={meta.label} />
      <Link href="/resources" className="res-back">
        <ArrowLeft size={13} /> Resources
      </Link>

      <header className="res-hero" style={resourceTint(r.slug)}>
        {/* The tint above is the hero; the cover is a wash laid over it at 17%.
            A video-only resource borrows its own first frame here so the banner
            still shows what the thing is; with neither, the wash removes
            itself. */}
        {heroPoster ? (
          <CoverImage className="res-hero__wash" src={heroPoster} transform={{ width: 1200, height: 600 }} eager />
        ) : heroVideo?.url ? (
          <video
            className="res-hero__wash res-hero__wash--video"
            src={`${heroVideo.url}#t=0.5`}
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
            tabIndex={-1}
          />
        ) : null}
        <div className="res-hero__inner">
          <span className="res-kicker">
            <Glyph size={12} /> {meta.label}
            {r.category && (
              <>
                <i>·</i>
                <Link href={`/resources?category=${r.category.slug}`}>
                  {r.category.icon ? `${r.category.icon} ` : ""}
                  {r.category.name}
                </Link>
              </>
            )}
            {r.isPremium && <span className="badge primary res-kicker__badge">Premium</span>}
            {r.isNew && (
              <span
                className="badge"
                style={{
                  background: "var(--success-ink)",
                  color: "#10231a",
                  fontWeight: 800,
                }}
              >
                New
              </span>
            )}
          </span>
          <h1 className="display res-hero__title">{r.title}</h1>
          {r.summary && <p className="res-hero__lede">{r.summary}</p>}
          <div className="res-meta mono">
            {r.type === "book" ? (
              <span>
                <BookMarked size={12} /> {r.bookAuthor || "Book"}
                {r.bookEdition ? ` · ${r.bookEdition}` : ""}
                {r.bookYear ? ` · ${r.bookYear}` : ""}
              </span>
            ) : (
              <span>
                <Clock3 size={12} /> {r.readMinutes} min read
              </span>
            )}
            {(r.yearOfStudy || r.courseCode) && (
              <span>
                {[r.yearOfStudy ? `Year ${r.yearOfStudy}` : null, r.courseCode]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
            {media.length > 0 && (
              <span>
                <Paperclip size={12} /> {plural(media.length, "file")}
              </span>
            )}
            <span>
              <Eye size={12} /> {compact(r.viewCount)} views
            </span>
            {r.downloadCount > 0 && (
              <span>
                <Download size={12} /> {compact(r.downloadCount)} downloads
              </span>
            )}
            <span>{updated ? `Updated ${formatDate(r.updatedAt)}` : formatDate(r.publishedAt)}</span>
          </div>
          <div className="res-actions">
            {extras.length > 0 && (
              <a className="btn primary" href="#files">
                <Download size={14} /> Files ({extras.length})
              </a>
            )}
            {r.sourceUrl && (
              <a className="btn" href={r.sourceUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={14} /> View the original
              </a>
            )}
            <button type="button" className="btn ghost" onClick={onShare}>
              <Share2 size={14} /> Share
            </button>
            <StaffEditLink
              href={`/admin/resources/edit?slug=${r.slug}&from=${encodeURIComponent(`/resources/${r.slug}`)}`}
              label="Edit in admin"
            />
          </div>
        </div>
      </header>

      <div className="res-columns">
        <article className="res-main">
          {r.locked && (
            <div className="dark-panel res-empty">
              <h3>This {meta.label.toLowerCase()} is part of Premium.</h3>
              <p className="muted">Upgrade to read the full body and download the attached files.</p>
              <Link href="/premium" className="btn primary" style={{ marginTop: 12 }}>
                Go Premium
              </Link>
            </div>
          )}

          {nothingPublished && (
            <div className="dark-panel res-empty">
              <h3>Nothing published here yet.</h3>
              <p className="muted">
                This {meta.label.toLowerCase()} has no body and no files attached — an editor still has to fill
                it in.
              </p>
            </div>
          )}

          {images.length > 0 && (
            <section className="res-block">
              <div className="res-block__head">
                <h2>{images.length === 1 ? "Image" : `${images.length} images`}</h2>
                <span className="muted mono res-block__hint">Click to enlarge</span>
              </div>
              <div className={`res-gallery ${images.length === 1 ? "res-gallery--one" : ""}`}>
                {images.map((m, i) => (
                  <Shot key={m.id} item={m} index={i} onOpen={() => setShot(i)} onDownload={noteDownload} />
                ))}
              </div>
            </section>
          )}

          {videos.map((m) => {
            // The file name of a social-media download (`ssstwitter.com_…`)
            // is noise, not a title. Prefer the editor's caption, then the
            // generic noun; the actual file is still named in the download.
            const title = m.caption?.trim() || "Video";
            return (
              <section className="res-block" key={m.id}>
                <div className="res-block__head">
                  <h2>{title}</h2>
                  {m.url && (
                    <a
                      className="btn ghost file-btn"
                      href={attachmentUrl(m.url) ?? m.url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={noteDownload}
                    >
                      <Download size={12} /> Download
                    </a>
                  )}
                </div>
                {m.url ? (
                  // Controls only — autoplay on a reference page is hostile.
                  // The poster is the same frame the hero uses, so the player
                  // has a picture before metadata arrives.
                  <video
                    className="res-player"
                    src={m.url}
                    poster={videoPoster(m.url) ?? undefined}
                    controls
                    preload="metadata"
                  />
                ) : (
                  <TelegramFile item={m} action="Watch on Telegram" fallback="Video" hideFileName />
                )}
                {/* Only if the caption is not already serving as the heading. */}
                {m.caption && m.caption.trim() !== title && <p className="res-cap">{m.caption}</p>}
              </section>
            );
          })}

          {audio.length > 0 && (
            <section className="res-block">
              <div className="res-block__head">
                <h2>Audio</h2>
              </div>
              <div className="res-audio-list">
                {audio.map((m) => {
                  const title = mediaTitle(m, "Recording");
                  return (
                    <div className="res-audio" key={m.id}>
                      <div className="res-audio__head">
                        <span className="res-audio__name">{title}</span>
                        {m.url && (
                          <a
                            className="btn ghost file-btn"
                            href={attachmentUrl(m.url) ?? m.url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={noteDownload}
                          >
                            <Download size={12} /> Download
                          </a>
                        )}
                      </div>
                      {m.url ? (
                        <audio src={m.url} controls preload="none" />
                      ) : (
                        <TelegramFile item={m} action="Listen on Telegram" fallback="Recording" />
                      )}
                      {m.caption && m.caption.trim() !== title && <span className="res-cap">{m.caption}</span>}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {r.bodyMd.trim() && (
            <section className="res-block res-read" id="read">
              <div className="res-block__head">
                <h2>Read</h2>
                <span className="muted mono res-block__hint">{r.readMinutes} min</span>
              </div>
              <Markdown text={r.bodyMd} anchors className="md--doc res-body" />
            </section>
          )}

          {pdfs.length > 0 && (
            <section className="res-block" id="documents">
              <div className="res-block__head">
                <h2>{pdfs.length === 1 ? "Document" : `${pdfs.length} documents`}</h2>
                <span className="muted mono res-block__hint">Read here or take it with you</span>
              </div>
              <div className="res-pdf-list">
                {pdfs.map((m) => (
                  <PdfReader key={m.id} item={m} onDownload={noteDownload} />
                ))}
              </div>
            </section>
          )}

          {extras.length > 0 && (
            <section className="res-block" id="files">
              <div className="res-block__head">
                <h2>Also attached</h2>
                <span className="muted mono res-block__hint">
                  {plural(extras.length, "file")}
                </span>
              </div>
              <div className="files-panel">
                <p className="files-note">
                  Files with no viewer of their own. Mirrored files download straight from storage; the rest open
                  in Telegram, where the bot sends you the original.
                </p>
                <div className="file-rows">
                  {extras.map((m) => (
                    <FileRow key={m.id} item={m} onDownload={noteDownload} />
                  ))}
                </div>
              </div>
            </section>
          )}

          {links.length > 0 && (
            <section className="res-block">
              <div className="res-block__head">
                <h2>Links</h2>
              </div>
              <div className="files-panel">
                <div className="file-rows" style={{ paddingTop: 12 }}>
                  {links.map((m) => (
                    <a
                      key={m.id}
                      className="file-row"
                      href={m.url ?? "#"}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <span className="file-row__num">
                        <ExternalLink size={13} />
                      </span>
                      <span className="file-row__body">
                        <span className="file-row__name">{mediaTitle(m, hostOf(m.url))}</span>
                        <span className="file-row__meta mono">{m.caption ?? "External link"}</span>
                      </span>
                      <ChevronRight size={14} className="muted" />
                    </a>
                  ))}
                </div>
              </div>
            </section>
          )}
        </article>

        <aside className="res-aside">
          <div className="dark-panel res-panel">
            <span className="eyebrow">At a glance</span>
            <dl className="res-facts">
              <dt>Type</dt>
              <dd>{meta.label}</dd>
              {r.category && (
                <>
                  <dt>Category</dt>
                  <dd>
                    <Link href={`/resources?category=${r.category.slug}`}>{r.category.name}</Link>
                  </dd>
                </>
              )}
              {r.organization && (
                <>
                  <dt>Publisher</dt>
                  <dd>
                    <Link href={`/publishers/${r.organization.slug}`}>{r.organization.name}</Link>
                  </dd>
                </>
              )}
              {r.lecturer && (
                <>
                  <dt>Author</dt>
                  <dd>
                    <Link href={`/lecturers/${r.lecturer.slug}`}>{r.lecturer.name}</Link>
                  </dd>
                </>
              )}
              {r.type === "book" ? (
                <>
                  {r.bookAuthor && (
                    <>
                      <dt>Author</dt>
                      <dd>{r.bookAuthor}</dd>
                    </>
                  )}
                  {r.bookPublisher && (
                    <>
                      <dt>Publisher</dt>
                      <dd>{r.bookPublisher}</dd>
                    </>
                  )}
                  {r.bookEdition && (
                    <>
                      <dt>Edition</dt>
                      <dd>{r.bookEdition}</dd>
                    </>
                  )}
                  {r.bookYear && (
                    <>
                      <dt>Year</dt>
                      <dd>{r.bookYear}</dd>
                    </>
                  )}
                  {r.bookIsbn && (
                    <>
                      <dt>ISBN</dt>
                      <dd className="mono">{r.bookIsbn}</dd>
                    </>
                  )}
                </>
              ) : (
                <>
                  <dt>Reading time</dt>
                  <dd>{r.readMinutes} min</dd>
                </>
              )}
              {r.yearOfStudy && (
                <>
                  <dt>Study year</dt>
                  <dd>Year {r.yearOfStudy}</dd>
                </>
              )}
              {r.courseCode && (
                <>
                  <dt>Course</dt>
                  <dd className="mono">{r.courseCode}</dd>
                </>
              )}
              <dt>Published</dt>
              <dd>{formatDate(r.publishedAt)}</dd>
              {updated && (
                <>
                  <dt>Updated</dt>
                  <dd>{formatDate(r.updatedAt)}</dd>
                </>
              )}
              {media.length > 0 && (
                <>
                  <dt>Attached</dt>
                  <dd>{plural(media.length, "file")}</dd>
                </>
              )}
            </dl>
          </div>

          {toc.length > 1 && (
            <nav className="dark-panel res-panel res-toc" aria-label="On this page">
              <span className="eyebrow">On this page</span>
              <ul>
                {toc.map((h) => (
                  <li key={h.id} className={h.depth > 1 ? "res-toc__sub" : undefined}>
                    <a href={`#${h.id}`}>{h.text}</a>
                  </li>
                ))}
              </ul>
            </nav>
          )}

          {r.tags.length > 0 && (
            <div className="dark-panel res-panel">
              <span className="eyebrow">Tags</span>
              <div className="pills res-tags">
                {r.tags.map((t) => (
                  <Link key={t} href={`/resources?tag=${encodeURIComponent(t)}`} className="badge">
                    {t}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>

      {r.related.length > 0 && (
        <section className="rail">
          <div className="section-head">
            <h2>More like this</h2>
            <Link href={r.category ? `/resources?category=${r.category.slug}` : "/resources"}>
              See all <ChevronRight size={14} style={{ verticalAlign: "middle" }} />
            </Link>
          </div>
          <div className="res-grid">
            {r.related.map((x) => (
              <ResourceCard key={x.id} resource={x} />
            ))}
          </div>
        </section>
      )}

      {shot !== null && images[shot] && (
        <div
          ref={lightbox}
          className="res-lightbox"
          onClick={() => setShot(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Image viewer"
          tabIndex={-1}
        >
          {/* Had no handler at all: it closed only because the click bubbled to
              the backdrop, which is luck rather than a control. */}
          <button type="button" className="res-lightbox__close" aria-label="Close" onClick={() => setShot(null)}>
            <X size={18} />
          </button>
          {images.length > 1 && (
            <button
              type="button"
              className="res-lightbox__nav res-lightbox__nav--prev"
              aria-label="Previous image"
              onClick={(e) => {
                e.stopPropagation();
                setShot((i) => (i === null ? i : (i - 1 + images.length) % images.length));
              }}
            >
              <ChevronLeft size={22} />
            </button>
          )}
          {/* Nothing behind a lightbox but the scrim, so a picture that cannot be
              fetched at full size says so and points at the download — an empty
              black overlay with working arrows reads as the viewer being broken.
              Keyed by URL rather than a boolean, so paging to the next sheet
              clears it without an effect. */}
          {shotFailed === images[shot].url ? (
            <span className="res-lightbox__fail" onClick={(e) => e.stopPropagation()}>
              <ImageOff size={24} />
              <b>This image did not load</b>
              <small>Download opens the original file instead.</small>
            </span>
          ) : (
            <CoverImage
              src={images[shot].url}
              transform={{ width: 1600 }}
              alt={images[shot].caption ?? mediaTitle(images[shot], `Sheet ${shot + 1}`)}
              eager
              onSettled={(ok) => { if (!ok) setShotFailed(images[shot].url); }}
              onClick={(e) => e.stopPropagation()}
            />
          )}
          {images.length > 1 && (
            <button
              type="button"
              className="res-lightbox__nav res-lightbox__nav--next"
              aria-label="Next image"
              onClick={(e) => {
                e.stopPropagation();
                setShot((i) => (i === null ? i : (i + 1) % images.length));
              }}
            >
              <ChevronRight size={22} />
            </button>
          )}
          <div className="res-lightbox__foot" onClick={(e) => e.stopPropagation()}>
            <span className="mono">
              {images.length > 1 ? `${shot + 1} / ${images.length}` : mediaTitle(images[shot], "Image")}
            </span>
            <a
              className="btn primary file-btn"
              href={attachmentUrl(images[shot].url) ?? "#"}
              target="_blank"
              rel="noreferrer"
              onClick={noteDownload}
            >
              <Download size={13} /> Download
            </a>
          </div>
        </div>
      )}

      <Toast message={toast} />
    </main>
  );
}

/**
 * An inline PDF, mounted on demand.
 *
 * One iframe per document would pull every file down on page load, so the reader
 * only appears when asked for. A host that refuses to be framed — or that sends
 * `Content-Disposition: attachment` — renders an empty frame, which is why "Tab"
 * sits beside it rather than behind a menu.
 */
function PdfReader({ item, onDownload }: { item: ResourceMedia; onDownload: () => void }) {
  const [open, setOpen] = useState(false);
  const Icon = mediaMeta(item.kind).icon;
  const title = mediaTitle(item, "Document");
  const cap = item.caption?.trim();
  return (
    <div className="res-pdf">
      <div className="res-pdf__head">
        <span className="file-row__num">
          <Icon size={13} />
        </span>
        <span className="file-row__body">
          <span className="file-row__name">{title}</span>
          <span className="file-row__meta mono">
            PDF
            {item.fileSizeMb ? ` · ${item.fileSizeMb} MB` : ""}
            {cap && cap !== title ? ` · ${cap}` : ""}
          </span>
        </span>
        {item.url ? (
          <>
            <button type="button" className="btn ghost file-btn" onClick={() => setOpen((o) => !o)}>
              {open ? "Hide" : "Read here"}
            </button>
            <a className="btn ghost file-btn" href={item.url} target="_blank" rel="noreferrer">
              <ExternalLink size={12} /> Tab
            </a>
            <a
              className="btn primary file-btn"
              href={attachmentUrl(item.url) ?? "#"}
              target="_blank"
              rel="noreferrer"
              onClick={onDownload}
            >
              <Download size={12} /> Save
            </a>
          </>
        ) : item.telegramUrl ? (
          <a className="btn primary file-btn" href={item.telegramUrl} target="_blank" rel="noreferrer">
            <Send size={12} /> Open in Telegram
          </a>
        ) : null}
      </div>
      {open && item.url && (
        <div className="res-pdf__frame">
          <iframe src={`${item.url}#view=FitH`} title={title} loading="lazy" />
        </div>
      )}
    </div>
  );
}

/**
 * A video or recording the bot holds but Cloudinary could not mirror — a
 * 149 MB podcast is past both `getFile` and the free upload ceiling. The card
 * still names the file and its size, and the link delivers the original.
 */
function TelegramFile({
  item,
  action,
  fallback,
  hideFileName = false,
}: {
  item: ResourceMedia;
  action: string;
  fallback: string;
  /** Video downloads often carry a scraper's file name; show the caption instead. */
  hideFileName?: boolean;
}) {
  const meta = mediaMeta(item.kind);
  const Icon = meta.icon;
  const title = hideFileName
    ? item.caption?.trim() || fallback
    : mediaTitle(item, fallback);
  if (!item.telegramUrl) {
    return (
      <div className="res-telegram res-telegram--off">
        <span className="res-telegram__icon">
          <Icon size={20} />
        </span>
        <span className="res-telegram__body">
          <span className="res-telegram__kicker">{meta.label}</span>
          <span className="res-telegram__name">{title}</span>
          <span className="res-telegram__meta mono">Not available to play here</span>
        </span>
      </div>
    );
  }
  return (
    <a className="res-telegram" href={item.telegramUrl} target="_blank" rel="noreferrer">
      <span className="res-telegram__icon">
        <Icon size={20} />
      </span>
      <span className="res-telegram__body">
        <span className="res-telegram__kicker">{meta.label}</span>
        <span className="res-telegram__name">{title}</span>
        <span className="res-telegram__meta mono">
          {item.fileSizeMb ? `${item.fileSizeMb} MB · ` : ""}Delivered by the bot
        </span>
      </span>
      <span className="res-telegram__cta">
        <Send size={14} /> {action}
      </span>
    </a>
  );
}

/** One attachment, ready to keep — shares the course-files row styling. */
function FileRow({ item, onDownload }: { item: ResourceMedia; onDownload: () => void }) {
  const m = mediaMeta(item.kind);
  const Icon = m.icon;
  const title = mediaTitle(item, m.label);
  const cap = item.caption?.trim();
  const href = item.url ? (attachmentUrl(item.url) ?? "#") : (item.telegramUrl ?? "#");
  const remote = !item.url;
  return (
    <div className="file-row-group">
      <div className="file-row">
        <span className="file-row__num">
          <Icon size={13} />
        </span>
        <span className="file-row__body">
          <span className="file-row__name">{title}</span>
          <span className="file-row__meta mono">
            {m.label}
            {item.fileSizeMb ? ` · ${item.fileSizeMb} MB` : ""}
            {cap && cap !== title ? ` · ${cap}` : ""}
          </span>
        </span>
        <a
          className="btn primary file-btn"
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={remote ? undefined : onDownload}
        >
          {remote ? <Send size={13} /> : <Download size={13} />}
          {remote ? "Open in Telegram" : "Download"}
        </a>
      </div>
      {item.manifest && <ArchivePreview manifest={item.manifest} />}
    </div>
  );
}
