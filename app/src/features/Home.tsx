import { useState } from 'react';
import { addMonths, budgetProgress, monthLabel, monthStartDate, parseMonthStart } from '@ft/domain';
import { Icon } from '../components/Icon';
import { Money, pctChange } from '../components/Money';
import { TxnRow } from '../components/TxnRow';
import { Empty, ErrorBanner, Skeleton } from '../components/ui';
import { relTime } from '../components/format';
import { navigate } from '../router';
import { useApp } from '../state';
import {
  useAccounts, useBudgetStatus, useCategories, useFriendBalances, useIntegration, useMerchants, useMonthSummary, useProfile, useRecent, useTz,
} from '../services/queries';
import { AddTransaction } from './AddTransaction';
import type { Kind } from '../services/types';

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

export function Home() {
  const { month, pendingDrafts } = useApp();
  const { tz, currency } = useTz();
  const profile = useProfile().data;
  const summary = useMonthSummary(month);
  const prev = useMonthSummary(addMonths(month, -1));
  const recent = useRecent(6);
  const cats = useCategories().data;
  const merchants = useMerchants().data;
  const accounts = (useAccounts().data ?? []).filter((a) => !a.archived_at);
  const budgets = useBudgetStatus(month);
  const integ = useIntegration().data;
  const friendTotals = useFriendBalances().data?.totals.find((x) => x.currency === currency);
  const [adding, setAdding] = useState<Kind | null>(null);

  const cur = summary.data?.currencies.find((c) => c.currency === currency);
  const others = summary.data?.currencies.filter((c) => c.currency !== currency) ?? [];
  const prevCur = prev.data?.currencies.find((c) => c.currency === currency);
  const net = BigInt(cur?.net_spending ?? '0');
  const change = prev.data ? pctChange(net, BigInt(prevCur?.net_spending ?? '0')) : null;
  const reviews = summary.data?.open_reviews ?? 0;
  const lastCapture = integ?.devices[0];
  const initial = (profile?.display_name ?? 'U').slice(0, 1).toUpperCase();
  const stale = summary.isError && summary.data;

  return (
    <>
      <section className="hero hero--blue" aria-labelledby="home-title">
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
        <p className="hero__label" id="home-title">Net spending · {monthLabel(month)}</p>
        <div className="hero__amount">
          {summary.isLoading ? <span className="amount amount--xl" style={{ opacity: 0.4 }}>…</span> : <Money minor={net} currency={currency} size="xl" />}
        </div>
        <div className="hero__sub">
          <span className="chip">
            {change === null ? 'First month of data' : <><span aria-hidden="true">{change >= 0 ? '↗' : '↘'}</span> {Math.abs(change).toFixed(2)}% vs last month</>}
          </span>
        </div>
        <div className="card-stack" aria-label="Accounts">
          {(accounts.length ? accounts.slice(0, 3) : [{ id: 'none', name: 'No accounts yet', masked_identifier: null, account_type: 'unknown' as const }]).map((a) => (
            <div key={a.id} className="card-stack__card" aria-hidden={a.id !== accounts[0]?.id}>
              <div className="card-stack__row">
                <span className="num">{a.masked_identifier ? `•••• ${a.masked_identifier}` : a.name}</span>
                <span className="card-stack__brand">{a.account_type === 'credit_card' ? 'CARD' : a.account_type === 'bank' ? 'BANK' : ''}</span>
              </div>
              <div className="small" style={{ opacity: 0.75, marginTop: 4 }}>{a.name}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="sheet">
        {stale && <div className="banner banner--warn" role="status"><Icon name="alert" /> Showing saved data — couldn’t refresh.</div>}
        <ErrorBanner error={!summary.data && summary.error} />

        <div className="pill-actions" style={{ marginTop: 4 }}>
          <button className="pill" onClick={() => setAdding('expense')}><Icon name="up" /> Expense</button>
          <button className="pill pill--round" onClick={() => setAdding('transfer')} aria-label="Add transfer"><Icon name="swap" /></button>
          <button className="pill" onClick={() => setAdding('income')}><Icon name="down" /> Income</button>
        </div>

        <div className="grid-3 mt" role="list" aria-label="Month totals">
          <div className="tile tile--compact" role="listitem">
            <span className="small muted">Spent</span>
            <Money minor={cur?.gross_expense ?? '0'} currency={currency} size="s" />
          </div>
          <div className="tile tile--compact" role="listitem">
            <span className="small muted">Refunds</span>
            <Money minor={cur?.refunds ?? '0'} currency={currency} size="s" />
          </div>
          <div className="tile tile--compact" role="listitem">
            <span className="small muted">Income</span>
            <Money minor={cur?.income ?? '0'} currency={currency} size="s" />
          </div>
        </div>
        {cur && BigInt(cur.paid_for_friends ?? '0') > 0n && (
          <p className="small faint" style={{ margin: '8px 4px 0' }}>
            Spent shows your share only. <Money minor={cur.paid_for_friends!} currency={currency} size="s" /> you paid for friends isn’t counted.
          </p>
        )}
        {friendTotals && (BigInt(friendTotals.owed_to_you) > 0n || BigInt(friendTotals.you_owe) > 0n) && (
          <button className="banner banner--info mt" style={{ width: '100%', border: 0, textAlign: 'left' }} onClick={() => navigate('/friends')}>
            <Icon name="users" />
            <span>
              Friends: you’re owed <b><Money minor={friendTotals.owed_to_you} currency={currency} size="s" /></b>
              {BigInt(friendTotals.you_owe) > 0n && <> · you owe <b><Money minor={friendTotals.you_owe} currency={currency} size="s" /></b></>}
            </span>
          </button>
        )}
        {cur && BigInt(cur.unallocated_refunds) > 0n && (
          <p className="small faint" style={{ margin: '8px 4px 0' }}>
            <Money minor={cur.unallocated_refunds} currency={currency} size="s" /> of refunds not yet linked to a purchase (unallocated).
          </p>
        )}
        {others.length > 0 && (
          <div className="panel mt small">
            Other currencies (never converted or summed):{' '}
            {others.map((o) => <span key={o.currency} style={{ marginRight: 12 }}><Money minor={o.net_spending} currency={o.currency} size="s" /></span>)}
          </div>
        )}

        {reviews > 0 && (
          <button className="banner banner--warn mt" style={{ width: '100%', border: 0, textAlign: 'left' }} onClick={() => navigate('/review')}>
            <Icon name="scan" />
            <span><b>{reviews} capture{reviews === 1 ? '' : 's'} need review.</b> They are not included in totals until confirmed.</span>
          </button>
        )}
        {pendingDrafts.length > 0 && (
          <div className="banner banner--info mt" role="status"><Icon name="upload" /> {pendingDrafts.length} offline draft{pendingDrafts.length === 1 ? '' : 's'} waiting to sync.</div>
        )}

        {(budgets.data?.length ?? 0) > 0 && (
          <section className="section" aria-labelledby="b-title">
            <div className="section__head">
              <h2 className="section__title" id="b-title">Budgets</h2>
              <button className="link-btn" onClick={() => navigate('/budgets')}>View All</button>
            </div>
            <div className="stack">
              {budgets.data!.slice(0, 3).map((b) => {
                const p = budgetProgress(BigInt(b.budget), BigInt(b.spent));
                return (
                  <div key={b.budget_id} className="panel" style={{ padding: 14 }}>
                    <div className="spread small"><b>{b.name}</b><span className="muted num">{p.percentUsed.toFixed(0)}% used{p.over ? ' · Over' : ''}</span></div>
                    <div className="progress mt" style={{ marginTop: 8 }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(p.percentUsed))} aria-label={`${b.name} budget`}>
                      <div className={`progress__bar ${p.over ? 'progress__bar--over' : p.percentUsed >= 85 ? 'progress__bar--near' : ''}`} style={{ width: `${Math.min(100, p.percentUsed)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="section" aria-labelledby="r-title">
          <div className="section__head">
            <h2 className="section__title" id="r-title">Recent Transactions</h2>
            <button className="link-btn" onClick={() => navigate('/transactions')}>View All</button>
          </div>
          {recent.isLoading ? <Skeleton n={4} /> : (recent.data?.length ?? 0) === 0 ? (
            <Empty icon="sms">No transactions yet. Add one, or set up SMS capture in Integrations.</Empty>
          ) : (
            <div className="list">
              {recent.data!.map((t) => <TxnRow key={t.id} t={t} tz={tz} categories={cats} merchants={merchants} onClick={() => navigate(`/transactions/${t.id}`)} />)}
            </div>
          )}
        </section>

        <p className="note">
          Based on captured transactions — not complete bank-account activity.
          {lastCapture ? <> Last capture {relTime(lastCapture.last_received_at)} ({lastCapture.device_id}).</> : ' No SMS captures received yet.'}
        </p>
      </div>
      {adding && <AddTransaction initialKind={adding} onClose={() => setAdding(null)} />}
    </>
  );
}
