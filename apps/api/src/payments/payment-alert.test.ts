import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPaymentAlert, escapeHtml } from './payment-alert';

test('a subscription alert names the plan, the real amount and the rail', () => {
  const text = buildPaymentAlert({
    kind: 'subscription',
    amount: 539,
    currency: 'ETB',
    planName: '3 Months',
    rail: 'cbe',
    payerName: 'Hayredin Mohammed',
    reference: 'FT2612345678',
    paymentNumber: 'PAY-123',
    account: 'owner@example.com',
  });

  assert.match(text, /Payment verified/);
  assert.match(text, /Plan: 3 Months/);
  assert.match(text, /Amount: <b>539 ETB<\/b>/);
  assert.match(text, /Rail: CBE/);
  assert.match(text, /Payer: Hayredin Mohammed/);
  assert.match(text, /Reference: <code>FT2612345678<\/code>/);
  assert.match(text, /Payment: <code>PAY-123<\/code>/);
});

test('a course alert distinguishes a course from an extra download', () => {
  const course = buildPaymentAlert({
    kind: 'course',
    amount: 1200,
    courseTitle: 'Building Construction Extension',
  });
  assert.match(course, /Course payment verified/);
  assert.match(course, /Course: Building Construction Extension/);
  assert.match(course, /Amount: <b>1,200 ETB<\/b>/);

  const extra = buildPaymentAlert({
    kind: 'course',
    amount: 50,
    orderKind: 'extra_download',
    courseTitle: 'AutoCAD',
  });
  assert.match(extra, /Extra download verified/);
});

test('payer text cannot break the Telegram HTML or the receipt link', () => {
  assert.equal(escapeHtml('<b>A & B</b>'), '&lt;b&gt;A &amp; B&lt;/b&gt;');
  const text = buildPaymentAlert({
    kind: 'course',
    amount: 199,
    courseTitle: '<script>x</script>',
    payerName: 'A < B',
    reference: 'https://mbreceipt.cbe.com.et/' + 'x'.repeat(200),
  });
  assert.match(text, /Course: &lt;script&gt;x&lt;\/script&gt;/);
  assert.match(text, /Payer: A &lt; B/);
  // The reference is truncated inside the escaped <code> tag.
  assert.ok(!text.includes('x'.repeat(120)));
});

test('a missing plan or course still produces a usable alert', () => {
  const text = buildPaymentAlert({ kind: 'subscription', amount: 199 });
  assert.match(text, /Plan: Unknown plan/);
  assert.match(text, /Amount: <b>199 ETB<\/b>/);
  assert.ok(!text.includes('Rail:'));
});
