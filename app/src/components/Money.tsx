import { formatMoney } from '@ft/domain';

/** Amount with lighter decimals (design language). Sign shown explicitly when requested. */
export function Money({ minor, currency = 'INR', size = 'm', sign, className }: {
  minor: string | bigint | null | undefined;
  currency?: string;
  size?: 'xl' | 'l' | 'm' | 's';
  sign?: '+' | '-' | null;
  className?: string;
}) {
  if (minor === null || minor === undefined) return <span className={`amount amount--${size} ${className ?? ''}`}>—</span>;
  const f = formatMoney(minor, currency);
  const s = sign ?? (f.sign ? '-' : '');
  return (
    <span className={`amount amount--${size} ${className ?? ''}`} aria-label={`${s === '-' ? 'minus ' : s === '+' ? 'plus ' : ''}${f.text.replace(/^-/, '')}`}>
      <span aria-hidden="true">
        {s}
        <span className="amount__sym">{f.symbol}</span>
        {f.whole}
        {f.fraction && <span className="amount__frac">.{f.fraction}</span>}
      </span>
    </span>
  );
}

export function pctChange(curr: bigint, prev: bigint): number | null {
  if (prev <= 0n) return null;
  return Number(((curr - prev) * 10000n) / prev) / 100;
}

export function Delta({ value, suffix = 'from last month', invert = false }: { value: number | null; suffix?: string; invert?: boolean }) {
  if (value === null) return <span className="delta">No prior data</span>;
  const up = value > 0;
  const cls = value === 0 ? '' : (up !== invert ? 'delta--up' : 'delta--down');
  return (
    <span className={`delta ${cls}`}>
      <b aria-hidden="true">{up ? '↗' : value < 0 ? '↘' : '→'} {Math.abs(value).toFixed(2)}%</b>
      <span className="sr-only">{up ? 'up' : value < 0 ? 'down' : 'unchanged'} {Math.abs(value).toFixed(2)} percent</span>
      <span>{suffix}</span>
    </span>
  );
}
