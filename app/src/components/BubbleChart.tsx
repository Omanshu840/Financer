import { useMemo } from 'react';
import { formatMoney } from '@ft/domain';
import { iconPath } from './Icon';

export interface Bubble { id: string; name: string; icon: string | null; amount: bigint; pct: number }

const W = 360;
const H = 420;
const GAP = 8;

interface Placed extends Bubble { x: number; y: number; r: number }

/** Deterministic greedy circle packing (largest first, spiral search). */
function layout(items: Bubble[]): Placed[] {
  const total = items.reduce((s, b) => s + Math.max(b.pct, 0.5), 0) || 1;
  for (let fill = 0.5; fill > 0.15; fill *= 0.9) {
    const K = Math.sqrt((fill * W * H) / Math.PI / total);
    const placed: Placed[] = [];
    let ok = true;
    for (const b of items) {
      const r = Math.max(36, K * Math.sqrt(Math.max(b.pct, 0.5)));
      let spot: { x: number; y: number } | null = null;
      for (let step = 0; step < 1400 && !spot; step++) {
        const a = step * 0.35;
        const d = step * 0.55;
        const x = W / 2 + d * Math.cos(a) * 0.9;
        const y = H / 2 + d * Math.sin(a) * 1.1;
        if (x - r < 2 || x + r > W - 2 || y - r < 2 || y + r > H - 2) continue;
        if (placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + GAP)) spot = { x, y };
      }
      if (!spot) { ok = false; break; }
      placed.push({ ...b, ...spot, r });
    }
    if (ok) return placed;
  }
  return [];
}

export function BubbleChart({ items, currency, onSelect }: { items: Bubble[]; currency: string; onSelect?(b: Bubble): void }) {
  const placed = useMemo(() => layout(items), [items]);
  return (
    <div className="bubbles">
      <svg viewBox={`0 0 ${W} ${H}`} role="list" aria-label="Spending share by category">
        <defs>
          <radialGradient id="bubble-glass" cx="35%" cy="25%" r="80%">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.28" />
            <stop offset="60%" stopColor="#fff" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#fff" stopOpacity="0.04" />
          </radialGradient>
        </defs>
        {placed.map((b) => {
          const arcR = b.r - 1.5;
          const circ = 2 * Math.PI * arcR;
          const nameSize = Math.max(10, Math.min(15, b.r / 4.6));
          const pctSize = Math.max(13, Math.min(20, b.r / 3.6));
          const iconScale = Math.max(0.8, Math.min(1.25, b.r / 52));
          const name = b.r < 48 && b.name.length > 11 ? b.name.slice(0, 10) + '…' : b.name;
          const label = `${b.name}: ${b.pct.toFixed(1)}%, ${formatMoney(b.amount, currency).text}`;
          return (
            <g
              key={b.id}
              role="listitem"
              tabIndex={onSelect ? 0 : undefined}
              aria-label={label}
              onClick={() => onSelect?.(b)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.(b); } }}
              style={{ cursor: onSelect ? 'pointer' : 'default', outline: 'none' }}
              className="bubble"
            >
              <title>{label}</title>
              <circle cx={b.x} cy={b.y} r={b.r} fill="url(#bubble-glass)" stroke="#fff" strokeOpacity={0.3} strokeWidth={1} />
              <circle
                cx={b.x} cy={b.y} r={arcR} fill="none" stroke="#fff" strokeWidth={3} strokeLinecap="round"
                strokeDasharray={`${(Math.min(100, b.pct) / 100) * circ} ${circ}`}
                transform={`rotate(-90 ${b.x} ${b.y})`}
              />
              <g transform={`translate(${b.x - 12 * iconScale} ${b.y - b.r * 0.42 - 12 * iconScale}) scale(${iconScale})`} aria-hidden="true">
                <path d={iconPath(b.icon)} fill="none" stroke="#fff" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
              </g>
              <text className="bubble-label" x={b.x} y={b.y + nameSize * 0.6} fontSize={nameSize} aria-hidden="true">{name}</text>
              <text className="bubble-label num" x={b.x} y={b.y + nameSize * 0.6 + pctSize + 2} fontSize={pctSize} fontWeight={700} aria-hidden="true">
                {b.pct.toFixed(1)}%
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
