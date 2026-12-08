/**
 * Keep-warm quiet window.
 *
 * Render's free plan meters *wall-clock time the instance is running*, not the
 * number of requests. A service that is pinged 24/7 therefore burns the full
 * 750-hour allowance (a 31-day month is 744 h) and leaves almost no room for
 * deploy overlap. Letting it spin down for a couple of low-traffic hours is the
 * only lever that actually lowers the meter — and every pinger must go quiet in
 * the same window, otherwise the first ping brings the instance straight back.
 *
 * The window is expressed in the owner's time zone (default Africa/Addis_Ababa,
 * UTC+3, no daylight saving) and is half-open: `3-5` means 03:00 up to, but not
 * including, 05:00. A range that ends before it starts wraps past midnight
 * (`23-2` = 23:00–02:00).
 */

export interface QuietWindow {
  /** First hour that is quiet, 0–23. */
  start: number;
  /** First hour that is awake again, 0–23. Equal to `start` means disabled. */
  end: number;
}

/**
 * Parse `KEEP_WARM_QUIET_HOURS` (`"3-5"`). Anything malformed disables the
 * window rather than guessing: a wrong window either wastes the allowance (too
 * narrow) or strands the service (too wide), and both are worse than 24/7.
 */
export function parseQuietWindow(spec: string | null | undefined): QuietWindow | null {
  const value = (spec ?? '').trim();
  if (!value) return null;

  const match = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(value);
  if (!match) {
    // eslint-disable-next-line no-console
    console.warn(`KEEP_WARM_QUIET_HOURS="${value}" is not "start-end"; keep-warm stays on`);
    return null;
  }

  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > 23 || end < 0 || end > 24) {
    // eslint-disable-next-line no-console
    console.warn(`KEEP_WARM_QUIET_HOURS="${value}" is out of range 0-24; keep-warm stays on`);
    return null;
  }
  if (start === end % 24) return null;

  // 24 means midnight at the end of the day, which is hour 0 for comparisons.
  return { start, end: end % 24 };
}

/** Hour 0–23 at `now` in `timeZone`. Throws a RangeError for an unknown zone. */
export function hourInZone(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  if (!Number.isFinite(hour)) {
    throw new RangeError(`could not read the hour in ${timeZone}`);
  }
  return hour % 24;
}

/** Whether `now` falls inside the half-open quiet window. */
export function inQuietWindow(now: Date, window: QuietWindow, timeZone: string): boolean {
  const hour = hourInZone(now, timeZone);
  if (window.start < window.end) return hour >= window.start && hour < window.end;
  // Wraps past midnight, e.g. 23-2.
  return hour >= window.start || hour < window.end;
}
