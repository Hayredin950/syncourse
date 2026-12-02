import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COURSE_ACCESS_DAYS,
  COURSE_PRICES,
  EXTRA_DOWNLOAD_CAP,
  EXTRA_DOWNLOAD_ETB,
  MEMBER_DISCOUNTS,
  MEMBER_PURCHASE_CAP,
  SUBSCRIPTION_DOWNLOAD_CAP,
  courseTierFromShape,
  extraDownloadExhausted,
  extraDownloadOffered,
  includedDownloads,
  memberDiscountPct,
  memberPriceEtb,
  memberPurchaseExhausted,
} from './course-pricing';

/**
 * The comparison table promises these numbers, and the checkout enforces them.
 * These checks keep the two halves from drifting apart: a cap that changes here
 * changes the screen and the refused order together.
 */
test('member discounts run 10/15/20 and unknown plans get none', () => {
  assert.equal(memberDiscountPct('1m'), 10);
  assert.equal(memberDiscountPct('3m'), 15);
  assert.equal(memberDiscountPct('6m'), 20);
  assert.equal(memberDiscountPct('unknown'), 0);
  assert.equal(memberDiscountPct(null), 0);
  assert.deepEqual(MEMBER_DISCOUNTS, { '1m': 10, '3m': 15, '6m': 20 });
});

test('member prices are rounded whole birr and never negative', () => {
  assert.equal(memberPriceEtb(149, 10), 134);
  assert.equal(memberPriceEtb(149, 15), 127);
  assert.equal(memberPriceEtb(149, 20), 119);
  // A small course at the six-month discount is 79 ETB — cheaper than a rental.
  assert.equal(memberPriceEtb(99, 20), 79);
  assert.equal(memberPriceEtb(0, 20), 0);
  assert.equal(memberPriceEtb(149, 500), 0);
});

test('the 99 ETB rental is not offered on a small course', () => {
  assert.equal(extraDownloadOffered('small'), false);
  assert.equal(extraDownloadOffered('normal'), true);
  assert.equal(extraDownloadOffered('big'), true);
  // The reason it is hidden must stay true for the cheapest small course.
  assert.ok(memberPriceEtb(COURSE_PRICES.founding.small, 20) < EXTRA_DOWNLOAD_ETB);
});

test('included downloads are whole monthly allowances', () => {
  assert.equal(includedDownloads(30), SUBSCRIPTION_DOWNLOAD_CAP);
  assert.equal(includedDownloads(90), SUBSCRIPTION_DOWNLOAD_CAP * 3);
  assert.equal(includedDownloads(180), SUBSCRIPTION_DOWNLOAD_CAP * 6);
  // 182 days is the shipped six-month pass, still six allowances.
  assert.equal(includedDownloads(182), SUBSCRIPTION_DOWNLOAD_CAP * 6);
  assert.equal(includedDownloads(7), 0);
});

test('both 30-day caps refuse the order at the limit', () => {
  assert.equal(memberPurchaseExhausted(MEMBER_PURCHASE_CAP - 1), false);
  assert.equal(memberPurchaseExhausted(MEMBER_PURCHASE_CAP), true);
  assert.equal(extraDownloadExhausted(EXTRA_DOWNLOAD_CAP - 1), false);
  assert.equal(extraDownloadExhausted(EXTRA_DOWNLOAD_CAP), true);
});

test('the tier rule follows the approved bands', () => {
  assert.equal(courseTierFromShape({ moduleCount: 2, totalMb: 200 }), 'small');
  assert.equal(courseTierFromShape({ moduleCount: 0, totalMb: 9000 }), 'big');
  assert.equal(courseTierFromShape({ moduleCount: 30, totalMb: 200 }), 'big');
  assert.equal(courseTierFromShape({ moduleCount: 10, totalMb: 200 }), 'normal');
  // A course bought on its own keeps the documented 180 days.
  assert.equal(COURSE_ACCESS_DAYS, 180);
});
