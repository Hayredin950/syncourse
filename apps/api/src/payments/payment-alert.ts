/**
 * The message the owner receives when a payment settles.
 *
 * Kept as a pure function so the money details can be checked without a
 * database or a bot: a wrong amount or an unescaped payer name in an
 * operations alert is how people stop trusting the alert.
 */

export interface PaymentAlert {
  kind: 'subscription' | 'course';
  amount: number;
  currency?: string | null;
  /** Display name, e.g. "3 Months". */
  planName?: string | null;
  courseTitle?: string | null;
  /** CourseOrder.kind: "course" or "extra_download". */
  orderKind?: string | null;
  /** Gateway rail code, e.g. "cbe", "telebirr", "mpesa". */
  rail?: string | null;
  payerName?: string | null;
  reference?: string | null;
  paymentNumber?: string | null;
  /** Who received the entitlement, e.g. the account email. */
  account?: string | null;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function railLabel(rail: string): string {
  const key = rail.trim().toLowerCase();
  if (key === 'cbe') return 'CBE';
  if (key === 'telebirr') return 'Telebirr';
  if (key === 'mpesa' || key === 'm-pesa') return 'M-Pesa';
  if (key === 'bank') return 'Bank transfer';
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function shortReference(reference: string): string {
  return reference.length <= 80 ? reference : `${reference.slice(0, 77)}…`;
}

function money(amount: number, currency: string): string {
  const value = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount);
  return `${value} ${currency}`;
}

export function buildPaymentAlert(alert: PaymentAlert): string {
  const currency = (alert.currency || 'ETB').trim().toUpperCase();
  const heading =
    alert.kind === 'course'
      ? alert.orderKind === 'extra_download'
        ? '💳 Extra download verified'
        : '💳 Course payment verified'
      : '💳 Payment verified';

  const lines = [`<b>${heading}</b>`];
  if (alert.kind === 'course') {
    lines.push(`Course: ${escapeHtml(alert.courseTitle || 'Unknown course')}`);
  } else {
    lines.push(`Plan: ${escapeHtml(alert.planName || 'Unknown plan')}`);
  }
  lines.push(`Amount: <b>${escapeHtml(money(alert.amount, currency))}</b>`);
  if (alert.rail) lines.push(`Rail: ${escapeHtml(railLabel(alert.rail))}`);
  if (alert.payerName) lines.push(`Payer: ${escapeHtml(alert.payerName)}`);
  if (alert.account) lines.push(`Account: ${escapeHtml(alert.account)}`);
  if (alert.reference) {
    lines.push(`Reference: <code>${escapeHtml(shortReference(alert.reference))}</code>`);
  }
  if (alert.paymentNumber) {
    lines.push(`Payment: <code>${escapeHtml(alert.paymentNumber)}</code>`);
  }
  return lines.join('\n');
}
