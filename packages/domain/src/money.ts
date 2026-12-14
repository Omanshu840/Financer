/**
 * Money helpers. Amounts are always integer minor units (bigint internally,
 * decimal strings over the wire). Never use binary floating point for money.
 */

export const CURRENCY_RE = /^[A-Z]{3}$/;

/** Minor-unit exponent per currency. Defaults to 2. */
const EXPONENTS: Record<string, number> = { JPY: 0, KRW: 0, BHD: 3, KWD: 3, OMR: 3 };

export function currencyExponent(currency: string): number {
  return EXPONENTS[currency] ?? 2;
}

/** Parse an API amount (decimal string of minor units) into bigint. */
export function parseMinor(value: string | number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  const s = String(value).trim();
  if (!/^-?\d+$/.test(s)) throw new Error(`Invalid minor-unit amount: ${s}`);
  return BigInt(s);
}

/**
 * Convert a human major-unit string such as "1,299.50" into minor units.
 * Returns null when the text is not a well-formed amount.
 */
export function majorToMinor(text: string, currency = 'INR'): bigint | null {
  const exp = currencyExponent(currency);
  const cleaned = text.replace(/[,\s]/g, '');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const whole = m[1]!;
  let frac = m[2] ?? '';
  if (frac.length > exp) {
    // Reject amounts with more precision than the currency supports
    // unless the extra digits are zeros.
    if (/[^0]/.test(frac.slice(exp))) return null;
    frac = frac.slice(0, exp);
  }
  frac = frac.padEnd(exp, '0');
  return BigInt(whole + frac);
}

/** Format minor units as a plain major-unit decimal string ("1299.00"). */
export function minorToMajorString(minor: bigint | string, currency = 'INR'): string {
  const v = parseMinor(minor);
  const exp = currencyExponent(currency);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = abs.toString().padStart(exp + 1, '0');
  const whole = s.slice(0, s.length - exp) || '0';
  const frac = exp > 0 ? s.slice(s.length - exp) : '';
  return `${neg ? '-' : ''}${whole}${exp > 0 ? '.' + frac : ''}`;
}

export interface FormattedMoney {
  sign: string;
  symbol: string;
  whole: string;
  fraction: string;
  /** Full string, e.g. "₹1,299.00" */
  text: string;
}

const SYMBOLS: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥' };

/**
 * Split formatting so the UI can render the fractional part in a lighter
 * weight (design language: "$1,842.56" with faded decimals).
 * Grouping uses Indian style for INR (12,34,567) and western otherwise.
 */
export function formatMoney(minor: bigint | string, currency = 'INR'): FormattedMoney {
  const v = parseMinor(minor);
  const exp = currencyExponent(currency);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = abs.toString().padStart(exp + 1, '0');
  const wholeRaw = s.slice(0, s.length - exp) || '0';
  const fraction = exp > 0 ? s.slice(s.length - exp) : '';
  const whole = currency === 'INR' ? groupIndian(wholeRaw) : groupWestern(wholeRaw);
  const symbol = SYMBOLS[currency] ?? currency + ' ';
  const sign = neg ? '-' : '';
  return { sign, symbol, whole, fraction, text: `${sign}${symbol}${whole}${fraction ? '.' + fraction : ''}` };
}

function groupWestern(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3;
}

/** Percentage (0-100, one decimal) of part over whole without float drift on large values. */
export function percentOf(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 0;
  return Number((part * 1000n) / whole) / 10;
}
