import type { CSSProperties } from "react";
import { Rocket } from "lucide-react";

/**
 * The "New" marks.
 *
 * Every style here is inline instead of living in the shared stylesheet on
 * purpose: Pages serves `/_next/static/chunks/*.css` as `immutable` for a year
 * and the CSS chunk keeps the same filename across builds, so returning readers
 * can hold the old rules indefinitely. Inline styles travel inside the
 * content-hashed JS chunk and always arrive with the component.
 *
 * The palette is the same on every surface — electric blue fading into deep
 * violet, white type, a rocket, a glossy top edge and a soft glow — so "New"
 * reads as one thing across cards, tiles and detail pages.
 */

const RIBBON_BACKGROUND =
  "linear-gradient(180deg, rgba(255,255,255,.38) 0%, rgba(255,255,255,.06) 45%, rgba(255,255,255,0) 100%), linear-gradient(90deg, #1d4ed8 0%, #4f46e5 42%, #7c3aed 70%, #3b0a8f 100%)";

const PILL_BACKGROUND =
  "linear-gradient(180deg, rgba(255,255,255,.34) 0%, rgba(255,255,255,.04) 55%, rgba(255,255,255,0) 100%), linear-gradient(90deg, #1d4ed8 0%, #5b3df5 55%, #3b0a8f 100%)";

/** The diagonal corner ribbon for portrait course covers. */
export function NewRibbon() {
  return (
    <div
      aria-label="Published in the last 7 days"
      title="Published in the last 7 days"
      className="pointer-events-none absolute left-0 top-0 z-[12] h-24 w-24 overflow-hidden"
    >
      <div
        style={{
          position: "absolute",
          left: -52,
          top: 16,
          width: 180,
          transform: "rotate(-45deg)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          padding: "5px 0 6px",
          background: RIBBON_BACKGROUND,
          borderTop: "1px solid rgba(255,255,255,.55)",
          borderBottom: "1px solid rgba(255,255,255,.22)",
          boxShadow:
            "0 0 16px rgba(99,102,241,.7), 0 5px 12px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.45)",
          color: "#fff",
          fontFamily: "var(--app-font-mono, monospace)",
          fontSize: 11,
          fontWeight: 900,
          letterSpacing: ".12em",
          textTransform: "uppercase",
          textShadow: "0 1px 3px rgba(0,0,0,.6)",
        }}
      >
        <Rocket size={12} strokeWidth={2.6} aria-hidden />
        New
      </div>
    </div>
  );
}

/** The inline tag for detail-page kickers and eyebrows. */
export function NewTag({ style }: { style?: CSSProperties }) {
  return (
    <span
      title="Published in the last 7 days"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        verticalAlign: "middle",
        padding: "3px 9px",
        borderRadius: 999,
        background: PILL_BACKGROUND,
        borderTop: "1px solid rgba(255,255,255,.5)",
        color: "#fff",
        fontFamily: "var(--app-font-mono, monospace)",
        fontSize: 10,
        fontWeight: 900,
        letterSpacing: ".08em",
        textTransform: "uppercase",
        textShadow: "0 1px 2px rgba(0,0,0,.5)",
        boxShadow:
          "0 0 12px rgba(99,102,241,.55), 0 2px 8px rgba(0,0,0,.4), inset 0 1px 0 rgba(255,255,255,.35)",
        ...style,
      }}
    >
      <Rocket size={9} strokeWidth={2.6} aria-hidden />
      New
    </span>
  );
}

/** The compact pill for resource tiles and their lead card. */
export function NewPill({ className = "" }: { className?: string }) {
  return (
    <span
      className={className}
      title="Published in the last 7 days"
      style={{
        position: "absolute",
        top: "auto",
        bottom: 9,
        left: 9,
        zIndex: 2,
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "4px 9px",
        borderRadius: 999,
        background: PILL_BACKGROUND,
        borderTop: "1px solid rgba(255,255,255,.5)",
        color: "#fff",
        fontFamily: "var(--app-font-mono, monospace)",
        fontSize: 10,
        fontWeight: 900,
        letterSpacing: ".08em",
        textTransform: "uppercase",
        textShadow: "0 1px 2px rgba(0,0,0,.5)",
        boxShadow:
          "0 0 12px rgba(99,102,241,.55), 0 2px 8px rgba(0,0,0,.4), inset 0 1px 0 rgba(255,255,255,.35)",
      }}
    >
      <Rocket size={9} strokeWidth={2.6} aria-hidden />
      New
    </span>
  );
}
