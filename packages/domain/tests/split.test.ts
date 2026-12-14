import { describe, expect, it } from 'vitest';
import { computeSplit } from '../src/split.ts';

const me = { friend_id: null };
const sum = (r: ReturnType<typeof computeSplit>) => (r.ok ? r.shares.reduce((a, s) => a + s.share_minor, 0n) : -1n);

describe('computeSplit', () => {
  it('equal split distributes leftover paise and always sums to total', () => {
    const r = computeSplit(10000n, 'equal', [me, { friend_id: 'a' }, { friend_id: 'b' }]);
    expect(r.ok && r.shares.map((s) => s.share_minor)).toEqual([3334n, 3333n, 3333n]);
    for (const total of [1n, 2n, 99n, 100001n]) expect(sum(computeSplit(total, 'equal', [me, { friend_id: 'a' }, { friend_id: 'b' }]))).toBe(total);
  });
  it('exact amounts must add up', () => {
    const bad = computeSplit(10000n, 'exact', [{ friend_id: null, input: '60' }, { friend_id: 'a', input: '30' }]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.assigned).toBe(9000n);
    const ok = computeSplit(10000n, 'exact', [{ friend_id: null, input: '60' }, { friend_id: 'a', input: '40.00' }]);
    expect(ok.ok && ok.shares.map((s) => s.share_minor)).toEqual([6000n, 4000n]);
  });
  it('percentages must total 100 and round exactly', () => {
    expect(computeSplit(10000n, 'percent', [{ friend_id: null, input: '50' }, { friend_id: 'a', input: '40' }]).ok).toBe(false);
    const r = computeSplit(10001n, 'percent', [{ friend_id: null, input: '33.33' }, { friend_id: 'a', input: '33.33' }, { friend_id: 'b', input: '33.34' }]);
    expect(sum(r)).toBe(10001n);
  });
  it('shares are proportional', () => {
    const r = computeSplit(9000n, 'shares', [{ friend_id: null, input: '1' }, { friend_id: 'a', input: '2' }]);
    expect(r.ok && r.shares.map((s) => s.share_minor)).toEqual([3000n, 6000n]);
  });
  it('requires a friend and a positive total', () => {
    expect(computeSplit(100n, 'equal', [me]).ok).toBe(false);
    expect(computeSplit(0n, 'equal', [me, { friend_id: 'a' }]).ok).toBe(false);
  });
  it('a friend may pay entirely for you when friends are not required', () => {
    expect(computeSplit(5000n, 'equal', [me]).ok).toBe(false);
    const r = computeSplit(5000n, 'equal', [me], 'INR', { requireFriend: false });
    expect(r.ok && r.shares[0]!.share_minor).toBe(5000n);
  });
  it('allows you to pay entirely for a friend (your share 0)', () => {
    const r = computeSplit(5000n, 'exact', [{ friend_id: null, input: '0' }, { friend_id: 'a', input: '50' }]);
    expect(r.ok && r.shares[0]!.share_minor).toBe(0n);
  });
});

import { simplifyDebts } from '../src/split.ts';

describe('simplifyDebts', () => {
  const settle = (nets: Record<string, bigint>) => {
    const t = simplifyDebts(new Map(Object.entries(nets)));
    const after = new Map(Object.entries(nets));
    for (const x of t) {
      after.set(x.from, after.get(x.from)! + x.amount);
      after.set(x.to, after.get(x.to)! - x.amount);
    }
    return { t, after };
  };
  it('settles everyone with at most n−1 payments', () => {
    const { t, after } = settle({ me: 60000n, a: -20000n, b: -20000n, c: -20000n });
    expect(t).toHaveLength(3);
    expect([...after.values()].every((v) => v === 0n)).toBe(true);
  });
  it('collapses a chain (A→B→C becomes A→C)', () => {
    const { t } = settle({ a: -500n, b: 0n, c: 500n });
    expect(t).toEqual([{ from: 'a', to: 'c', amount: 500n }]);
  });
  it('handles uneven nets and is deterministic', () => {
    const nets = { me: 1000n, a: -700n, b: 250n, c: -550n };
    const one = settle(nets);
    expect([...one.after.values()].every((v) => v === 0n)).toBe(true);
    expect(one.t.length).toBeLessThanOrEqual(3);
    expect(simplifyDebts(new Map(Object.entries(nets)))).toEqual(one.t);
  });
  it('returns nothing when everyone is settled', () => {
    expect(simplifyDebts(new Map([['a', 0n], ['b', 0n]]))).toEqual([]);
  });
});
