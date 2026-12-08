import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretsMatch } from './secure-compare';

test('accepts only the exact secret', () => {
  assert.equal(secretsMatch('s3cret', 's3cret'), true);
  assert.equal(secretsMatch('s3cres', 's3cret'), false);
  assert.equal(secretsMatch('s3cre', 's3cret'), false);
  assert.equal(secretsMatch('', 's3cret'), false);
  assert.equal(secretsMatch(undefined, 's3cret'), false);
});

test('an unset secret disables the route instead of accepting an empty header', () => {
  assert.equal(secretsMatch('', ''), false);
  assert.equal(secretsMatch(undefined, undefined), false);
  assert.equal(secretsMatch('anything', ''), false);
});

test('surrounding whitespace in the configured secret is ignored', () => {
  assert.equal(secretsMatch('abc', ' abc \n'), true);
});
