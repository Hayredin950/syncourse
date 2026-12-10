import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, decodeText, stripNul } from './text-extract';

test('stripNul removes 0x00 but keeps real whitespace', () => {
  assert.equal(stripNul('a\u0000b\nc\td'), 'ab\nc\td');
  assert.equal(stripNul('clean'), 'clean');
});

test('decodeText reads UTF-16LE with a BOM', () => {
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello', 'utf16le')]);
  assert.equal(decodeText(buf), 'hello');
});

test('decodeText reads UTF-16BE with a BOM', () => {
  const buf = Buffer.from([0xfe, 0xff, 0x00, 0x68, 0x00, 0x69, 0x00]);
  assert.equal(decodeText(buf), 'hi');
});

test('decodeText falls back to UTF-8 without a BOM', () => {
  assert.equal(decodeText(Buffer.from('héllo', 'utf8')), 'héllo');
});

test('chunkText never emits a NUL, even from a binary-flavoured entry', () => {
  const text = `${'a\u0000'.repeat(2_000)}\n\n${'b\u0000'.repeat(2_000)}`;
  const chunks = chunkText(text);
  assert.ok(chunks.length > 0);
  for (const chunk of chunks) {
    assert.equal(chunk.includes('\u0000'), false);
    assert.ok(chunk.trim().length > 0);
  }
});
