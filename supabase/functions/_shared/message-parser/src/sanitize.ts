/**
 * Sanitization (TRD §14.2). Runs before any persistence.
 * - Repairs malformed Unicode and strips control characters.
 * - Masks long card/account numbers down to the last four digits.
 * - Redacts balances / available limits.
 * - Never returns OTPs: OTP messages are rejected upstream by `isCredentialMessage`,
 *   and any remaining code-like tokens next to OTP words are redacted defensively.
 */

/** Replace lone surrogates with U+FFFD, normalise to NFKC, drop control chars. */
export function normalizeUnicode(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = input.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) {
        out += input[i]! + input[i + 1]!;
        i++;
      } else out += '\uFFFD';
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out += '\uFFFD';
    } else out += input[i]!;
  }
  return out
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u2028\u2029\uFEFF]/g, ' ');
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

const CREDENTIAL_KEYWORD =
  /\b(?:OTP|one[\s-]?time[\s-]?pass(?:word|code)|verification\s+code|security\s+code|auth(?:entication|ori[sz]ation)?\s+code|(?:login|sign[\s-]?in)\s+code|CVV|[mMtT]?PIN|pass(?:word|code))\b/i;

/**
 * True for OTP / credential messages, which are rejected without persisting text.
 *
 * Banks commonly append warnings like "Never share your OTP/PIN" to normal
 * transaction alerts, so a keyword alone is not enough: we require a
 * code-like token presented as the credential ("OTP is 482913", "482913 is your OTP",
 * "use code 48291"), excluding amounts and balances.
 */
export function isCredentialMessage(text: string): boolean {
  if (!CREDENTIAL_KEYWORD.test(text)) return false;
  // "<code> is your OTP" at start or after punctuation
  if (/(?:^|[.:\-\s])([A-Z0-9]{4,8})\s+is\s+(?:your|the)\b[^.]{0,40}\b(?:OTP|code|password|PIN|passcode)\b/i.test(text)) {
    return true;
  }
  const presented = /\b(?:is|:|use|enter|code)\s*[:\-=]?\s*([A-Z0-9]{4,8})\b/gi;
  for (const m of text.matchAll(presented)) {
    const token = m[1]!;
    if (!/\d/.test(token)) continue;
    const before = text.slice(Math.max(0, m.index! - 24), m.index! + m[0].length - token.length).toLowerCase();
    if (/(rs\.?|inr|₹|\$|bal(ance)?|limit|a\/c|acct|card|xx)\s*[:\-]?\s*$/.test(before)) continue;
    if (/\b(bal(ance)?|limit|amount|amt)\b[^.]{0,10}$/.test(before)) continue;
    // Keyword must be near the presented code (same sentence, within ~60 chars).
    const window = text.slice(Math.max(0, m.index! - 60), m.index! + m[0].length + 20);
    if (CREDENTIAL_KEYWORD.test(window) && !/\b(never|do\s+not|don't)\s+share\b[^.]{0,20}$/i.test(text.slice(Math.max(0, m.index! - 30), m.index!))) {
      return true;
    }
  }
  return false;
}

const BALANCE_RE =
  /\b(?:(?:avl\.?|avail(?:able)?|total|closing|current|clear|ledger|a\/c|acct)\s*)?\b(?:bal(?:ance)?|(?:credit\s+)?limit)\b\s*(?:is|:|of|-|was)?\s*(?:(?:Rs\.?|INR|₹|USD|\$)\s*)?-?\d[\d,]*(?:\.\d+)?(?:\s*(?:Cr|Dr)\b)?/gi;

/**
 * Mask long digit runs (8+ digits, optionally space-grouped like card numbers)
 * down to the last four. Dates and comma/dot amounts are untouched.
 * Already-masked identifiers ("XXXXXX1234", "**1234") are normalised to "XX1234".
 */
const LONG_ID_RE = /(?<![\d,.\-\/])[Xx*]*(\d(?: ?\d){7,22})(?![\d,\-\/]|\.\d)/g;
const PREMASKED_RE = /(?<![A-Za-z])[Xx*]{2,}(\d{3,4})\b/g;

export function maskIdentifiers(s: string): string {
  return s
    .replace(LONG_ID_RE, (_m, digits: string) => 'XX' + digits.replace(/ /g, '').slice(-4))
    .replace(PREMASKED_RE, (_m, d: string) => 'XX' + d);
}

export function redactBalances(s: string): string {
  return s.replace(BALANCE_RE, (m) => {
    const label = /^([A-Za-z.\/\s]*?(?:bal(?:ance)?|limit))/i.exec(m)?.[1] ?? 'Bal';
    return `${label.trim()} [redacted]`;
  });
}

export interface SanitizeResult {
  /** Text safe to store (subject to retention). */
  sanitized: string;
  /** Normalized original, transient only — never persist. */
  normalized: string;
}

export function sanitizeMessage(raw: string): SanitizeResult {
  const normalized = collapseWhitespace(normalizeUnicode(raw));
  const sanitized = collapseWhitespace(maskIdentifiers(redactBalances(normalized)));
  return { normalized, sanitized };
}

/** Sender IDs like "AX-HDFCBK-S" → "HDFCBK". Returns sanitized label or null. */
export function senderLabel(sender: string | null | undefined): string | null {
  if (!sender) return null;
  const s = normalizeUnicode(sender).trim();
  if (!s) return null;
  // Phone numbers: keep only last 4 digits.
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 7 && digits.length === s.replace(/[\s+()-]/g, '').length) return `+XX${digits.slice(-4)}`;
  const m = /^(?:[A-Z]{2}-)?([A-Z0-9]{3,11})(?:-[A-Z])?$/i.exec(s);
  return (m ? m[1]! : s).toUpperCase().slice(0, 40);
}
