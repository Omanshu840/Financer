import type { Kind, Txn } from '../services/types';

export const KIND_LABEL: Record<Kind, string> = { expense: 'Expense', income: 'Income', refund: 'Refund', transfer: 'Transfer' };

export const REASON_LABEL: Record<string, string> = {
  needs_review: 'Needs review',
  multiple_amounts: 'Several amounts in message',
  no_amount: 'No amount found',
  zero_amount: 'Zero amount',
  currency_ambiguous: 'Currency unclear',
  event_kind_unclear: 'Type unclear (credit without context)',
  contradictory_direction: 'Debit and credit both mentioned',
  payment_pending: 'Payment pending, not confirmed',
  payment_state_unknown: 'Payment status unknown',
  order_without_payment_confirmation: 'Order without payment confirmation',
  cred_purpose_unknown: 'Payment to CRED — purpose unknown',
  cashback_needs_review: 'Cashback — refund or income?',
  future_date: 'Date is in the future',
  possible_duplicate: 'Possible duplicate',
  dedupe_conflict: 'Same reference, different amount/type',
  gateway_descriptor: 'Payment gateway, merchant unknown',
  credential_message: 'OTP / credential message (rejected)',
  strong_identity_match: 'Same transaction reference',
  fingerprint_and_time_match: 'Same message received again',
  payment_failed: 'Payment failed',
  promotional: 'Promotional',
  delivery_update: 'Delivery update',
  informational: 'Informational / reminder',
  not_financial: 'Not financial',
};

export const reasonLabel = (r: string | null | undefined) => (r ? REASON_LABEL[r] ?? r.replace(/_/g, ' ') : '');

export function fmtDate(iso: string | null, tz: string, precision?: Txn['date_precision']): string {
  if (!iso) return 'Date unknown';
  const d = new Date(iso);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const yest = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() - 86400e3));
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(d);
  const label = day === today ? 'Today' : day === yest ? 'Yesterday'
    : new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }).format(d);
  if (precision === 'date_only') return label;
  if (precision === 'received_fallback') return `${label}, ${time} (received)`;
  return `${label}, ${time}`;
}

export function dayKey(iso: string | null, tz: string): string {
  if (!iso) return 'Undated';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Local datetime-input value (YYYY-MM-DDTHH:mm) in tz. */
export function toLocalInput(iso: string | null, tz: string): string {
  const d = iso ? new Date(iso) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
