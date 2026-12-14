import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { majorToMinor, minorToMajorString } from '@ft/domain';
import { Icon } from '../components/Icon';
import { Money } from '../components/Money';
import { ErrorBanner, PageHead, Skeleton } from '../components/ui';
import { isSplitPayer, TxnRow, merchantName } from '../components/TxnRow';
import { fmtDate, KIND_LABEL, reasonLabel, toLocalInput } from '../components/format';
import { navigate } from '../router';
import { useApp } from '../state';
import { api } from '../services/api';
import { useAccounts, useCategories, useInvalidateFinancial, useMerchants, useTransaction, useTz } from '../services/queries';
import type { Kind, Txn } from '../services/types';
import { localInputToIso } from './AddTransaction';
import { SplitSection } from './Friends';

const PRECISION: Record<Txn['date_precision'], string> = {
  exact: 'Exact time', date_only: 'Date only (no time in message)', received_fallback: 'Fallback: time the capture was received', unknown: 'Unknown',
};

export function TransactionDetail({ id }: { id: string }) {
  const { tz, currency } = useTz();
  const { showToast } = useApp();
  const txn = useTransaction(id);
  const cats = useCategories().data ?? [];
  const accounts = useAccounts().data ?? [];
  const merchants = useMerchants().data ?? [];
  const invalidate = useInvalidateFinancial();
  const sources = useQuery({ queryKey: ['txn', id, 'sources'], queryFn: () => api.sourcesFor(id) });
  const audit = useQuery({ queryKey: ['audit', id], queryFn: () => api.audit(id) });
  const refunds = useQuery({ queryKey: ['refunds', id], queryFn: () => api.refundsFor(id), enabled: txn.data?.kind === 'expense' });
  const review = useQuery({ queryKey: ['txn', id, 'review'], queryFn: () => api.reviewForTransaction(id) });
  const original = useQuery({
    queryKey: ['txn', txn.data?.original_transaction_id],
    queryFn: () => api.transaction(txn.data!.original_transaction_id!),
    enabled: !!txn.data?.original_transaction_id,
  });
  const candidates = useQuery({
    queryKey: ['txn', id, 'candidates', review.data?.candidate_transaction_ids],
    queryFn: () => Promise.all((review.data?.candidate_transaction_ids ?? []).map((c) => api.transaction(c))),
    enabled: (review.data?.candidate_transaction_ids?.length ?? 0) > 0,
  });
  const recentExpenses = useQuery({
    queryKey: ['txns', 'link-candidates'],
    queryFn: () => api.transactions({ kind: 'expense' }, null),
    enabled: txn.data?.kind === 'refund',
  });

  const [form, setForm] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkWarn, setLinkWarn] = useState<string | null>(null);

  const t = txn.data;
  useEffect(() => {
    if (!t) return;
    setForm({
      kind: t.kind, amount: minorToMajorString(t.amount_minor, t.currency), when: toLocalInput(t.occurred_at, tz),
      merchant_id: t.merchant_id ?? '', merchant_label: t.merchant_label ?? '', category_id: t.category_id ?? '',
      account_id: t.account_id ?? '', counterparty_account_id: t.counterparty_account_id ?? '', notes: t.notes ?? '',
    });
  }, [t?.id, t?.revision, tz]); // eslint-disable-line react-hooks/exhaustive-deps

  if (txn.isLoading) return <><PageHead title="Transaction" back="/transactions" /><div className="pad"><Skeleton n={5} /></div></>;
  if (!t) return <><PageHead title="Transaction" back="/transactions" /><div className="pad"><ErrorBanner error={txn.error ?? 'Not found'} /></div></>;

  const set = (k: string) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const minor = majorToMinor(form.amount ?? '', t!.currency);
    if (minor === null) return setErr('Amount must be a number with up to 2 decimals.');
    const next: Record<string, unknown> = {
      kind: form.kind, amount_minor: minor.toString(), merchant_id: form.merchant_id || null,
      merchant_label: form.merchant_id ? null : form.merchant_label || null,
      category_id: form.kind === 'transfer' ? null : form.category_id || null, account_id: form.account_id || null,
      counterparty_account_id: form.kind === 'transfer' ? form.counterparty_account_id || null : null, notes: form.notes || null,
    };
    const iso = form.when ? localInputToIso(form.when, tz) : null;
    const orig = toLocalInput(t!.occurred_at, tz);
    if (form.when !== orig) next.occurred_at = iso;
    const changes: Record<string, unknown> = {};
    const cur: Record<string, unknown> = { ...t, amount_minor: t!.amount_minor };
    for (const [k, v] of Object.entries(next)) if ((cur[k] ?? null) !== v) changes[k] = v;
    if (!Object.keys(changes).length) return showToast({ message: 'No changes' });
    setBusy(true);
    try {
      await api.update(t!.id, t!.revision, changes);
      await invalidate();
      showToast({ message: 'Saved. Original values kept in history.' });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      await txn.refetch();
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<unknown>, msg: string, undo?: () => Promise<unknown>) {
    setErr(null);
    try {
      await fn();
      await invalidate();
      showToast({ message: msg, actionLabel: undo ? 'Undo' : undefined, onAction: undo ? async () => { await undo(); await invalidate(); } : undefined, ms: 7000 });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  }

  async function link(originalId: string | null) {
    setLinkWarn(null);
    try {
      const r = await api.linkRefund(t!.id, originalId);
      await invalidate();
      if (r.over_refunded) setLinkWarn(`Refunds now total more than the original purchase (${r.refunded_total} > ${r.original_amount} minor units). Check for a duplicate refund.`);
      else showToast({ message: originalId ? 'Refund linked' : 'Refund unlinked' });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  }

  const sign = t.kind === 'expense' ? '-' : t.kind === 'transfer' ? null : '+';
  // Your share of a shared expense follows the expense; a transaction you split keeps its amount.
  const shareLocked = !!t.shared_expense_id;
  const amountLocked = shareLocked || isSplitPayer(t);
  const ev = sources.data?.[0];

  return (
    <>
      <PageHead title={KIND_LABEL[t.kind]} back="/transactions" />
      <div className="pad">
        <div style={{ textAlign: 'center', margin: '8px 0 6px' }}>
          <Money minor={t.amount_minor} currency={t.currency} size="l" sign={sign} />
          <div className="muted" style={{ marginTop: 6 }}>{merchantName(t, merchants)} · {fmtDate(t.occurred_at, tz, t.date_precision)}</div>
          <div className="row-flex" style={{ justifyContent: 'center', marginTop: 8, flexWrap: 'wrap' }}>
            <span className={`badge badge--${t.kind}`}>{KIND_LABEL[t.kind]}</span>
            {t.status === 'needs_review' && <span className="badge badge--review">Needs review</span>}
            {t.status === 'excluded' && <span className="badge badge--excluded">Excluded from reports</span>}
            {t.deleted_at && <span className="badge badge--excluded">Deleted</span>}
            <span className="badge">{t.source.toUpperCase()}</span>
          </div>
        </div>
        {t.status === 'needs_review' && review.data?.state === 'open' && (
          <button className="banner banner--warn mt" style={{ width: '100%', border: 0, textAlign: 'left' }} onClick={() => navigate('/review')}>
            <Icon name="scan" /> <span>{reasonLabel(review.data.reason_code)} — resolve in the Review queue. Not counted in totals yet.</span>
          </button>
        )}
        {err && <div className="banner banner--bad mt" role="alert">{err}</div>}

        <SplitSection t={t} />

        <form onSubmit={save} className="mt" aria-label="Edit transaction">
          <div className="kind-picker" role="group" aria-label="Type">
            {(['expense', 'income', 'refund', 'transfer'] as Kind[]).map((k) => (
              <button key={k} type="button" aria-pressed={form.kind === k} disabled={amountLocked && form.kind !== k} onClick={() => setForm((f) => ({ ...f, kind: k }))}>{KIND_LABEL[k]}</button>
            ))}
          </div>
          <div className="grid-2">
            <div className="field"><label htmlFor="d-amt">Amount ({t.currency})</label><input id="d-amt" className="input num" inputMode="decimal" value={form.amount ?? ''} onChange={set('amount')} disabled={amountLocked} /></div>
            <div className="field"><label htmlFor="d-when">Date & time</label><input id="d-when" type="datetime-local" className="input" value={form.when ?? ''} onChange={set('when')} disabled={shareLocked} /></div>
          </div>
          {amountLocked && <div className="small faint" style={{ marginTop: -8, marginBottom: 8 }}>{shareLocked ? 'Amount and date follow the shared expense — edit it above.' : 'Split with friends: change the amount by editing the shared expense.'}</div>}
          <div className="small faint" style={{ marginTop: -8, marginBottom: 12 }}>Date precision: {PRECISION[t.date_precision]} · source: {t.date_source.replace('_', ' ')}</div>
          {form.kind !== 'transfer' && (
            <div className="field">
              <label htmlFor="d-m">Merchant</label>
              <select id="d-m" className="select" value={form.merchant_id ?? ''} onChange={set('merchant_id')}>
                <option value="">Unresolved / custom</option>
                {merchants.map((m) => <option key={m.id} value={m.id}>{m.canonical_name}</option>)}
              </select>
              {!form.merchant_id && <input className="input" aria-label="Merchant label" placeholder="Unknown merchant" value={form.merchant_label ?? ''} onChange={set('merchant_label')} />}
            </div>
          )}
          {form.kind !== 'transfer' && (
            <div className="field">
              <label htmlFor="d-c">Category</label>
              <select id="d-c" className="select" value={form.category_id ?? ''} onChange={set('category_id')}>
                <option value="">None</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}
          <div className="grid-2">
            <div className="field">
              <label htmlFor="d-a">{form.kind === 'transfer' ? 'From' : 'Account'}</label>
              <select id="d-a" className="select" value={form.account_id ?? ''} onChange={set('account_id')}>
                <option value="">Unknown</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            {form.kind === 'transfer' && (
              <div className="field">
                <label htmlFor="d-ca">To</label>
                <select id="d-ca" className="select" value={form.counterparty_account_id ?? ''} onChange={set('counterparty_account_id')}>
                  <option value="">Unknown</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
            )}
          </div>
          <div className="field"><label htmlFor="d-n">Notes</label><textarea id="d-n" className="textarea" value={form.notes ?? ''} onChange={set('notes')} maxLength={1000} /></div>
          <button className="pill pill--dark" style={{ width: '100%' }} disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </form>

        <div className="pill-actions mt" style={{ gridTemplateColumns: '1fr 1fr' }}>
          {t.status !== 'needs_review' && !t.deleted_at && (
            <button className="pill" onClick={() => act(() => api.setExcluded(t.id, t.status !== 'excluded'), t.status === 'excluded' ? 'Included in reports' : 'Excluded from reports',
              () => api.setExcluded(t.id, t.status === 'excluded'))}>
              <Icon name={t.status === 'excluded' ? 'eye' : 'x'} /> {t.status === 'excluded' ? 'Include' : 'Exclude'}
            </button>
          )}
          {t.deleted_at ? (
            shareLocked ? null : <button className="pill" onClick={() => act(() => api.restore(t.id), 'Restored')}><Icon name="undo" /> Restore</button>
          ) : amountLocked ? null : (
            <button className="pill pill--danger" onClick={() => act(() => api.remove(t.id), 'Transaction deleted', () => api.restore(t.id))}><Icon name="trash" /> Delete</button>
          )}
        </div>

        {t.kind === 'refund' && (
          <section className="section">
            <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Refund link</h2>
            {original.data ? (
              <div className="panel">
                <TxnRow t={original.data} tz={tz} categories={cats} merchants={merchants} onClick={() => navigate(`/transactions/${original.data!.id}`)} />
                <button className="pill mt" style={{ width: '100%' }} onClick={() => link(null)}><Icon name="link" /> Unlink</button>
              </div>
            ) : (
              <div className="panel">
                <p className="small muted" style={{ marginTop: 0 }}>Unlinked refunds reduce net spending but stay unallocated (no category) until linked.</p>
                <select className="select" aria-label="Link to original expense" defaultValue="" onChange={(e) => e.target.value && link(e.target.value)}>
                  <option value="">Choose original purchase…</option>
                  {recentExpenses.data?.map((x) => (
                    <option key={x.id} value={x.id}>{merchantName(x, merchants)} · {minorToMajorString(x.amount_minor, x.currency)} · {fmtDate(x.occurred_at, tz, x.date_precision)}</option>
                  ))}
                </select>
              </div>
            )}
            {linkWarn && <div className="banner banner--warn mt" role="alert"><Icon name="alert" />{linkWarn}</div>}
          </section>
        )}

        {t.kind === 'expense' && (refunds.data?.length ?? 0) > 0 && (
          <section className="section">
            <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Refunds</h2>
            <div className="list">{refunds.data!.map((r) => <TxnRow key={r.id} t={r} tz={tz} onClick={() => navigate(`/transactions/${r.id}`)} />)}</div>
          </section>
        )}

        {(candidates.data?.length ?? 0) > 0 && (
          <section className="section">
            <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Possible duplicates</h2>
            <div className="list">
              {candidates.data!.map((c) => (
                <div key={c.id} className="panel" style={{ padding: 8 }}>
                  <TxnRow t={c} tz={tz} categories={cats} merchants={merchants} onClick={() => navigate(`/transactions/${c.id}`)} />
                  <button className="pill" style={{ width: '100%' }} onClick={() => act(() => api.mergeDuplicate(t.id, c.id), 'Merged as duplicate', () => api.restore(t.id))}>
                    This is a duplicate of the above
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="section">
          <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Source & provenance</h2>
          <div className="panel">
            <dl className="kv">
              <dt>Source</dt><dd>{t.source === 'sms' ? 'SMS via Apple Shortcuts' : t.source === 'csv' ? 'CSV import' : t.source === 'shared' ? 'Your share of a shared expense' : 'Manual entry'}</dd>
              <dt>Revision</dt><dd>{t.revision}</dd>
              <dt>Created</dt><dd>{fmtDate(t.created_at, tz)}</dd>
              {ev && <>
                <dt>Parser</dt><dd>{ev.parser_id}@{ev.parser_version}</dd>
                <dt>Confidence</dt><dd>{ev.confidence_level ?? '—'} (rule-based)</dd>
                <dt>Sender</dt><dd>{ev.sender_label ?? 'Unknown'}</dd>
                <dt>Device</dt><dd>{ev.device_id}</dd>
                <dt>Received</dt><dd>{fmtDate(ev.received_at, tz)}</dd>
                <dt>Status</dt><dd>{ev.processing_status}{ev.reason_code ? ` · ${reasonLabel(ev.reason_code)}` : ''}</dd>
              </>}
            </dl>
            {ev && (ev.sanitized_body ? (
              <><div className="label small muted mt">Sanitized message</div><div className="code" style={{ marginTop: 6 }}>{ev.sanitized_body}</div></>
            ) : <p className="small faint">Message text no longer retained (retention setting); reprocessing is not possible.</p>)}
            {(sources.data?.length ?? 0) > 1 && <p className="small muted">{sources.data!.length} captures support this transaction.</p>}
          </div>
        </section>

        <section className="section">
          <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Correction history</h2>
          <div className="panel">
            {(audit.data ?? []).length === 0 ? <span className="small faint">No history.</span> : (
              <ol className="stack" style={{ margin: 0, paddingLeft: 18 }}>
                {audit.data!.map((a) => (
                  <li key={a.id} className="small">
                    <b>{a.action.replace(/_/g, ' ')}</b> <span className="faint">by {a.actor_type} · {fmtDate(a.created_at, tz)}</span>
                    {a.action === 'updated' && Object.entries(a.changed_fields).map(([k, v]: [string, any]) => (
                      <div key={k} className="faint" style={{ overflowWrap: 'anywhere' }}>{k}: {JSON.stringify(v?.from)} → {JSON.stringify(v?.to)}</div>
                    ))}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>
        <p className="note">Currency: {t.currency}{t.currency !== currency ? ' (shown separately, never converted)' : ''}</p>
      </div>
    </>
  );
}
