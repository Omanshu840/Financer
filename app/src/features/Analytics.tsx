import { useMemo } from 'react';
import { addMonths, monthLabel, monthRange, percentOf, type MonthKey } from '@ft/domain';
import { BubbleChart, type Bubble } from '../components/BubbleChart';
import { Icon, categoryIcon } from '../components/Icon';
import { Delta, Money, pctChange } from '../components/Money';
import { Empty, Skeleton } from '../components/ui';
import { navigate } from '../router';
import { useApp } from '../state';
import { useMonthSummary, useTz } from '../services/queries';
import type { MonthSummary } from '../services/types';
import { MonthPicker } from './Home';

function catTotals(s: MonthSummary | undefined, currency: string) {
  return (s?.categories ?? []).filter((c) => c.currency === currency && BigInt(c.amount) > 0n);
}

export function CategoryGrid({ month, limit }: { month: MonthKey; limit?: number }) {
  const { currency } = useTz();
  const cur = useMonthSummary(month);
  const prev = useMonthSummary(addMonths(month, -1));
  const rows = catTotals(cur.data, currency);
  if (cur.isLoading) return <div className="grid-2"><Skeleton h={108} /><Skeleton h={108} /></div>;
  if (!rows.length) return <Empty icon="pie">No confirmed spending in {monthLabel(month)}.</Empty>;
  return (
    <div className="grid-2">
      {(limit ? rows.slice(0, limit) : rows).map((c) => {
        const p = catTotals(prev.data, currency).find((x) => x.category_id === c.category_id);
        const change = prev.data ? pctChange(BigInt(c.amount), BigInt(p?.amount ?? '0')) : null;
        const range = monthRange(month, 'UTC');
        return (
          <button key={c.category_id ?? 'none'} className="tile" onClick={() => navigate(`/transactions?category=${c.category_id ?? ''}&from=${range.start.toISOString().slice(0, 7)}`)}>
            <span className="tile__head">
              <span>{c.name}</span>
              <span className="tile__icon"><Icon name={categoryIcon(c.icon)} /></span>
            </span>
            <span>
              <Money minor={c.amount} currency={currency} size="m" />
              <span style={{ display: 'block', marginTop: 6 }}><Delta value={change} /></span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function Categories({ query }: { query: URLSearchParams }) {
  const { month: globalMonth } = useApp();
  const { currency } = useTz();
  const m = query.get('m')?.split('-').map(Number);
  const month: MonthKey = m && m.length === 2 ? { year: m[0]!, month: m[1]! } : globalMonth;
  const s = useMonthSummary(month);
  const cur = s.data?.currencies.find((c) => c.currency === currency);
  const rows = catTotals(s.data, currency);
  const total = rows.reduce((a, c) => a + BigInt(c.amount), 0n);
  const bubbles: Bubble[] = useMemo(() => {
    const sorted = [...rows].sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : -1));
    const head = sorted.slice(0, 6);
    const tail = sorted.slice(6);
    const items: Bubble[] = head.map((c) => ({ id: c.category_id ?? 'none', name: c.name, icon: c.icon, amount: BigInt(c.amount), pct: percentOf(BigInt(c.amount), total) }));
    if (tail.length) {
      const amt = tail.reduce((a, c) => a + BigInt(c.amount), 0n);
      items.push({ id: 'other-folded', name: 'Other', icon: 'dots', amount: amt, pct: percentOf(amt, total) });
    }
    return items;
  }, [rows, total]);
  const range = monthRange(month, 'UTC');

  return (
    <>
      <section className="hero hero--blue" style={{ paddingBottom: 56 }} aria-label={`Category share, ${monthLabel(month)}`}>
        <div className="hero__top">
          <button className="glass-btn" onClick={() => (window.history.length > 1 ? window.history.back() : navigate('/'))} aria-label="Back"><Icon name="back" /></button>
          <span className="small" style={{ opacity: 0.85 }}>{monthLabel(month)}</span>
          <MonthPicker />
        </div>
        {s.isLoading ? <div style={{ height: 380 }} /> : bubbles.length ? (
          <BubbleChart items={bubbles} currency={currency} onSelect={(b) => b.id !== 'other-folded' && navigate(`/transactions?category=${b.id === 'none' ? '' : b.id}&from=${range.start.toISOString().slice(0, 7)}`)} />
        ) : <p className="hero__label" style={{ margin: '120px 0' }}>No confirmed spending this month.</p>}
      </section>
      <div className="sheet">
        <section className="section">
          <div className="section__head">
            <h2 className="section__title">Expenses</h2>
            <button className="link-btn" onClick={() => navigate('/transactions?kind=expense')}>View All</button>
          </div>
          <div style={{ textAlign: 'center', margin: '8px 0 20px' }}>
            <Money minor={cur?.net_spending ?? '0'} currency={currency} size="l" />
            <div className="small faint" style={{ marginTop: 6 }}>net spending · gross <Money minor={cur?.gross_expense ?? '0'} currency={currency} size="s" /></div>
          </div>
          <CategoryGrid month={month} />
        </section>
      </div>
    </>
  );
}
