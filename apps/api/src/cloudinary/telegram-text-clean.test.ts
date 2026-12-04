import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CHANNEL_URL } from './channel';
import { redactTelegramTextInString } from './telegram-text-clean';

const CHANNEL = DEFAULT_CHANNEL_URL;

test('foreign Telegram links are replaced with ours', () => {
  const cases = [
    'Watch on https://t.me/machine_learning_courses/1878',
    't.me/OtherChannel',
    'telegram.me/OtherChannel',
    'https://www.t.me/OtherChannel/path?x=1',
    'Join https://t.me/+abc123',
  ];
  for (const input of cases) {
    const { text, replaced } = redactTelegramTextInString(input, CHANNEL);
    assert.match(text, /https:\/\/t\.me\/syncourse1/, input);
    assert.ok(replaced.length > 0, input);
    assert.doesNotMatch(text, /machine_learning_courses|OtherChannel|\+abc123/, input);
  }
});

test('our own links are left alone', () => {
  for (const input of ['https://t.me/syncourse1', 't.me/syncourse1/42', '@syncourse1']) {
    const { text, replaced } = redactTelegramTextInString(input, CHANNEL);
    assert.equal(text, input);
    assert.deepEqual(replaced, []);
  }
});

test('foreign handles are replaced, emails and prose are not', () => {
  const handle = redactTelegramTextInString('Follow @Learn_Solidworks for more', CHANNEL);
  assert.equal(handle.text, 'Follow @syncourse1 for more');

  const email = 'mail me at someone@example.com';
  assert.equal(redactTelegramTextInString(email, CHANNEL).text, email);

  const prose = 'the @ sign is used in decorators';
  assert.equal(redactTelegramTextInString(prose, CHANNEL).text, prose);
});

test('code blocks and decorators are untouched', () => {
  const fenced = 'Use it:\n```python\n@api_view([\'GET\'])\n```\n' + 'then https://t.me/OtherChannel';
  const { text } = redactTelegramTextInString(fenced, CHANNEL);
  assert.match(text, /@api_view\(\['GET'\]\)/);
  assert.match(text, /https:\/\/t\.me\/syncourse1/);
  assert.doesNotMatch(text, /OtherChannel/);

  const inline = 'call `@Override` and visit https://t.me/OtherChannel';
  const cleaned = redactTelegramTextInString(inline, CHANNEL).text;
  assert.match(cleaned, /`@Override`/);
  assert.match(cleaned, /syncourse1/);
});

test('a link-only resource title becomes our channel link', () => {
  const { text } = redactTelegramTextInString('https://t.me/machinelearningcourses/1877', CHANNEL);
  assert.equal(text, 'https://t.me/syncourse1');
});
