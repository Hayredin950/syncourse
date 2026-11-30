import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasBytes, mbFromBytes } from './file-rules';

test('a small real file never rounds down to zero megabytes', () => {
  // 26.4 KB exercise ZIP: one decimal used to turn this into 0.0 and the
  // 0-byte rule then dropped it from the vault, delivery and channel card.
  assert.equal(mbFromBytes(27_069), 0.026);
  assert.equal(mbFromBytes(1), 0.001);
});

test('an explicit zero stays zero, unknown stays null', () => {
  assert.equal(mbFromBytes(0), 0);
  assert.equal(mbFromBytes(null), null);
  assert.equal(mbFromBytes(undefined), null);
});

test('hasBytes excludes explicit zero but keeps unknown sizes', () => {
  assert.equal(hasBytes({ fileSizeMb: 0 }), false);
  assert.equal(hasBytes({ fileSizeMb: 0.026 }), true);
  assert.equal(hasBytes({ fileSizeMb: null }), true);
});
