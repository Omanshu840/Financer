/**
 * Reporting-period helpers. Month boundaries are computed in the user's
 * reporting timezone and converted to UTC instants. Ranges are half-open:
 * [start, nextStart).
 *
 * Uses Intl only, so it runs in browsers, Node, and Deno without a tz library.
 * Does not assume fixed offsets: the offset is resolved for the specific instant.
 */

export interface MonthKey {
  year: number;
  /** 1-12 */
  month: number;
}

export interface UtcRange {
  start: Date;
  end: Date;
}

/** Offset (ms) of `timeZone` from UTC at the given instant. */
export function tzOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts: Record<string, number> = {};
  for (const p of dtf.formatToParts(instant)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return asUtc - (instant.getTime() - instant.getUTCMilliseconds());
}

/** Convert a wall-clock time in `timeZone` to the UTC instant. */
export function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
  hour = 0,
  minute = 0,
  second = 0,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  // Two passes handle DST transitions correctly for the vast majority of zones.
  let offset = tzOffsetMs(new Date(guess), timeZone);
  let result = guess - offset;
  const offset2 = tzOffsetMs(new Date(result), timeZone);
  if (offset2 !== offset) {
    offset = offset2;
    result = guess - offset;
  }
  return new Date(result);
}

export function monthRange(key: MonthKey, timeZone: string): UtcRange {
  const next = addMonths(key, 1);
  return {
    start: zonedWallTimeToUtc(key.year, key.month, 1, timeZone),
    end: zonedWallTimeToUtc(next.year, next.month, 1, timeZone),
  };
}

export function addMonths(key: MonthKey, delta: number): MonthKey {
  const idx = key.year * 12 + (key.month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/** The month containing `instant` in `timeZone`. */
export function monthOf(instant: Date, timeZone: string): MonthKey {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' });
  const parts = Object.fromEntries(dtf.formatToParts(instant).map((p) => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month) };
}

/** "2026-03-01" — matches budgets.month_start */
export function monthStartDate(key: MonthKey): string {
  return `${key.year}-${String(key.month).padStart(2, '0')}-01`;
}

export function parseMonthStart(s: string): MonthKey {
  const m = /^(\d{4})-(\d{2})/.exec(s);
  if (!m) throw new Error(`Invalid month: ${s}`);
  return { year: Number(m[1]), month: Number(m[2]) };
}

export function monthLabel(key: MonthKey, style: 'long' | 'short' = 'long'): string {
  const d = new Date(Date.UTC(key.year, key.month - 1, 15));
  return d.toLocaleString('en-US', { month: style, year: style === 'long' ? 'numeric' : undefined, timeZone: 'UTC' });
}
