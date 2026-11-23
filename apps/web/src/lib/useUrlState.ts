"use client";

import { useCallback, useState } from "react";

/**
 * A small piece of page state that also lives in the query string.
 *
 * The catalogue pages are static exports, so a full router round-trip for a
 * dropdown would be wasted work. `history.replaceState` keeps the URL
 * shareable and reload-safe without asking the server for the same rows again.
 * An initial value is removed from the URL so a default page stays clean.
 */
export function useUrlState(key: string, initial: string) {
  const [value, setValue] = useState<string>(() => {
    if (typeof window === "undefined") return initial;
    return new URLSearchParams(window.location.search).get(key) ?? initial;
  });

  const set = useCallback(
    (next: string) => {
      setValue(next);
      if (typeof window === "undefined") return;
      const url = new URL(window.location.href);
      if (!next || next === initial) url.searchParams.delete(key);
      else url.searchParams.set(key, next);
      window.history.replaceState(null, "", url.toString());
    },
    [key, initial],
  );

  return [value, set] as const;
}
