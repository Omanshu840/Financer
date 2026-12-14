import { useEffect, useMemo, useState } from 'react';
import { addMonths, monthLabel, monthRange, percentOf, type MonthKey } from '@ft/domain';
import { AreaChart, type AreaPoint } from '../components/AreaChart';
import { BubbleChart, type Bubble } from '../components/BubbleChart';
import { Icon, categoryIcon } from '../components/Icon';
import { Delta, Money, pctChange } from '../components/Money';
import { Empty, ErrorBanner, Skeleton } from '../components/ui';
import { TxnRow } from '../components/TxnRow';
import { navigate } from '../router';
import { useApp } from '../state';
import { useCategories, useMerchants, useMonthSeries, useMonthSummary, useTransactions, useTz } from '../services/queries';
import type { MonthSummary } from '../services/types';
import { MonthPicker } from './Home';

type Mode = 'expense' | 'income';
const N = 6;

function catTotals(s: MonthSummary | undefined, currency: string) {
  return (s?.categories ?? []).filter((c) => c.currency === currency && BigInt(c.amount) > 0n);
}

function CategoryGrid({ month, limit }: { month: MonthKey; limit?: number }) {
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

export function Analytics() {
  const { month } = useApp();
  const { tz, currency } = useTz();
  const [mode, setMode] = useState<Mode>('expense');
  const [sel, setSel] = useState(N - 1);
  const series = useMonthSeries(month, N);
  const merchants = useMerchants().data;
  const cats = useCategories().data;
  useEffect(() => setSel(N - 1), [month.year, month.month]);

  const points: AreaPoint[] = useMemo(() => {
    return Array.from({ length: N }, (_, i) => {
      const m = addMonths(month, i - (N - 1));
      const row = series.data?.find((p) => p.bucket.startsWith(`${m.year}-${String(m.month).padStart(2, '0')}`));
      return {
        key: `${m.year}-${m.month}`,
        label: monthLabel(m, 'short'),
        long: monthLabel(m),
        value: BigInt(mode === 'expense' ? row?.net_spending ?? '0' : row?.income ?? '0'),
      };
    });
  }, [series.data, month, mode]);

  const selMonth = addMonths(month, sel - (N - 1));
  const selSummary = useMonthSummary(selMonth);
  const curr = points[sel]?.value ?? 0n;
  const change = sel > 0 ? pctChange(curr, points[sel - 1]!.value) : null;
  const top = (selSummary.data?.merchants ?? []).filter((m) => m.currency === currency && BigInt(m.amount) > 0n);
  const range = monthRange(selMonth, tz);
  const income = useTransactions({ kind: 'income', from: range.start.toISOString(), to: range.end.toISOString() }, { enabled: mode === 'income' });

  return (
    <>
      <section className="hero hero--orange" aria-label={mode === 'expense' ? 'Expenses' : 'Income'}>
        <div className="segmented" role="group" aria-label="Show">
          <button aria-pressed={mode === 'income'} onClick={() => setMode('income')}><Icon name="card" /> Income</button>
          <button aria-pressed={mode === 'expense'} onClick={() => setMode('expense')}><Icon name="wallet" /> Expenses</button>
        </div>
        <div className="spread" style={{ marginTop: 20, alignItems: 'flex-end' }}>
          <div>
            <span className="chip">
              {change === null ? monthLabel(selMonth) : <><span aria-hidden="true">{change >= 0 ? '↗' : '↘'}</span> {Math.abs(change).toFixed(2)}% vs {monthLabel(addMonths(selMonth, -1), 'short')}</>}
            </span>
            <div className="hero__amount" style={{ marginTop: 14 }}>
              <Money minor={curr} currency={currency} size="xl" />
            </div>
            <span className="sr-only">{mode === 'expense' ? 'Net spending' : 'Income'} for {monthLabel(selMonth)}</span>
          </div>
          <MonthPicker />
        </div>
        {series.isLoading ? <div style={{ height: 230 }} /> : (
          <AreaChart points={points} currency={currency} selected={sel} onSelect={setSel}
            title={`${mode === 'expense' ? 'Net spending' : 'Income'} per month, last ${N} months`} />
        )}
      </section>

      <div className="sheet">
        <ErrorBanner error={series.error} />
        {mode === 'expense' ? (
          <>
            <section className="section" aria-labelledby="cat-title">
              <div className="section__head">
                <h2 className="section__title" id="cat-title">Categories</h2>
                <button className="link-btn" onClick={() => navigate(`/categories?m=${selMonth.year}-${selMonth.month}`)}>View All</button>
              </div>
              <CategoryGrid month={selMonth} limit={4} />
            </section>
            <section className="section" aria-labelledby="m-title">
              <div className="section__head"><h2 className="section__title" id="m-title">Top merchants</h2></div>
              {top.length === 0 ? <Empty icon="cart">No merchant spending yet.</Empty> : (
                <div className="list">
                  {top.slice(0, 6).map((m, i) => (
                    <div key={i} className="row" style={{ gridTemplateColumns: '44px 1fr auto' }}>
                      <span className="row__icon" aria-hidden="true">{m.name.slice(0, 1)}</span>
                      <span>
                        <span className="row__title" style={{ display: 'block', fontStyle: m.resolved ? undefined : 'italic' }}>{m.name}</span>
                        <span className="row__sub">{m.count} purchase{m.count === 1 ? '' : 's'}{!m.resolved && ' · unresolved descriptor'}</span>
                      </span>
                      <span className="row__amount"><Money minor={m.amount} currency={currency} size="s" /></span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : (
          <section className="section" aria-labelledby="inc-title">
            <div className="section__head"><h2 className="section__title" id="inc-title">Income · {monthLabel(selMonth, 'short')}</h2></div>
            {income.isLoading ? <Skeleton n={3} /> : (income.data?.pages.flat().length ?? 0) === 0 ? <Empty icon="down">No income recorded.</Empty> : (
              <div className="list">
                {income.data!.pages.flat().map((t) => <TxnRow key={t.id} t={t} tz={tz} categories={cats} merchants={merchants} onClick={() => navigate(`/transactions/${t.id}`)} />)}
              </div>
            )}
          </section>
        )}
        <p className="note">Net spending = confirmed expenses − refunds. Transfers and items under review are excluded.</p>
      </div>
    </>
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
          <button className="glass-btn" onClick={() => (window.history.length > 1 ? window.history.back() : navigate('/analytics'))} aria-label="Back"><Icon name="back" /></button>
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
