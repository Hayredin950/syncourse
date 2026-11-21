/**
 * The assistant dock is mounted once by the shell and opened from anywhere.
 *
 * Pages cannot import the dock directly without pulling it into every route's
 * bundle, and they should not have to know whether it is available. They send
 * this event instead; the shell owns the panel.
 */
export interface AssistantOpenDetail {
  /** Scope the answers to one course. `null` explicitly clears an old scope. */
  courseSlug?: string | null;
  /** Shown in the dock header so the scope reads as a course, not a slug. */
  courseTitle?: string | null;
  /** Ask this immediately after opening. */
  question?: string;
}

export const ASSISTANT_OPEN_EVENT = "syncourse:assistant-open";

export function openAssistant(detail: AssistantOpenDetail = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<AssistantOpenDetail>(ASSISTANT_OPEN_EVENT, { detail }));
}

export function onAssistantOpen(handler: (detail: AssistantOpenDetail) => void) {
  if (typeof window === "undefined") return () => undefined;
  const listener = (event: Event) => {
    handler((event as CustomEvent<AssistantOpenDetail>).detail ?? {});
  };
  window.addEventListener(ASSISTANT_OPEN_EVENT, listener);
  return () => window.removeEventListener(ASSISTANT_OPEN_EVENT, listener);
}
