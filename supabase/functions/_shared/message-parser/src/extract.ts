import { majorToMinor } from '../../domain/src/money.ts';
import { zonedWallTimeToUtc } from '../../domain/src/periods.ts';

export interface AmountCandidate {
  minor: bigint;
  currency: string;
  index: number;
  /** Text before the amount (lowercased, ~30 chars) used for role detection */
  context: string;
  role: 'transaction' | 'balance' | 'limit' | 'other';
}

const CURRENCY_TOKEN: Record<string, string> = {
  'rs': 'INR', 'rs.': 'INR', 'inr': 'INR', '₹': 'INR', 'usd': 'USD', '$': 'USD', 'eur': 'EUR', '€': 'EUR',
};

// Currency-prefixed: "Rs.1,299.00", "INR 45", "₹ 120.5"
const PREFIXED_RE = /(?<![A-Za-z])(Rs\.?|INR|₹|USD|\$|EUR|€)\s?(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d,])/gi;
// Suffix form: "1,299.00 INR"
const SUFFIXED_RE = /(?<![\w.])(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s?(INR|Rs\.?|USD|EUR)\b/gi;

export function extractAmounts(text: string): AmountCandidate[] {
  const found: AmountCandidate[] = [];
  const seen = new Set<number>();
  const push = (rawCur: string, rawAmt: string, index: number) => {
    if (seen.has(index)) return;
    const currency = CURRENCY_TOKEN[rawCur.toLowerCase()] ?? 'INR';
    const minor = majorToMinor(rawAmt, currency);
    if (minor === null) return;
    seen.add(index);
    const context = text.slice(Math.max(0, index - 32), index).toLowerCase();
    found.push({ minor, currency, index, context, role: roleFor(context) });
  };
  for (const m of text.matchAll(PREFIXED_RE)) push(m[1]!, m[2]!, m.index!);
  for (const m of text.matchAll(SUFFIXED_RE)) push(m[2]!, m[1]!, m.index!);
  return found.sort((a, b) => a.index - b.index);
}

function roleFor(context: string): AmountCandidate['role'] {
  const near = context.slice(-24);
  if (/\b(bal(ance)?|avl|available)\b[^.]*$/.test(near)) return 'balance';
  if (/\blimit\b[^.]*$/.test(near)) return 'limit';
  if (/\b(min(imum)?\s+(amount\s+)?due|total\s+(amount\s+)?due|outstanding)\b[^.]*$/.test(near)) return 'other';
  return 'transaction';
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

export interface ExtractedDate {
  occurredAt: Date;
  precision: 'exact' | 'date_only';
}

function year4(y: string): number {
  const n = Number(y);
  return y.length === 2 ? 2000 + n : n;
}

/**
 * Extract the transaction date (and time if present) from message text.
 * Interprets wall-clock values in `timeZone`. Returns null if absent/ambiguous.
 */
export function extractDate(text: string, timeZone: string): ExtractedDate | null {
  const patterns: Array<{ re: RegExp; parts: (m: RegExpExecArray) => [number, number, number] | null }> = [
    // 2026-03-01
    { re: /\b(20\d{2})-(\d{2})-(\d{2})\b/, parts: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
    // 01-03-26, 01/03/2026, 01.03.2026  (Indian DD-MM-YY)
    { re: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/, parts: (m) => [year4(m[3]!), Number(m[2]), Number(m[1])] },
    // 01-Mar-26, 01 Mar 2026, 01Mar26
    {
      re: /\b(\d{1,2})[-\s]?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*[-\s,]?\s?(\d{2}|\d{4})\b/i,
      parts: (m) => [year4(m[3]!), MONTHS[m[2]!.toLowerCase().slice(0, 3)]!, Number(m[1])],
    },
  ];
  for (const { re, parts } of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const p = parts(m);
    if (!p) continue;
    const [y, mo, d] = p;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
    // Validate actual calendar date.
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCMonth() !== mo - 1) return null;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 16);
    const t = /^\s*(?:,|at)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i.exec(after);
    if (t) {
      let h = Number(t[1]);
      const min = Number(t[2]);
      const s = Number(t[3] ?? 0);
      if (t[4]) {
        const pm = t[4].toUpperCase() === 'PM';
        if (h === 12) h = pm ? 12 : 0;
        else if (pm) h += 12;
      }
      if (h < 24 && min < 60 && s < 60) {
        return { occurredAt: zonedWallTimeToUtc(y, mo, d, timeZone, h, min, s), precision: 'exact' };
      }
    }
    return { occurredAt: zonedWallTimeToUtc(y, mo, d, timeZone), precision: 'date_only' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Account / reference / merchant
// ---------------------------------------------------------------------------

export interface AccountCandidate {
  type: 'bank' | 'credit_card' | 'unknown';
  last4: string;
}

export function extractAccounts(text: string): AccountCandidate[] {
  const out: AccountCandidate[] = [];
  // Banks mask to the last 3 or 4 digits ("A/c XX1234", "Acc XX123").
  const re = /\b(credit\s+card|debit\s+card|card|a\/c|acct|acc|account|ac)\b(?:\s+(?:no\.?|number|ending(?:\s+with)?))?\s*(?:[Xx*]+\s?|\.{2,})?(\d{3,4})\b/gi;
  for (const m of text.matchAll(re)) {
    const label = m[1]!.toLowerCase();
    const type = label.includes('credit') ? 'credit_card' : label.includes('card') ? 'unknown' : 'bank';
    if (!out.some((a) => a.last4 === m[2])) out.push({ type, last4: m[2]! });
  }
  // Masked tokens left by sanitizer, e.g. "XX1234"
  for (const m of text.matchAll(/\bXX(\d{3,4})\b/g)) {
    if (!out.some((a) => a.last4 === m[1])) out.push({ type: 'unknown', last4: m[1]! });
  }
  return out;
}

export function extractReference(text: string): string | null {
  const m =
    /\b(?:UPI\s*Ref(?:erence)?(?:\s*No\.?)?|Ref(?:erence)?\s*(?:No|Number|#|ID)?\.?|RRN|Txn\s*(?:ID|No\.?)|Transaction\s*(?:ID|No\.?)|IMPS\s*Ref)\s*[:.\-]?\s*([A-Za-z0-9]{6,30})\b/i.exec(text);
  return m ? m[1]!.toUpperCase() : null;
}

/** Card-network / gateway prefixes on POS descriptors, e.g. "VIN*Eas Hunge", "PYU*Swiggy". */
const DESCRIPTOR_PREFIX = /^[A-Z]{2,5}\*\s*/;
/** Phrases that describe *your* account or bank, or masked filler, never the merchant. */
const NOT_A_MERCHANT = /\b(bank|a\/c|acc|acct|account|card|wallet)\b|\bX{2,}\d*\b|^[X\s*]+$/i;

/** Extract raw merchant/payee descriptors (unresolved; sanitized). */
export function extractMerchantDescriptors(text: string): string[] {
  const out: string[] = [];
  const push = (s: string | undefined) => {
    if (!s) return;
    const v = s.replace(/[.,;:]+$/, '').trim().replace(DESCRIPTOR_PREFIX, '');
    if (v.length < 2 || v.length > 60 || NOT_A_MERCHANT.test(v) || out.includes(v)) return;
    out.push(v);
  };
  // "debited from <your account> on 15-Dec-26 MERCHANT." — the payee follows the date.
  const DATE = String.raw`\d{1,2}[-/ ](?:[A-Za-z]{3,9}|\d{1,2})[-/ ]\d{2,4}(?:,?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?`;
  const AFTER_DATE = new RegExp(String.raw`\bon\s+${DATE}\s*[,:-]?\s+(?!(?:at|to|towards|from|via|by|for|ref|upi|info|bal|avl|avail|is|was|has)\b)([A-Za-z][A-Za-z0-9&'*@._\- ]{1,50}?)(?=\s*\.(?:\s|$)|\s+(?:Bal|Avl|Avail|Ref|UPI|If|Not|Call|SMS)\b|\s*$)`, 'i');
  push(AFTER_DATE.exec(text)?.[1]);
  // VPA: "to VPA swiggy@icici", "to merchant@ybl"
  for (const m of text.matchAll(/\b(?:VPA\s+)?([a-z0-9._-]{2,40}@[a-z]{2,20})\b/gi)) push(m[1]!.toLowerCase());
  // "at MERCHANT on", "to MERCHANT on|via|ref|."
  const STOP = String.raw`(?=\s+(?:on|via|ref|refno|upi|using|for|dated|thru|through|from|txn|avl|if|not|is|was|has|debited|credited|spent|paid|charged|successful|has\s+been)\b|\s*[.(]|\s*$)`;
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:at|to|towards|from|paid\s+to|trf\s+to|info:?)\s+([A-Za-z][A-Za-z0-9&'*\- ]{1,50}?)` + STOP, 'gi'))) {
    const v = m[1]!;
    if (/^(your|a\/c|account|ac|card|vpa|xx\d+|beneficiary|the)\b/i.test(v)) continue;
    push(v);
  }
  return out;
}

export function normalizeDescriptor(s: string): string {
  return s
    .toLowerCase()
    .replace(/@[a-z]+$/, '')
    .replace(/\b(pvt|private|ltd|limited|india|technologies|tech|services|retail|internet|llp|inc|com|www|in)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}
