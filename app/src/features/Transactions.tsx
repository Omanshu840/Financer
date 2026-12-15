import { useEffect, useMemo, useRef, useState } from 'react';
import { monthLabel, monthRange, parseMonthStart } from '@ft/domain';
import { Icon } from '../components/Icon';
import { TxnRow } from '../components/TxnRow';
import { Empty, ErrorBanner, Modal, PageHead, Skeleton } from '../components/ui';
import { dayKey } from '../components/format';
import { navigate } from '../router';
import { useApp } from '../state';
import { useAccounts, useCategories, useMerchants, useTransactions, useTz } from '../services/queries';
import type { TxnFilters } from '../services/api';
import type { Txn } from '../services/types';
import { AddTransaction } from './AddTransaction';

export function Transactions({ query }: { query: URLSearchParams }) {
  const { tz } = useTz();
  const { pendingDrafts } = useApp();
  const cats = useCategories().data;
  const accounts = useAccounts().data;
  const merchants = useMerchants().data;
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [kind, setKind] = useState<string | null>(query.get('kind'));
  const [status, setStatus] = useState<TxnFilters['status']>((query.get('status') as TxnFilters['status']) ?? null);
  const [source, setSource] = useState<string | null>(query.get('source'));
  const [category, setCategory] = useState<string | null>(query.get('category') || null);
  const [account, setAccount] = useState<string | null>(query.get('account') || null);
  const [month, setMonth] = useState<string | null>(query.get('from'));
  const [showDeleted, setShowDeleted] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const range = month ? monthRange(parseMonthStart(month + '-01'), tz) : null;
  const filters: TxnFilters = {
    kind, status, source, category_id: category, account_id: account, q: debounced,
    merchant_ids: debounced ? merchants?.filter((m) => m.canonical_name.toLowerCase().includes(debounced.toLowerCase())).map((m) => m.id) : undefined,
    from: range?.start.toISOString() ?? null, to: range?.end.toISOString() ?? null, includeDeleted: showDeleted,
  };
  const list = useTransactions(filters);

  const rows: Txn[] = useMemo(() => {
    const server = list.data?.pages.flat() ?? [];
    const pending: Txn[] = pendingDrafts.map((d) => ({
      ...(d.payload as unknown as Txn), id: d.id, pending: true, status: 'confirmed', source: 'manual', revision: 0, deleted_at: null,
      created_at: d.created_at, date_precision: 'exact', date_source: 'user',
    }));
    return [...pending, ...server];
  }, [list.data, pendingDrafts]);

  const groups = useMemo(() => {
    const out: Array<{ day: string; items: Txn[] }> = [];
    for (const t of rows) {
      const d = t.pending ? 'Pending sync' : dayKey(t.occurred_at, tz);
      const last = out[out.length - 1];
      if (last?.day === d) last.items.push(t);
      else out.push({ day: d, items: [t] });
    }
    return out;
  }, [rows, tz]);

  // Infinite scroll sentinel
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage());
    io.observe(el);
    return () => io.disconnect();
  }, [list.hasNextPage, list.isFetchingNextPage, list.fetchNextPage]);

  const activeCount = [category, account, month, source, showDeleted ? 'x' : null].filter(Boolean).length;
  const chip = <T,>(label: string, value: T, current: T, set: (v: T) => void, none: T) => (
    <button className="fchip" aria-pressed={current === value} onClick={() => set(current === value ? none : value)}>{label}</button>
  );

  return (
    <>
      <PageHead title="Transactions" action={<button className="icon-btn" style={{ background: 'var(--ink)', color: '#fff' }} onClick={() => setAdding(true)} aria-label="Add transaction"><Icon name="plus" /></button>} />
      <div className="pad stack">
        <div className="row-flex">
          <div className="search" style={{ flex: 1 }}>
            <Icon name="search" size={18} />
            <input className="input" type="search" placeholder="Search merchant or notes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search transactions" />
          </div>
          <button className="icon-btn" style={{ width: 44, height: 44, position: 'relative' }} onClick={() => setFiltersOpen(true)} aria-label={`Filters${activeCount ? `, ${activeCount} active` : ''}`}>
            <Icon name="filter" />
            {activeCount > 0 && <span className="badge" style={{ position: 'absolute', top: -2, right: -2, background: 'var(--ink)', color: '#fff' }}>{activeCount}</span>}
          </button>
        </div>
        <div className="chips" role="group" aria-label="Quick filters">
          {chip('Expenses', 'expense', kind, setKind, null)}
          {chip('Income', 'income', kind, setKind, null)}
          {chip('Refunds', 'refund', kind, setKind, null)}
          {chip('Transfers', 'transfer', kind, setKind, null)}
          {chip('Needs review', 'review', status, setStatus, null)}
          {chip('Excluded', 'excluded', status, setStatus, null)}
        </div>
        {month && <div className="small muted">Showing {monthLabel(parseMonthStart(month + '-01'))} · <button className="link-btn" style={{ minHeight: 0, padding: 0 }} onClick={() => setMonth(null)}>clear</button></div>}
      </div>
      <div className="sheet" style={{ paddingTop: 4 }}>
        <ErrorBanner error={list.error} />
        {list.isLoading ? <Skeleton n={6} /> : rows.length === 0 ? <Empty icon="search">No transactions match.</Empty> : (
          groups.map((g) => (
            <section key={g.day} aria-label={g.day}>
              <h2 className="day-head">{g.day}</h2>
              <div className="list">
                {g.items.map((t) => (
                  <div key={t.id} style={{ opacity: t.deleted_at ? 0.5 : 1 }}>
                    <TxnRow t={t} tz={tz} categories={cats} merchants={merchants} onClick={t.pending ? undefined : () => navigate(`/transactions/${t.id}`)} />
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
        <div ref={sentinel} style={{ height: 1 }} />
        {list.isFetchingNextPage && <Skeleton n={2} />}
        {list.hasNextPage && !list.isFetchingNextPage && <button className="pill mt" style={{ width: '100%' }} onClick={() => list.fetchNextPage()}>Load more</button>}
      </div>

      {filtersOpen && (
        <Modal title="Filters" onClose={() => setFiltersOpen(false)}>
          <div className="field">
            <label htmlFor="f-month">Month</label>
            <input id="f-month" type="month" className="input" value={month ?? ''} onChange={(e) => setMonth(e.target.value || null)} />
          </div>
          <div className="field">
            <label htmlFor="f-cat">Category</label>
            <select id="f-cat" className="select" value={category ?? ''} onChange={(e) => setCategory(e.target.value || null)}>
              <option value="">All</option>
              {cats?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-acct">Account</label>
            <select id="f-acct" className="select" value={account ?? ''} onChange={(e) => setAccount(e.target.value || null)}>
              <option value="">All</option>
              {accounts?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div className="field">
            <span className="label">Source</span>
            <div className="chips">
              {chip('SMS', 'sms', source, setSource, null)}
              {chip('Manual', 'manual', source, setSource, null)}
              {chip('CSV', 'csv', source, setSource, null)}
            </div>
          </div>
          <label className="row-flex" style={{ minHeight: 44 }}>
            <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} style={{ width: 22, height: 22 }} />
            Show deleted transactions
          </label>
          <div className="row-flex mt">
            <button className="pill" style={{ flex: 1 }} onClick={() => { setCategory(null); setAccount(null); setMonth(null); setSource(null); setShowDeleted(false); }}>Reset</button>
            <button className="pill pill--dark" style={{ flex: 1 }} onClick={() => setFiltersOpen(false)}>Done</button>
          </div>
        </Modal>
      )}
      {adding && <AddTransaction onClose={() => setAdding(false)} />}
    </>
  );
}
