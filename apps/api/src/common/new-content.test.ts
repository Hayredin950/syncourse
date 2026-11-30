import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEW_CONTENT_WINDOW_MS, isNewContent } from './new-content';

const DAY = 24 * 60 * 60 * 1000;

test('the window is one week', () => {
  assert.equal(NEW_CONTENT_WINDOW_MS, 7 * DAY);
});

test('content published inside the week is new', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  assert.equal(isNewContent(new Date('2026-11-30T11:59:00Z'), now), true);
  assert.equal(isNewContent(new Date(now.getTime() - 6 * DAY), now), true);
});

test('content older than the week is not new', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  assert.equal(isNewContent(new Date(now.getTime() - 7 * DAY), now), false);
  assert.equal(isNewContent(new Date(now.getTime() - 8 * DAY), now), false);
});

test('a missing or unparseable date is never new', () => {
  assert.equal(isNewContent(null), false);
  assert.equal(isNewContent(undefined), false);
  assert.equal(isNewContent('not-a-date'), false);
});

test('ISO strings from the API work the same as Date objects', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  assert.equal(isNewContent('2026-11-30T00:00:00Z', now), true);
  assert.equal(isNewContent('2026-11-20T00:00:00Z', now), false);
});
