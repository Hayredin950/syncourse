import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PaymentsService } from './payments.service';

/**
 * The formatter test proves the text is right; this proves the sender posts
 * that text to every configured owner and nowhere else. `fetch` is replaced so
 * no message leaves the test machine.
 */

const originalFetch = globalThis.fetch;
const originalToken = process.env.TELEGRAM_BOT_TOKEN;
const originalAdmins = process.env.TELEGRAM_ADMIN_IDS;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = originalToken;
  if (originalAdmins === undefined) delete process.env.TELEGRAM_ADMIN_IDS;
  else process.env.TELEGRAM_ADMIN_IDS = originalAdmins;
});

function service(): PaymentsService {
  // The sender touches no dependency; only the logger is constructed.
  return new PaymentsService({} as never, {} as never, {} as never, {} as never, {} as never);
}

test('a settled payment is posted to every owner DM, with HTML and no preview', async () => {
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';
  process.env.TELEGRAM_ADMIN_IDS = '111, 222';

  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return { ok: true, status: 200 } as Response;
  }) as typeof fetch;

  await (service() as any).notifyPaymentVerified({
    kind: 'subscription',
    amount: 539,
    currency: 'ETB',
    planName: '3 Months',
    rail: 'cbe',
    payerName: 'Hayredin',
    reference: 'FT1',
    paymentNumber: 'PAY-1',
    account: 'owner@example.com',
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.body.chat_id),
    ['111', '222'],
  );
  for (const call of calls) {
    assert.equal(call.url, 'https://api.telegram.org/bottest-token/sendMessage');
    assert.equal(call.body.parse_mode, 'HTML');
    assert.equal(call.body.disable_web_page_preview, true);
    assert.match(String(call.body.text), /Amount: <b>539 ETB<\/b>/);
    assert.match(String(call.body.text), /Plan: 3 Months/);
  }
});

test('no token or no owners means no request at all', async () => {
  delete process.env.TELEGRAM_ADMIN_IDS;
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';

  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    return { ok: true, status: 200 } as Response;
  }) as typeof fetch;

  await (service() as any).notifyPaymentVerified({ kind: 'subscription', amount: 199 });
  assert.equal(called, false);
});
