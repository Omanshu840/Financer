/**
 * Split math (friends). All amounts are bigint minor units; never floats.
 * Rounding: leftover paise go one each to participants in list order, so
 * shares always add up exactly to the total (e.g. ₹100 / 3 → 33.34, 33.33, 33.33).
 */
import { majorToMinor } from './money.ts';

export type SplitMethod = 'equal' | 'exact' | 'percent' | 'shares';

export interface SplitInput {
  /** null = you */
  friend_id: string | null;
  /** exact: major-unit amount ("250.50"); percent: "33.5"; shares: "2"; equal: ignored */
  input?: string;
}

export interface SplitShare { friend_id: string | null; share_minor: bigint; input?: string }

export type SplitResult =
  | { ok: true; shares: SplitShare[] }
  | { ok: false; error: string; assigned?: bigint };

/** Distribute `total` proportionally to integer weights; remainder in list order. */
function byWeights(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((a, b) => a + b, 0n);
  const base = weights.map((w) => (total * w) / sum);
  let rest = total - base.reduce((a, b) => a + b, 0n);
  for (let i = 0; rest > 0n; i = (i + 1) % weights.length) {
    if (weights[i]! > 0n) {
      base[i]! += 1n;
      rest -= 1n;
    }
  }
  return base;
}

/** Parse a non-negative decimal with up to `scale` fractional digits into an integer scaled by 10^scale. */
function scaled(text: string | undefined, scale: number): bigint | null {
  const m = /^\s*(\d+)(?:\.(\d+))?\s*$/.exec(text ?? '');
  if (!m) return null;
  const frac = (m[2] ?? '').slice(0, scale).padEnd(scale, '0');
  if ((m[2] ?? '').length > scale && /[^0]/.test((m[2] ?? '').slice(scale))) return null;
  return BigInt(m[1]! + frac);
}

export function computeSplit(
  total: bigint, method: SplitMethod, people: SplitInput[], currency = 'INR',
  /** false when a friend paid: they may have paid entirely for you (one person in the split). */
  opts: { requireFriend?: boolean } = {},
): SplitResult {
  if (total <= 0n) return { ok: false, error: 'Enter an amount greater than zero.' };
  if (people.length === 0) return { ok: false, error: 'Choose who shares this expense.' };
  if ((opts.requireFriend ?? true) && !people.some((p) => p.friend_id !== null)) {
    return { ok: false, error: 'Choose at least one friend to split with.' };
  }

  const mk = (amounts: bigint[]): SplitResult => ({
    ok: true,
    shares: people.map((p, i) => ({ friend_id: p.friend_id, share_minor: amounts[i]!, input: method === 'equal' ? undefined : p.input?.trim() })),
  });

  switch (method) {
    case 'equal':
      return mk(byWeights(total, people.map(() => 1n)));

    case 'exact': {
      const amounts: bigint[] = [];
      for (const p of people) {
        const v = (p.input ?? '').trim() === '' ? 0n : majorToMinor(p.input!, currency);
        if (v === null) return { ok: false, error: 'Amounts must be numbers with up to 2 decimals.' };
        amounts.push(v);
      }
      const assigned = amounts.reduce((a, b) => a + b, 0n);
      if (assigned !== total) return { ok: false, error: 'Amounts must add up to the total.', assigned };
      return mk(amounts);
    }

    case 'percent': {
      // Percent with up to 2 decimals → basis points ×100 (10000 = 100%).
      const pts: bigint[] = [];
      for (const p of people) {
        const v = (p.input ?? '').trim() === '' ? 0n : scaled(p.input, 2);
        if (v === null) return { ok: false, error: 'Percentages must be numbers with up to 2 decimals.' };
        pts.push(v);
      }
      const sum = pts.reduce((a, b) => a + b, 0n);
      if (sum !== 10000n) return { ok: false, error: `Percentages must add up to 100% (now ${Number(sum) / 100}%).` };
      return mk(byWeights(total, pts));
    }

    case 'shares': {
      const w: bigint[] = [];
      for (const p of people) {
        const v = (p.input ?? '').trim() === '' ? 0n : scaled(p.input, 2);
        if (v === null) return { ok: false, error: 'Shares must be numbers (e.g. 1, 2 or 1.5).' };
        w.push(v);
      }
      if (w.every((x) => x === 0n)) return { ok: false, error: 'Give at least one person a share.' };
      return mk(byWeights(total, w));
    }
  }
}

// ---------------------------------------------------------------------------
// Group debt simplification
// ---------------------------------------------------------------------------
export interface Transfer { from: string; to: string; amount: bigint }

/**
 * Turn each member's net position (positive = gets money back) into a short
 * list of payments that settles everyone: the largest debtor pays the largest
 * creditor, repeatedly. Produces at most n−1 payments and preserves every net.
 * Deterministic: ties break by member key.
 */
export function simplifyDebts(nets: Map<string, bigint>): Transfer[] {
  const creditors = [...nets].filter(([, v]) => v > 0n).map(([k, v]) => ({ k, v }));
  const debtors = [...nets].filter(([, v]) => v < 0n).map(([k, v]) => ({ k, v: -v }));
  const order = (a: { k: string; v: bigint }, b: { k: string; v: bigint }) => (b.v > a.v ? 1 : b.v < a.v ? -1 : a.k.localeCompare(b.k));
  const out: Transfer[] = [];
  while (creditors.length && debtors.length) {
    creditors.sort(order);
    debtors.sort(order);
    const c = creditors[0]!;
    const d = debtors[0]!;
    const amount = c.v < d.v ? c.v : d.v;
    out.push({ from: d.k, to: c.k, amount });
    c.v -= amount;
    d.v -= amount;
    if (c.v === 0n) creditors.shift();
    if (d.v === 0n) debtors.shift();
  }
  return out;
}
