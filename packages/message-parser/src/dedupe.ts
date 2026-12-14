import { sha256Hex } from './hash.ts';
import type { ParseResult } from './parse.ts';

/**
 * Strong transaction identity (TRD §15.2). Only produced when a reference exists,
 * the amount is known, and the event kind is determined. Includes the local date
 * because references are not assumed to be globally unique forever.
 */
export async function computeDedupeKey(userId: string, r: ParseResult, timeZone: string): Promise<string | null> {
  if (!r.reference_hash || !r.event_kind || r.amount_minor === null) return null;
  const day = r.occurred_at
    ? new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(r.occurred_at))
    : 'nodate';
  const acct = r.account_candidates[0]?.last4 ?? '';
  return sha256Hex(['v1', userId, r.institution ?? '', acct, r.reference_hash, r.event_kind, day].join('|'));
}
