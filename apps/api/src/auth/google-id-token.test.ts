import { test } from 'node:test';
import assert from 'node:assert/strict';
import { googleProfileFromClaims } from './google-id-token';

const CLIENT = '123.apps.googleusercontent.com';
const NOW = 1_800_000_000_000; // fixed clock, in ms

function claims(overrides: Record<string, unknown> = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT,
    sub: 'google-user-1',
    email: 'Reader@Example.com',
    email_verified: 'true',
    name: 'Reader',
    picture: 'https://example.com/a.png',
    exp: String(NOW / 1000 + 600),
    ...overrides,
  };
}

test('accepts a fresh token minted for this client', () => {
  const profile = googleProfileFromClaims(claims(), CLIENT, NOW);
  assert.ok(profile);
  assert.equal(profile?.sub, 'google-user-1');
  assert.equal(profile?.email, 'reader@example.com');
  assert.equal(profile?.email_verified, true);
});

test('rejects an expired token', () => {
  assert.equal(
    googleProfileFromClaims(claims({ exp: String(NOW / 1000 - 1) }), CLIENT, NOW),
    null,
  );
  assert.equal(googleProfileFromClaims(claims({ exp: 'not-a-number' }), CLIENT, NOW), null);
});

test('rejects another app’s audience and a foreign issuer', () => {
  assert.equal(
    googleProfileFromClaims(claims({ aud: '999.apps.googleusercontent.com' }), CLIENT, NOW),
    null,
  );
  assert.equal(
    googleProfileFromClaims(claims({ iss: 'https://evil.example' }), CLIENT, NOW),
    null,
  );
  assert.equal(googleProfileFromClaims(claims(), '', NOW), null);
});

test('keeps a false email_verified false and refuses a token with no email', () => {
  const unverified = googleProfileFromClaims(claims({ email_verified: false }), CLIENT, NOW);
  assert.equal(unverified?.email_verified, false);
  assert.equal(googleProfileFromClaims(claims({ email: '' }), CLIENT, NOW), null);
});
