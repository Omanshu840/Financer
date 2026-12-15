import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatMoney } from '@ft/domain';
import { pctChange } from './Money';

export interface AreaPoint { key: string; label: string; long: string; value: bigint }

const W = 400;
const H = 170;
const TOP = 78;
const BOTTOM = 8;

/** Monotone cubic interpolation (Fritsch–Carlson) — never overshoots below zero. */
function smoothPath(xs: number[], ys: number[]): string {
  const n = xs.length;
  if (n === 0) return '';
  if (n === 1) return `M${xs[0]},${ys[0]}`;
  const dx: number[] = [], m: number[] = [], t: number[] = new Array(n);
  for (let i = 0; i < n - 1; i++) { dx.push(xs[i + 1]! - xs[i]!); m.push((ys[i + 1]! - ys[i]!) / dx[i]!); }
  t[0] = m[0]!; t[n - 1] = m[n - 2]!;
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i]! / m[i]!, b = t[i + 1]! / m[i]!, h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]!; t[i + 1] = k * b * m[i]!; }
  }
  let d = `M${xs[0]},${ys[0]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i]! / 3;
    d += ` C${xs[i]! + h},${ys[i]! + h * t[i]!} ${xs[i + 1]! - h},${ys[i + 1]! - h * t[i + 1]!} ${xs[i + 1]},${ys[i + 1]}`;
  }
  return d;
}

export function AreaChart({ points, currency, selected, onSelect, title }: {
  points: AreaPoint[];
  currency: string;
  selected: number;
  onSelect(i: number): void;
  title: string;
}) {
  const gid = useId().replace(/:/g, '');
  const ref = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipLeft, setTipLeft] = useState<{ left: number; arrow: number } | null>(null);
  const geo = useMemo(() => {
    const vals = points.map((p) => Number(p.value) / 100);
    const max = Math.max(1, ...vals) * 1.12;
    const pad = 14;
    const xs = points.map((_, i) => (points.length === 1 ? W / 2 : pad + (i * (W - 2 * pad)) / (points.length - 1)));
    const ys = vals.map((v) => TOP + (1 - v / max) * (H - TOP - BOTTOM));
    const line = smoothPath(xs, ys);
    const area = xs.length ? `${line} L${xs[xs.length - 1]},${H} L${xs[0]},${H} Z` : '';
    return { xs, ys, line, area };
  }, [points]);

  const pick = (clientX: number) => {
    const el = ref.current;
    if (!el || !points.length) return;
    const r = el.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    let best = 0;
    geo.xs.forEach((px, i) => { if (Math.abs(px - x) < Math.abs(geo.xs[best]! - x)) best = i; });
    if (best !== selected) onSelect(best);
  };
  const onPointer = (e: PointerEvent) => pick(e.clientX);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); onSelect(Math.max(0, selected - 1)); }
    if (e.key === 'ArrowRight') { e.preventDefault(); onSelect(Math.min(points.length - 1, selected + 1)); }
  };

  const sel = points[selected];
  const prev = points[selected - 1];
  const change = sel && prev ? pctChange(sel.value, prev.value) : null;
  const f = sel ? formatMoney(sel.value, currency) : null;
  const sx = geo.xs[selected] ?? 0;
  const sy = geo.ys[selected] ?? 0;

  // Keep the tooltip fully inside the chart; the arrow still points at the dot.
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    const tip = tipRef.current?.getBoundingClientRect();
    if (!box || !tip) return;
    const px = (sx / W) * box.width;
    const left = Math.min(Math.max(px - tip.width / 2, 12), box.width - tip.width - 12);
    setTipLeft({ left, arrow: Math.min(Math.max(px - left, 18), tip.width - 18) });
  }, [sx, selected, points]);

  return (
    <div className="chart">
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${title}. Use left and right arrow keys to move between months.`}
        onKeyDown={onKey}
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        style={{ position: 'relative' }}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" style={{ aspectRatio: `${W} / ${H}` }}>
          <defs>
            <linearGradient id={`fill-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fff" stopOpacity="0.38" />
              <stop offset="100%" stopColor="#fff" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path d={geo.area} fill={`url(#fill-${gid})`} />
          <path d={geo.line} fill="none" stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          {sel && <line x1={sx} x2={sx} y1={sy} y2={H} stroke="#fff" strokeOpacity={0.35} strokeWidth={1} strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />}
        </svg>
        {sel && (
          <>
            <span
              aria-hidden="true"
              style={{
                position: 'absolute', left: `${(sx / W) * 100}%`, top: `${(sy / H) * 100}%`, width: 12, height: 12,
                transform: 'translate(-50%,-50%)', borderRadius: '50%', background: '#0b0b0c', border: '2px solid #fff',
              }}
            />
            <div
              ref={tipRef}
              className="chart__tip"
              style={{ left: tipLeft?.left ?? 0, top: `${(sy / H) * 100}%`, visibility: tipLeft ? 'visible' : 'hidden', ['--arrow' as string]: `${tipLeft?.arrow ?? 0}px` }}
              aria-live="polite"
            >
              <div>
                <span className="amount amount--m">
                  {f!.symbol}{f!.whole}<span className="amount__frac">.{f!.fraction}</span>
                </span>
                {change !== null && <span className="tipbadge">{change >= 0 ? '↗' : '↘'} {Math.abs(change).toFixed(2)}%</span>}
              </div>
              <div className="tiny" style={{ opacity: 0.7, marginTop: 4 }}>for {sel.long}</div>
            </div>
          </>
        )}
      </div>
      <div className="chart__axis">
        {points.map((p, i) => (
          <button key={p.key} type="button" aria-pressed={i === selected} onClick={() => onSelect(i)} aria-label={p.long}>
            {p.label}
          </button>
        ))}
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th>Month</th><th>Amount</th></tr></thead>
        <tbody>{points.map((p) => <tr key={p.key}><td>{p.long}</td><td>{formatMoney(p.value, currency).text}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
