import { timingSafeEqual } from 'node:crypto';

/**
 * Compare two secrets without leaking their contents through timing.
 *
 * The cron endpoints used `secret !== expected`, which returns as soon as the
 * first byte differs. That is a (slow) oracle for guessing a shared secret.
 * `timingSafeEqual` needs equal-length buffers, so a length mismatch is folded
 * into the same path by comparing the expected value with itself — the result
 * is still false, and the time spent does not depend on how much of the guess
 * was right.
 *
 * An unset `expected` always fails: a missing secret must disable the route,
 * not accept an empty header.
 */
export function secretsMatch(provided: string | undefined, expected: string | undefined): boolean {
  const wanted = (expected ?? '').trim();
  if (!wanted) return false;
  const given = Buffer.from(provided ?? '');
  const target = Buffer.from(wanted);
  if (given.length !== target.length) {
    timingSafeEqual(target, target);
    return false;
  }
  return timingSafeEqual(given, target);
}
