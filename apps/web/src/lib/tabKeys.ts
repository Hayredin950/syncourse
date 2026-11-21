import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * Arrow-key behaviour for a `role="tablist"` built from buttons.
 *
 * The tab pattern expects one tab in the page's tab order and the arrow keys to
 * move between the rest. Without this, every filter in a tablist is a separate
 * tab stop, and the arrow keys do nothing — the visual says "tabs", the
 * keyboard says "a row of buttons". Callers pair this with
 * `tabIndex={active ? 0 : -1}` on each tab.
 */
export function tabKeyDown<T extends string>(
  values: readonly T[],
  current: T,
  select: (next: T) => void,
) {
  return (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (values.length === 0) return;
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();

    const index = Math.max(0, values.indexOf(current));
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? values.length - 1
          : event.key === "ArrowRight"
            ? (index + 1) % values.length
            : (index - 1 + values.length) % values.length;

    select(values[nextIndex]);
    const list = event.currentTarget.closest('[role="tablist"]');
    // Wait for the new `tabIndex` to be rendered before moving focus, otherwise
    // the browser can drop focus on the button that just became untabbable.
    requestAnimationFrame(() => {
      const tabs = list?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      tabs?.[nextIndex]?.focus();
    });
  };
}
