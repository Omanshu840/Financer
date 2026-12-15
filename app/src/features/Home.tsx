import { useEffect, useMemo, useState } from 'react';
import { addMonths, monthLabel, monthRange, monthStartDate, parseMonthStart } from '@ft/domain';
import { AreaChart, type AreaPoint } from '../components/AreaChart';
import { Icon } from '../components/Icon';
import { Money, pctChange } from '../components/Money';
import { TxnRow } from '../components/TxnRow';
import { Empty, ErrorBanner, Skeleton } from '../components/ui';
import { navigate } from '../router';
import { useApp } from '../state';
import { useCategories, useMerchants, useMonthSeries, useMonthSummary, useProfile, useTransactions, useTz } from '../services/queries';
import type { Kind } from '../services/types';
import { AddTransaction } from './AddTransaction';
import { CategoryGrid } from './Analytics';

export function MonthPicker({ light = true }: { light?: boolean }) {
  const { month, setMonth } = useApp();
  return (
    <label className={light ? 'glass-btn' : 'icon-btn'} style={{ cursor: 'pointer', position: 'relative', overflow: 'hidden' }}>
      <Icon name="calendar" />
      <span className="sr-only">Reporting month: {monthLabel(month)}</span>
      <input
        type="month"
        value={monthStartDate(month).slice(0, 7)}
        onChange={(e) => e.target.value && setMonth(parseMonthStart(e.target.value + '-01'))}
        style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
      />
    </label>
  );
}

type Mode = 'expense' | 'income';
const N = 6;
const ADD: Array<{ kind: Kind; label: string; icon: string }> = [
  { kind: 'expense', label: 'Expense', icon: 'up' },
  { kind: 'income', label: 'Income', icon: 'down' },
  { kind: 'refund', label: 'Refund', icon: 'undo' },
  { kind: 'transfer', label: 'Transfer', icon: 'swap' },
];

/** Home: this month's spending or income, its trend, and where it went. */
export function Home() {
  const { month, pendingDrafts } = useApp();
  const { tz, currency } = useTz();
  const profile = useProfile().data;
  const [mode, setMode] = useState<Mode>('expense');
  const [sel, setSel] = useState(N - 1);
  const [adding, setAdding] = useState<Kind | null>(null);
  const series = useMonthSeries(month, N);
  const merchants = useMerchants().data;
  const cats = useCategories().data;
  useEffect(() => setSel(N - 1), [month.year, month.month]);

  const points: AreaPoint[] = useMemo(() => Array.from({ length: N }, (_, i) => {
    const m = addMonths(month, i - (N - 1));
    const row = series.data?.find((p) => p.bucket.startsWith(`${m.year}-${String(m.month).padStart(2, '0')}`));
    return {
      key: `${m.year}-${m.month}`, label: monthLabel(m, 'short'), long: monthLabel(m),
      value: BigInt(mode === 'expense' ? row?.net_spending ?? '0' : row?.income ?? '0'),
    };
  }), [series.data, month, mode]);

  const selMonth = addMonths(month, sel - (N - 1));
  const selSummary = useMonthSummary(selMonth);
  const curr = points[sel]?.value ?? 0n;
  const change = sel > 0 ? pctChange(curr, points[sel - 1]!.value) : null;
  const top = (selSummary.data?.merchants ?? []).filter((m) => m.currency === currency && BigInt(m.amount) > 0n);
  const range = monthRange(selMonth, tz);
  const income = useTransactions({ kind: 'income', from: range.start.toISOString(), to: range.end.toISOString() }, { enabled: mode === 'income' });
  const reviews = selSummary.data?.open_reviews ?? 0;
  const others = (selSummary.data?.currencies ?? []).filter((c) => c.currency !== currency);
  const initial = (profile?.display_name ?? 'U').slice(0, 1).toUpperCase();

  return (
    <>
      <section className="hero hero--blue" aria-label={mode === 'expense' ? 'Expenses' : 'Income'}>
        <div className="hero__top">
          <button className="avatar" onClick={() => navigate('/settings')} aria-label="Settings">{initial}</button>
          <div className="row-flex">
            <MonthPicker />
            <button className="glass-btn" onClick={() => navigate('/review')} aria-label={`Review queue, ${reviews} open`}>
              <Icon name="bell" />
              {reviews > 0 && <span className="dot" aria-hidden="true">{reviews}</span>}
            </button>
          </div>
        </div>
        <div className="segmented" role="group" aria-label="Show" style={{ marginTop: 14 }}>
          <button aria-pressed={mode === 'expense'} onClick={() => setMode('expense')}><Icon name="wallet" size={18} /> Expenses</button>
          <button aria-pressed={mode === 'income'} onClick={() => setMode('income')}><Icon name="card" size={18} /> Income</button>
        </div>
        <p className="hero__label">{mode === 'expense' ? 'Net spending' : 'Income'} · {monthLabel(selMonth)}</p>
        <div className="hero__amount">
          {series.isLoading ? <span className="amount amount--xl" style={{ opacity: 0.4 }}>…</span> : <Money minor={curr} currency={currency} size="xl" />}
        </div>
        <div className="hero__sub">
          <span className="chip">
            {change === null ? 'First month of data' : <><span aria-hidden="true">{change >= 0 ? '↗' : '↘'}</span> {Math.abs(change).toFixed(1)}% vs {monthLabel(addMonths(selMonth, -1), 'short')}</>}
          </span>
        </div>
        {series.isLoading ? <div style={{ height: 200 }} /> : (
          <AreaChart points={points} currency={currency} selected={sel} onSelect={setSel}
            title={`${mode === 'expense' ? 'Net spending' : 'Income'} per month, last ${N} months`} />
        )}
      </section>

      <div className="sheet">
        <ErrorBanner error={series.error} />
        <div className="add-actions" role="group" aria-label="Add a transaction">
          {ADD.map((a) => (
            <button key={a.kind} className="pill" onClick={() => setAdding(a.kind)}><Icon name={a.icon} size={18} /> {a.label}</button>
          ))}
        </div>

        {reviews > 0 && (
          <button className="banner banner--warn mt" style={{ width: '100%', border: 0, textAlign: 'left' }} onClick={() => navigate('/review')}>
            <Icon name="scan" size={18} />
            <span><b>{reviews} capture{reviews === 1 ? '' : 's'} to review.</b> Not counted until confirmed.</span>
          </button>
        )}
        {pendingDrafts.length > 0 && (
          <div className="banner banner--info mt" role="status"><Icon name="upload" size={18} /> {pendingDrafts.length} offline draft{pendingDrafts.length === 1 ? '' : 's'} waiting to sync.</div>
        )}

        {mode === 'expense' ? (
          <>
            <section className="section" aria-labelledby="cat-title">
              <div className="section__head">
                <h2 className="section__title" id="cat-title">Categories</h2>
                <button className="link-btn" onClick={() => navigate(`/categories?m=${selMonth.year}-${selMonth.month}`)}>View all</button>
              </div>
              <CategoryGrid month={selMonth} limit={4} />
            </section>
            <section className="section" aria-labelledby="m-title">
              <div className="section__head"><h2 className="section__title" id="m-title">Top merchants</h2></div>
              {top.length === 0 ? <Empty icon="cart">No merchant spending yet.</Empty> : (
                <div className="list">
                  {top.slice(0, 6).map((m, i) => (
                    <div key={i} className="row">
                      <span className="row__icon" aria-hidden="true">{m.name.slice(0, 1).toUpperCase()}</span>
                      <span style={{ minWidth: 0 }}>
                        <span className="row__title" style={{ display: 'block' }}>{m.name}</span>
                        <span className="row__sub">{m.count} purchase{m.count === 1 ? '' : 's'}</span>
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
        {others.length > 0 && (
          <p className="note">
            Other currencies (never converted):{' '}
            {others.map((o) => <span key={o.currency} style={{ marginRight: 10 }}><Money minor={mode === 'expense' ? o.net_spending : o.income} currency={o.currency} size="s" /></span>)}
          </p>
        )}
        <p className="note">Net spending = your confirmed expenses − refunds (your share only for split bills). Transfers and items under review are excluded.</p>
      </div>
      {adding && <AddTransaction initialKind={adding} onClose={() => setAdding(null)} />}
    </>
  );
}
