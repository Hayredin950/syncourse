import assert from 'node:assert/strict';
import test from 'node:test';
import { RESOURCE_GROUPS, groupTypes } from './resources.service';

/**
 * The library index filters by group server-side, so these mappings decide what
 * a reader sees. A type drifting into two groups would show the same document
 * twice under different shelves; a type in none would make it unreachable from
 * the tabs.
 */
test('every resource type belongs to exactly one group', () => {
  const all = Object.values(RESOURCE_GROUPS).flat();
  assert.equal(new Set(all).size, all.length, 'a type appears in more than one group');
  assert.deepEqual(
    [...all].sort(),
    ['book', 'cheat-sheet', 'exam', 'lecture-notes', 'mid', 'note', 'notes', 'roadmap', 'slides', 'test'].sort(),
  );
});

test('known groups resolve to their types', () => {
  assert.deepEqual(groupTypes('books'), ['book']);
  assert.deepEqual(groupTypes('exams'), ['test', 'mid', 'exam']);
  assert.deepEqual(groupTypes('reference'), ['cheat-sheet', 'roadmap', 'note']);
  assert.deepEqual(groupTypes('coursework'), ['notes', 'lecture-notes', 'slides']);
});

test('unknown or missing groups are ignored, not treated as empty shelves', () => {
  assert.equal(groupTypes(undefined), null);
  assert.equal(groupTypes(''), null);
  assert.equal(groupTypes('everything'), null);
  // A prototype key must not leak a function into the Prisma filter.
  assert.equal(groupTypes('toString'), null);
});
