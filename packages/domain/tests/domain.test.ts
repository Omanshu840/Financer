import { describe, expect, it } from 'vitest';
import { formatMoney, majorToMinor, minorToMajorString, percentOf } from '../src/money.ts';
import { monthRange, addMonths, monthOf } from '../src/periods.ts';
import { summarize, budgetProgress, type ReportableTransaction } from '../src/reporting.ts';

describe('money', () => {
  it('parses major strings to minor units', () => {
    expect(majorToMinor('1,299.00')).toBe(129900n);
    expect(majorToMinor('1299.5')).toBe(129950n);
    expect(majorToMinor('45')).toBe(4500n);
    expect(majorToMinor('1.234')).toBeNull();
    expect(majorToMinor('1.230')).toBe(123n);
    expect(majorToMinor('abc')).toBeNull();
  });
  it('formats INR with Indian grouping and split fraction', () => {
    const f = formatMoney(12345678900n, 'INR');
    expect(f.text).toBe('₹12,34,56,789.00');
    expect(f.fraction).toBe('00');
    expect(formatMoney('5', 'INR').text).toBe('₹0.05');
    expect(formatMoney(-129900n, 'USD').text).toBe('-$1,299.00');
  });
  it('round-trips', () => {
    expect(minorToMajorString(129900n)).toBe('1299.00');
    expect(minorToMajorString(7n)).toBe('0.07');
  });
  it('computes percentages', () => {
    expect(percentOf(1n, 3n)).toBe(33.3);
    expect(percentOf(5n, 0n)).toBe(0);
  });
});

describe('periods', () => {
  it('converts Asia/Kolkata month boundaries to UTC (half-open)', () => {
    const r = monthRange({ year: 2026, month: 3 }, 'Asia/Kolkata');
    expect(r.start.toISOString()).toBe('2026-02-28T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-03-31T18:30:00.000Z');
  });
  it('handles DST zones', () => {
    const r = monthRange({ year: 2026, month: 4 }, 'America/New_York');
    expect(r.start.toISOString()).toBe('2026-04-01T04:00:00.000Z');
    const jan = monthRange({ year: 2026, month: 1 }, 'America/New_York');
    expect(jan.start.toISOString()).toBe('2026-01-01T05:00:00.000Z');
  });
  it('adds months across years', () => {
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
  });
  it('finds month of an instant in tz', () => {
    expect(monthOf(new Date('2026-02-28T19:00:00Z'), 'Asia/Kolkata')).toEqual({ year: 2026, month: 3 });
  });
});

describe('reporting', () => {
  const base: Omit<ReportableTransaction, 'id' | 'kind' | 'amount_minor'> = {
    status: 'confirmed', currency: 'INR', category_id: 'food', merchant_id: 'swiggy',
    merchant_label: null, original_transaction_id: null, deleted_at: null,
  };
  it('computes net spending excluding transfers, review, deleted', () => {
    const txns: ReportableTransaction[] = [
      { ...base, id: '1', kind: 'expense', amount_minor: 50000n },
      { ...base, id: '2', kind: 'expense', amount_minor: 50000n },
      { ...base, id: '3', kind: 'refund', amount_minor: 20000n, original_transaction_id: '1' },
      { ...base, id: '4', kind: 'transfer', amount_minor: 900000n },
      { ...base, id: '5', kind: 'income', amount_minor: 100000n },
      { ...base, id: '6', kind: 'expense', amount_minor: 1n, status: 'needs_review' },
      { ...base, id: '7', kind: 'expense', amount_minor: 1n, deleted_at: '2026-01-01' },
      { ...base, id: '8', kind: 'refund', amount_minor: 3000n },
    ];
    const s = summarize(txns, new Map([['1', { category_id: 'food', merchant_id: 'swiggy', merchant_label: null }]])).get('INR')!;
    expect(s.gross_expense).toBe(100000n);
    expect(s.refunds).toBe(23000n);
    expect(s.net_spending).toBe(77000n);
    expect(s.income).toBe(100000n);
    expect(s.unallocated_refunds).toBe(3000n);
    expect(s.by_category.get('food')).toBe(80000n);
  });
  it('keeps currencies separate', () => {
    const s = summarize([
      { ...base, id: 'a', kind: 'expense', amount_minor: 100n },
      { ...base, id: 'b', kind: 'expense', amount_minor: 200n, currency: 'USD' },
    ]);
    expect(s.get('INR')!.gross_expense).toBe(100n);
    expect(s.get('USD')!.gross_expense).toBe(200n);
  });
  it('budget progress', () => {
    expect(budgetProgress(1000n, 1250n)).toEqual({ spent: 1250n, remaining: -250n, percentUsed: 125, over: true });
  });
});
