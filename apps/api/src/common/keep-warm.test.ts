import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hourInZone, inQuietWindow, parseQuietWindow } from './keep-warm';

const EAT = 'Africa/Addis_Ababa';

test('a plain window is parsed and stays half-open', () => {
  assert.deepEqual(parseQuietWindow('3-5'), { start: 3, end: 5 });
  assert.deepEqual(parseQuietWindow(' 23 - 2 '), { start: 23, end: 2 });
  // 00:00-24:00 is every hour, i.e. no window at all.
  assert.equal(parseQuietWindow('0-24'), null);
});

test('malformed or pointless windows disable themselves instead of guessing', () => {
  // An empty value is the documented kill switch.
  assert.equal(parseQuietWindow(''), null);
  assert.equal(parseQuietWindow(undefined), null);
  // Same start and end would be either "always" or "never" depending on the
  // implementation; refusing is the only safe answer.
  assert.equal(parseQuietWindow('3-3'), null);
  assert.equal(parseQuietWindow('junk'), null);
  assert.equal(parseQuietWindow('24-2'), null);
  assert.equal(parseQuietWindow('3-25'), null);
});

test('the zone conversion is real, not the server clock', () => {
  // 00:30 UTC is 03:30 in Addis Ababa (UTC+3 all year).
  assert.equal(hourInZone(new Date('2026-12-08T00:30:00Z'), EAT), 3);
  assert.equal(hourInZone(new Date('2026-12-08T21:30:00Z'), EAT), 0);
  assert.throws(() => hourInZone(new Date(), 'Mars/Olympus_Mons'), RangeError);
});

test('03:00-05:00 EAT is quiet exactly between those two instants', () => {
  const window = { start: 3, end: 5 };
  const at = (iso: string) => inQuietWindow(new Date(iso), window, EAT);

  assert.equal(at('2026-12-07T23:59:00Z'), false); // 02:59 EAT
  assert.equal(at('2026-12-08T00:00:00Z'), true); // 03:00 EAT
  assert.equal(at('2026-12-08T00:30:00Z'), true); // 03:30 EAT
  assert.equal(at('2026-12-08T01:59:00Z'), true); // 04:59 EAT
  assert.equal(at('2026-12-08T02:00:00Z'), false); // 05:00 EAT, awake again
});

test('a window that crosses midnight wraps the other way', () => {
  const window = { start: 23, end: 2 };
  const at = (iso: string) => inQuietWindow(new Date(iso), window, EAT);

  assert.equal(at('2026-12-08T19:59:00Z'), false); // 22:59 EAT
  assert.equal(at('2026-12-08T20:00:00Z'), true); // 23:00 EAT
  assert.equal(at('2026-12-08T22:30:00Z'), true); // 01:30 EAT
  assert.equal(at('2026-12-08T23:00:00Z'), false); // 02:00 EAT
});
