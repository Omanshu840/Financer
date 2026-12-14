import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { budgetProgress, majorToMinor, minorToMajorString, monthLabel, monthStartDate } from '@ft/domain';
import { Icon, categoryIcon } from '../components/Icon';
import { Money } from '../components/Money';
import { Empty, ErrorBanner, Modal, PageHead, Skeleton } from '../components/ui';
import { navigate } from '../router';
import { useApp } from '../state';
import { api } from '../services/api';
import { useAccounts, useBudgetStatus, useCategories, useIntegration, useTz } from '../services/queries';
import type { Account } from '../services/types';
import { MonthPicker } from './Home';

// ---------------------------------------------------------------------------
export function Budgets() {
  const { month, showToast } = useApp();
  const { currency } = useTz();
  const qc = useQueryClient();
  const budgets = useBudgetStatus(month);
  const cats = useCategories().data ?? [];
  const [editing, setEditing] = useState<{ category_id: string; amount: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (v: { category_id: string; amount: string }) => {
      const minor = majorToMinor(v.amount, currency);
      if (minor === null || minor <= 0n) throw new Error('Enter a budget greater than zero.');
      return api.saveBudget(v.category_id, monthStartDate(month), minor.toString(), currency);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['budgets'] }); setEditing(null); showToast({ message: 'Budget saved' }); },
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteBudget(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['budgets'] }); setEditing(null); },
  });

  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); if (editing) save.mutate(editing); };

  return (
    <>
      <PageHead title="Budgets" back="/more" action={<MonthPicker light={false} />} />
      <div className="pad">
        <p className="small muted" style={{ marginTop: 0 }}>{monthLabel(month)} · spent uses net spending (linked refunds reduce their category; unlinked refunds stay unallocated).</p>
        <ErrorBanner error={budgets.error} />
        {budgets.isLoading ? <Skeleton n={4} /> : (budgets.data?.length ?? 0) === 0 ? (
          <Empty icon="target">No budgets for {monthLabel(month)}.</Empty>
        ) : (
          <div className="stack">
            {budgets.data!.map((b) => {
              const p = budgetProgress(BigInt(b.budget), BigInt(b.spent));
              return (
                <button key={b.budget_id} className="panel" style={{ border: 0, textAlign: 'left', width: '100%' }}
                  onClick={() => setEditing({ category_id: b.category_id, amount: minorToMajorString(b.budget, b.currency) })} aria-label={`Edit ${b.name} budget`}>
                  <div className="spread">
                    <span className="row-flex"><span className="row__icon" style={{ width: 36, height: 36 }}><Icon name={categoryIcon(b.icon)} size={18} /></span><b>{b.name}</b></span>
                    <span className="small muted num">{p.percentUsed.toFixed(0)}%</span>
                  </div>
                  <div className="progress mt" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(p.percentUsed))} aria-label={`${b.name}: ${p.percentUsed.toFixed(0)}% used`}>
                    <div className={`progress__bar ${p.over ? 'progress__bar--over' : p.percentUsed >= 85 ? 'progress__bar--near' : ''}`} style={{ width: `${Math.min(100, p.percentUsed)}%` }} />
                  </div>
                  <div className="spread small mt" style={{ marginTop: 8 }}>
                    <span className="muted">Spent <Money minor={b.spent} currency={b.currency} size="s" /> of <Money minor={b.budget} currency={b.currency} size="s" /></span>
                    {p.over ? (
                      <span style={{ color: 'var(--bad)', fontWeight: 600 }}><Icon name="alert" size={14} /> Over by <Money minor={(-p.remaining).toString()} currency={b.currency} size="s" /></span>
                    ) : (
                      <span><Money minor={p.remaining.toString()} currency={b.currency} size="s" /> left</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
        <button className="pill pill--dark mt" style={{ width: '100%' }} onClick={() => setEditing({ category_id: cats[0]?.id ?? '', amount: '' })}><Icon name="plus" /> Add budget</button>
      </div>
      {editing && (
        <Modal title="Monthly budget" onClose={() => setEditing(null)}>
          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="b-cat">Category</label>
              <select id="b-cat" className="select" value={editing.category_id} onChange={(e) => setEditing({ ...editing, category_id: e.target.value })}>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="b-amt">Amount for {monthLabel(month)} ({currency})</label>
              <input id="b-amt" className="input num" inputMode="decimal" value={editing.amount} onChange={(e) => setEditing({ ...editing, amount: e.target.value })} aria-invalid={!!err} />
              {err && <span className="error-text" role="alert">{err}</span>}
            </div>
            <button className="pill pill--dark" style={{ width: '100%' }} disabled={save.isPending}>Save</button>
            {budgets.data?.find((b) => b.category_id === editing.category_id) && (
              <button type="button" className="pill pill--danger mt" style={{ width: '100%' }}
                onClick={() => del.mutate(budgets.data!.find((b) => b.category_id === editing.category_id)!.budget_id)}>
                <Icon name="trash" /> Remove budget
              </button>
            )}
          </form>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
const TYPES: Account['account_type'][] = ['bank', 'credit_card', 'wallet', 'cash', 'unknown'];
const TYPE_LABEL: Record<Account['account_type'], string> = { bank: 'Bank', credit_card: 'Credit card', wallet: 'Wallet', cash: 'Cash', unknown: 'Unknown' };

export function Accounts() {
  const accounts = useAccounts();
  const qc = useQueryClient();
  const { showToast } = useApp();
  const [edit, setEdit] = useState<Partial<Account> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (a: Partial<Account>) => {
      if (!a.name?.trim()) throw new Error('Name is required.');
      if (a.masked_identifier && !/^\d{3,4}$/.test(a.masked_identifier)) throw new Error('Use only the last 3–4 digits.');
      return api.saveAccount({ ...a, name: a.name.trim(), masked_identifier: a.masked_identifier || null });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['accounts'] }); setEdit(null); showToast({ message: 'Account saved' }); },
    onError: (e) => setErr(e instanceof Error ? e.message : String(e)),
  });
  return (
    <>
      <PageHead title="Accounts" back="/more" />
      <div className="pad">
        <p className="small muted" style={{ marginTop: 0 }}>Accounts are identified only by partial numbers. Balances are not shown — capture is not complete account activity.</p>
        <ErrorBanner error={accounts.error} />
        {accounts.isLoading ? <Skeleton n={3} /> : (
          <div className="list">
            {(accounts.data ?? []).map((a) => (
              <button key={a.id} className="row" onClick={() => { setErr(null); setEdit(a); }} style={{ opacity: a.archived_at ? 0.5 : 1 }}>
                <span className="row__icon" aria-hidden="true"><Icon name={a.account_type === 'credit_card' ? 'card' : a.account_type === 'bank' ? 'bank' : 'wallet'} /></span>
                <span>
                  <span className="row__title" style={{ display: 'block' }}>{a.name}</span>
                  <span className="row__sub">{TYPE_LABEL[a.account_type]}{a.institution ? ` · ${a.institution}` : ''}{a.archived_at ? ' · archived' : ''}</span>
                </span>
                <span className="row__amount num faint">{a.masked_identifier ? `••${a.masked_identifier}` : ''}</span>
              </button>
            ))}
          </div>
        )}
        <button className="pill pill--dark mt" style={{ width: '100%' }} onClick={() => { setErr(null); setEdit({ account_type: 'bank', currency: 'INR' }); }}><Icon name="plus" /> Add account</button>
      </div>
      {edit && (
        <Modal title={edit.id ? 'Edit account' : 'New account'} onClose={() => setEdit(null)}>
          <form onSubmit={(e) => { e.preventDefault(); save.mutate(edit); }}>
            <div className="field"><label htmlFor="ac-n">Name</label><input id="ac-n" className="input" value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={80} /></div>
            <div className="grid-2">
              <div className="field">
                <label htmlFor="ac-t">Type</label>
                <select id="ac-t" className="select" value={edit.account_type} onChange={(e) => setEdit({ ...edit, account_type: e.target.value as Account['account_type'] })}>
                  {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                </select>
              </div>
              <div className="field"><label htmlFor="ac-m">Last 4 digits</label><input id="ac-m" className="input num" inputMode="numeric" maxLength={4} value={edit.masked_identifier ?? ''} onChange={(e) => setEdit({ ...edit, masked_identifier: e.target.value.replace(/\D/g, '') })} /></div>
            </div>
            <div className="field"><label htmlFor="ac-i">Institution / sender</label><input id="ac-i" className="input" value={edit.institution ?? ''} onChange={(e) => setEdit({ ...edit, institution: e.target.value || null })} maxLength={60} /></div>
            {err && <div className="banner banner--bad" role="alert">{err}</div>}
            <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={save.isPending}>Save</button>
            {edit.id && (
              <button type="button" className="pill mt" style={{ width: '100%' }} onClick={() => save.mutate({ ...edit, archived_at: edit.archived_at ? null : new Date().toISOString() })}>
                {edit.archived_at ? 'Unarchive' : 'Archive'}
              </button>
            )}
          </form>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
export function More() {
  const integ = useIntegration().data;
  const soonest = integ?.tokens.filter((t) => !t.revoked_at && new Date(t.expires_at) > new Date()).sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0];
  const expiringSoon = soonest && new Date(soonest.expires_at).getTime() - Date.now() < 14 * 86400e3;
  const items = [
    { to: '/review', icon: 'scan', title: 'Review', sub: integ?.open_reviews ? `${integ.open_reviews} capture(s) to check` : 'Nothing to review' },
    { to: '/budgets', icon: 'target', title: 'Budgets', sub: 'Monthly category limits' },
    { to: '/accounts', icon: 'bank', title: 'Accounts', sub: 'Cards, banks, wallets' },
    { to: '/integrations', icon: 'phone', title: 'SMS capture', sub: expiringSoon ? 'Token expiring soon — renew' : `${integ?.tokens.filter((t) => !t.revoked_at).length ?? 0} active device token(s)` },
    { to: '/categories', icon: 'pie', title: 'Category share', sub: 'Bubble view' },
    { to: '/settings', icon: 'settings', title: 'Settings & data', sub: 'Export, import, diagnostics, sign out' },
  ];
  return (
    <>
      <PageHead title="More" />
      <div className="pad">
        {expiringSoon && <div className="banner banner--warn" role="status"><Icon name="alert" /> A capture token expires {new Date(soonest!.expires_at).toLocaleDateString()}. Create a replacement and update your Shortcut.</div>}
        <div className="grid-2 mt">
          {items.map((i) => (
            <button key={i.to} className="tile" onClick={() => navigate(i.to)}>
              <span className="tile__head"><span style={{ color: 'var(--ink)', fontWeight: 600, fontSize: '1.05rem' }}>{i.title}</span><span className="tile__icon"><Icon name={i.icon} /></span></span>
              <span className="small muted">{i.sub}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
