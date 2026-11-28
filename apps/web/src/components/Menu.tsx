"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";

/**
 * The pill dropdown phono.cc uses for "Movie Genre / Documentary" and for every
 * settings selector: a bordered pill that opens a rounded panel under itself.
 *
 * Native `<select>` was doing this job and it is the one control a browser will
 * not let you style — an OS-blue list on a near-black page. This keeps the
 * keyboard contract (`aria-haspopup`, `aria-expanded`, Escape to close) while
 * looking like the rest of the site.
 */
export function Menu({
  value,
  options,
  onChange,
  label,
  prefix,
  align = "left",
  className = "",
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  label?: string;
  /** A quiet caption before the current choice, e.g. "Sort". */
  prefix?: string;
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Opening a listbox puts the keyboard on the current choice, not back at the
  // top. Arrow keys then move between the real buttons.
  useEffect(() => {
    if (!open) return;
    const items = panel.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    const selected = panel.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    (selected ?? items?.[0])?.focus({ preventScroll: true });
  }, [open]);

  const onPanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      if (items.length === 0) return;
      e.preventDefault();
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : e.key === "ArrowDown"
              ? (Math.max(-1, at) + 1) % items.length
              : (at <= 0 ? items.length : at) - 1;
      items[next]?.focus();
    }
  };

  return (
    <div className={`menu ${className}`} ref={ref}>
      <button
        ref={trigger}
        type="button"
        className={`menu-btn ${open ? "open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
      >
        {prefix && <span className="menu-prefix">{prefix}</span>}
        <span>{current?.label ?? label ?? "Select"}</span>
        <ChevronDown className="chev" size={14} strokeWidth={2.2} />
      </button>
      {open && (
        <div
          ref={panel}
          className={`menu-panel ${align === "right" ? "menu-panel--right" : ""}`}
          role="listbox"
          onKeyDown={onPanelKeyDown}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={`menu-item ${o.value === value ? "on" : ""}`}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <span>{o.label}</span>
              {o.value === value && <Check className="tick" size={14} strokeWidth={2.4} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
