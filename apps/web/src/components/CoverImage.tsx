"use client";

import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { cloudinaryUrl, type CloudinaryOpts } from "@/lib/cloudinary";

/**
 * An `<img>` that gets out of the way when it cannot load.
 *
 * Every cover, avatar and logo on the site is delivered by Cloudinary, which
 * means one third-party host has to resolve on the visitor's network for the
 * catalogue to look like a catalogue. When it does not — a carrier proxy that
 * re-encodes or blocks images, a DNS filter, a phone that dropped off wifi
 * mid-scroll — the old markup rendered `image ? <img> : <fallback>`, decided
 * once from whether a URL *exists*. A URL that exists and does not arrive took
 * the fallback branch away and left a flat coloured box with nothing in it, on
 * every card at once.
 *
 * So the decision moves from "is there a URL" to "did the picture arrive", and
 * it is made twice:
 *
 * 1. The transformed URL (`f_auto,q_auto,w_…`). `f_auto` negotiates AVIF or
 *    WebP off the request's `Accept` header, and that negotiation is the part
 *    most likely to break on a network that rewrites traffic.
 * 2. The original, untransformed URL. Bigger and unoptimised, but it is a plain
 *    `.jpg` from the same host, so it survives a mangled `Accept` and a
 *    transformation edge that is having a bad minute.
 *
 * Only when both fail does it render nothing at all — which is the point. The
 * caller keeps its own gradient and glyph *behind* this element rather than
 * beside it, so an image that never arrives degrades to a branded placeholder
 * instead of a hole. Nothing here retries on a timer: a failed decode is not a
 * transient the browser will fix, and a card that flickers between two states
 * is worse than one that settles.
 */
export function CoverImage({
  src,
  transform,
  alt = "",
  className,
  style,
  eager = false,
  priority = "auto",
  onSettled,
  onNaturalSize,
  onClick,
}: {
  src: string | null | undefined;
  /** Passed to `cloudinaryUrl`. Omit for an asset that should not be resized. */
  transform?: CloudinaryOpts;
  alt?: string;
  className?: string;
  style?: CSSProperties;
  /** Above the fold — skips `loading="lazy"`, which delays nothing worth delaying there. */
  eager?: boolean;
  /** LCP hints: the first visible card should beat the off-screen rails. */
  priority?: "high" | "low" | "auto";
  /** Told whether the picture arrived, for a caller that styles around it. */
  onSettled?: (ok: boolean) => void;
  /**
   * The decoded pixel size, for a caller that sizes its frame from the picture
   * rather than the other way round — the resource gallery gives each screenshot
   * its own aspect ratio so tall sheets are not centre-cropped.
   */
  onNaturalSize?: (width: number, height: number) => void;
  /** For the lightbox, which stops a click on the picture from closing itself. */
  onClick?: (e: MouseEvent<HTMLImageElement>) => void;
}) {
  // 0 = transformed, 1 = transformed retry, 2 = the original, 3 = give up and
  // show the branded placeholder behind us. Two tries at the transformed URL
  // matters because a failure here is usually a dropped connection or a bad
  // moment at the CDN, not a permanent 404: the old code jumped straight to the
  // full-size original (up to ~230 KB) and, if that also failed, rendered
  // nothing for the rest of the session — which is what "refresh fixes it"
  // looked like. Each retry carries a cache-buster so the browser does not
  // replay its cached failure.
  const [attempt, setAttempt] = useState(0);
  const srcRef = useRef(src);

  // A rail re-renders with new data into the same DOM node, so a card that
  // failed would stay failed for whatever course scrolled into its place.
  useEffect(() => {
    srcRef.current = src;
    setAttempt(0);
  }, [src]);

  // Coming back online is the one moment a retry is worth starting from zero.
  useEffect(() => {
    const retry = () => setAttempt(0);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, []);

  if (!src || attempt > 2) return null;

  const base = attempt === 2 ? src : (cloudinaryUrl(src, transform) ?? src);
  const url = attempt === 0 ? base : `${base}${base.includes("?") ? "&" : "?"}_r=${attempt}`;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={alt}
      className={className}
      style={style}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority}
      onClick={onClick}
      onError={() => {
        const next = attempt + 1;
        if (next > 2) onSettled?.(false);
        setAttempt(next);
      }}
      onLoad={(e) => {
        const el = e.currentTarget;
        if (onNaturalSize && el.naturalWidth && el.naturalHeight) {
          onNaturalSize(el.naturalWidth, el.naturalHeight);
        }
        onSettled?.(true);
      }}
    />
  );
}
