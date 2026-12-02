import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botLinkHref, parseTelegramLink, pendingGateLinks, prepareBotLink } from './bot-links';

test('reads public t.me links and @usernames', () => {
  assert.deepEqual(parseTelegramLink('@syncourse1'), {
    url: 'https://t.me/syncourse1',
    chatRef: '@syncourse1',
  });
  assert.deepEqual(parseTelegramLink('t.me/syncourse1'), {
    url: 'https://t.me/syncourse1',
    chatRef: '@syncourse1',
  });
  assert.deepEqual(parseTelegramLink('https://telegram.me/syncourse1?start=x'), {
    url: 'https://t.me/syncourse1',
    chatRef: '@syncourse1',
  });
  assert.deepEqual(parseTelegramLink('tg://resolve?domain=syncourse1'), {
    url: 'https://t.me/syncourse1',
    chatRef: '@syncourse1',
  });
});

test('a private invite is a link but not a checkable chat', () => {
  assert.deepEqual(parseTelegramLink('https://t.me/+AbCdEfGh'), {
    url: 'https://t.me/+AbCdEfGh',
    chatRef: null,
  });
  const prepared = prepareBotLink({
    label: 'Private group',
    url: 'https://t.me/+AbCdEfGh',
    kind: 'telegram',
    requireJoin: true,
  });
  assert.ok('error' in prepared);
});

test('internal links are expanded against the site', () => {
  assert.equal(
    botLinkHref({ url: '/premium', kind: 'internal' }, 'https://syncourse.pages.dev/'),
    'https://syncourse.pages.dev/premium',
  );
  assert.equal(
    botLinkHref({ url: 'https://example.com/a', kind: 'external' }, 'https://syncourse.pages.dev'),
    'https://example.com/a',
  );
});

test('prepareBotLink keeps price-independent shape and rejects bad input', () => {
  const ok = prepareBotLink({
    label: 'Join our channel',
    url: '@syncourse1',
    kind: 'telegram',
    action: 'join',
    requireJoin: true,
  });
  assert.ok('value' in ok);
  if ('value' in ok) {
    assert.equal(ok.value.chatRef, '@syncourse1');
    assert.equal(ok.value.requireJoin, true);
    assert.equal(ok.value.kind, 'telegram');
  }

  assert.ok('error' in prepareBotLink({ label: '', url: '@syncourse1' }));
  assert.ok('error' in prepareBotLink({ label: 'x', url: '/premium', kind: 'telegram' }));
  assert.ok('error' in prepareBotLink({ label: 'x', url: 'notaurl', kind: 'internal' }));
  assert.ok(
    'error' in prepareBotLink({ label: 'x', url: '/premium', kind: 'internal', requireJoin: true }),
  );
});

test('the join gate only asks for chats the reader is not in', () => {
  const checks = [
    { link: { label: 'Join our channel' }, joined: true },
    { link: { label: 'Join our group' }, joined: false },
    { link: { label: 'Join the archive' }, joined: null },
  ];
  assert.deepEqual(pendingGateLinks(checks), [
    { label: 'Join our group' },
    { label: 'Join the archive' },
  ]);
  // A confirmed member gets no button at all.
  assert.deepEqual(
    pendingGateLinks([{ link: { label: 'Join our channel' }, joined: true }]),
    [],
  );
  // An unverifiable check stays visible so an API outage cannot hide the link.
  assert.equal(pendingGateLinks([{ link: { label: 'Join our group' }, joined: null }]).length, 1);
});
