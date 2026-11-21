"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import AssistantChat from "@/components/AssistantChat";
import { onAssistantOpen, type AssistantOpenDetail } from "@/lib/assistantDock";
import styles from "./AssistantDock.module.css";

const SIZE_KEY = "syncourse.assistant.dock.v1";
const DEFAULT_SIZE = { width: 432, height: 660 };
const MIN_WIDTH = 340;
const MAX_WIDTH = 760;
const MIN_HEIGHT = 420;

interface DockSize {
  width: number;
  height: number;
}

function readSize(): DockSize {
  try {
    const raw = localStorage.getItem(SIZE_KEY);
    if (!raw) return DEFAULT_SIZE;
    const parsed = JSON.parse(raw) as Partial<DockSize>;
    if (typeof parsed.width !== "number" || typeof parsed.height !== "number") return DEFAULT_SIZE;
    return {
      width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed.width)),
      height: Math.max(MIN_HEIGHT, parsed.height),
    };
  } catch {
    return DEFAULT_SIZE;
  }
}

/**
 * The site-wide assistant panel.
 *
 * It is mounted once by the shell and never unmounts between routes, so a
 * conversation survives navigation without a second copy of the assistant
 * logic. Pages open it with `openAssistant()`; the thread itself lives in the
 * same session storage as `/assistant`, so starting here and continuing there
 * is one conversation.
 *
 * The panel is deliberately non-modal: reading the page underneath while the
 * assistant is open is the point. Escape closes it, the corner resizes it, and
 * on a phone it becomes a full-height sheet above the tab bar.
 */
export default function AssistantDock() {
  const [open, setOpen] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [detail, setDetail] = useState<AssistantOpenDetail>({});
  const [expanded, setExpanded] = useState(false);
  const [size, setSize] = useState<DockSize>(DEFAULT_SIZE);
  const [resizing, setResizing] = useState(false);

  const panel = useRef<HTMLDivElement | null>(null);
  const launcher = useRef<HTMLButtonElement | null>(null);
  const drag = useRef<{ x: number; y: number; width: number; height: number } | null>(null);

  useEffect(() => setSize(readSize()), []);

  const close = useCallback(() => {
    setOpen(false);
    // The launcher may not exist while another route is mid-transition, so
    // restore focus on the next frame and only if it is still mounted.
    requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
  }, []);

  const show = useCallback((next: AssistantOpenDetail) => {
    setDetail(next);
    setNonce((n) => n + 1);
    setOpen(true);
  }, []);

  // Pages do not import the dock; they announce what they want opened.
  useEffect(() => onAssistantOpen(show), [show]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A dialog opened from inside the panel (a menu, a confirmation) owns
      // Escape first; it stops propagation in the capture phase.
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);

  // Do not let a window resize leave the panel wider or taller than the screen.
  useEffect(() => {
    if (!open) return;
    const onResize = () => {
      setSize((current) => ({
        width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, current.width), Math.max(MIN_WIDTH, window.innerWidth - 44)),
        height: Math.min(current.height, Math.max(MIN_HEIGHT, window.innerHeight - 44)),
      }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (expanded || window.innerWidth < 900) return;
    event.preventDefault();
    drag.current = { x: event.clientX, y: event.clientY, ...size };
    setResizing(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (!start) return;
    const width = Math.min(
      MAX_WIDTH,
      Math.max(MIN_WIDTH, start.width + (start.x - event.clientX)),
      Math.max(MIN_WIDTH, window.innerWidth - 44),
    );
    const height = Math.max(MIN_HEIGHT, Math.min(window.innerHeight - 44, start.height + (start.y - event.clientY)));
    setSize({ width, height });
  };

  const endDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setResizing(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    try {
      localStorage.setItem(SIZE_KEY, JSON.stringify(size));
    } catch {
      // A remembered size is a convenience, not a requirement.
    }
  };

  return (
    <>
      {!open && (
        <button
          ref={launcher}
          type="button"
          data-assistant-launcher
          className={styles.launcher}
          aria-label="Open the study assistant panel"
          title="Ask the study assistant"
          aria-expanded={false}
          aria-controls="assistant-dock"
          onClick={() => show({})}
        >
          <Sparkles size={19} strokeWidth={1.9} />
          <span className={styles.label}>Ask</span>
        </button>
      )}

      {open && (
        <div
          id="assistant-dock"
          ref={panel}
          className={`${styles.panel} ${expanded ? styles.panelExpanded : ""} ${resizing ? styles.resizing : ""}`}
          role="dialog"
          aria-label="Study assistant"
          style={
            expanded
              ? undefined
              : ({ "--dock-w": `${size.width}px`, "--dock-h": `${size.height}px` } as React.CSSProperties)
          }
        >
          <button
            type="button"
            className={styles.resize}
            aria-label="Resize assistant"
            title="Drag to resize"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          />
          <AssistantChat
            key={nonce}
            variant="dock"
            initialCourseSlug={detail.courseSlug}
            initialCourseTitle={detail.courseTitle}
            initialQuestion={detail.question}
            onClose={close}
            onToggleExpand={() => setExpanded((value) => !value)}
            expanded={expanded}
          />
        </div>
      )}
    </>
  );
}
