import assert from 'node:assert/strict';
import test from 'node:test';
import { filterVisibleCategories, type CategoryVisibilityRow } from './category-visibility';

function row(id: string, parentId: string | null = null, visible = true): CategoryVisibilityRow {
  return { id, parentId, visible };
}

test('a visible shelf is kept', () => {
  assert.deepEqual(filterVisibleCategories([row('a')], false).map((r) => r.id), ['a']);
});

test('a hidden shelf is dropped for readers', () => {
  assert.deepEqual(filterVisibleCategories([row('a', null, false)], false), []);
});

test('staff see hidden shelves so they can author them', () => {
  const rows = [row('a', null, false), row('b', 'a', false)];
  assert.deepEqual(filterVisibleCategories(rows, true).map((r) => r.id), ['a', 'b']);
});

test('hiding a root hides its whole subtree', () => {
  const rows = [
    row('ethiopian', null, false),
    row('freshman', 'ethiopian', true),
    row('year1', 'freshman', true),
    row('programming', null, true),
  ];
  assert.deepEqual(filterVisibleCategories(rows, false).map((r) => r.id), ['programming']);
});

test('a visible child under a hidden parent stays hidden', () => {
  const rows = [row('books', null, false), row('poetry', 'books', true)];
  assert.deepEqual(filterVisibleCategories(rows, false), []);
});

test('a child whose parent is absent is judged on its own flag', () => {
  // The list can be a partial slice (a single category page); a missing parent
  // must not be treated as hidden, or every partial fetch would empty out.
  assert.deepEqual(filterVisibleCategories([row('orphan', 'missing')], false).map((r) => r.id), ['orphan']);
  assert.deepEqual(filterVisibleCategories([row('orphan', 'missing', false)], false), []);
});

test('a parent cycle does not loop forever', () => {
  const rows = [row('a', 'b'), row('b', 'a')];
  assert.deepEqual(filterVisibleCategories(rows, false).map((r) => r.id), ['a', 'b']);
});
