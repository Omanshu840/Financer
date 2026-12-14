import { useState } from 'react';
import { majorToMinor, minorToMajorString } from '@ft/domain';
import { Icon } from '../components/Icon';
import { Money } from '../components/Money';
import { Empty, ErrorBanner, PageHead, Skeleton } from '../components/ui';
import { fmtDate, KIND_LABEL, reasonLabel, toLocalInput } from '../components/format';
import { merchantName } from '../components/TxnRow';
import { useApp } from '../state';
import { api } from '../services/api';
import { useAccounts, useCategories, useInvalidateFinancial, useMerchants, useReviewItems, useTz } from '../services/queries';
import type { Kind, ReviewItem } from '../services/types';
import { localInputToIso } from './AddTransaction';

function ReviewCard({ item }: { item: ReviewItem }) {
  const { tz, currency } = useTz();
  const { showToast } = useApp();
  const invalidate = useInvalidateFinancial();
  const cats = useCategories().data ?? [];
  const accounts = useAccounts().data ?? [];
  const merchants = useMerchants().data ?? [];
  const ev = item.event;
  const snap = ev?.parse_snapshot ?? {};
  const t = item.transaction;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reparsed, setReparsed] = useState<Record<string, any> | null>(null);
  const suggestedAmount = t?.amount_minor ?? snap.amount_minor ?? null;
  const [amount, setAmount] = useState(suggestedAmount ? minorToMajorString(suggestedAmount, t?.currency ?? currency) : '');
  const initialWhen = toLocalInput(t?.occurred_at ?? snap.occurred_at ?? ev?.captured_at ?? null, tz);
  const [when, setWhen] = useState(initialWhen);
  const [accountId, setAccountId] = useState(t?.account_id ?? '');
  const [categoryId, setCategoryId] = useState(t?.category_id ?? '');
  const [mapMerchant, setMapMerchant] = useState('');
  const [dupOf, setDupOf] = useState(item.candidate_transaction_ids[0] ?? '');
  const descriptor: string | undefined = snap.merchant_candidates?.[0];
  const reasons: string[] = snap.review_reasons ?? [item.reason_code];

  async function run(action: 'confirm' | 'mark_duplicate' | 'ignore', kind?: Kind) {
    setErr(null);
    const fields: Record<string, unknown> = {};
    if (action === 'confirm') {
      const minor = majorToMinor(amount, t?.currency ?? currency);
      if (minor === null || minor <= 0n) return setErr('Enter the correct amount before confirming.');
      fields.kind = kind;
      fields.amount_minor = minor.toString();
      if (!t || when !== initialWhen) fields.occurred_at = localInputToIso(when, tz);
      fields.account_id = accountId || null;
      if (kind !== 'transfer') fields.category_id = categoryId || null;
      if (!t) {
        fields.merchant_label = descriptor ?? null;
        fields.currency = t ? undefined : currency;
      }
      if (mapMerchant && descriptor) {
        fields.mapping = { descriptor, merchant_id: mapMerchant };
        fields.merchant_id = mapMerchant;
      }
    }
    if (action === 'mark_duplicate') {
      if (!dupOf) return setErr('Choose which transaction this duplicates.');
      fields.duplicate_of = dupOf;
    }
    setBusy(true);
    try {
      await api.resolveReview(item.id, action, fields);
      await invalidate();
      showToast({ message: action === 'confirm' ? `Confirmed as ${KIND_LABEL[kind!].toLowerCase()}` : action === 'ignore' ? 'Ignored' : 'Marked as duplicate' });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  async function reprocess() {
    if (!ev) return;
    try {
      const r = await api.reprocess(ev.id);
      setReparsed(r.result);
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  }

  return (
    <article className="panel" aria-label={`Review: ${reasonLabel(item.reason_code)}`}>
      <div className="spread" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row-flex wrap" style={{ gap: 6 }}>
            {reasons.map((r) => <span key={r} className="badge badge--review">{reasonLabel(r)}</span>)}
          </div>
          <div className="row__title" style={{ marginTop: 8 }}>{t ? merchantName(t, merchants) : descriptor ?? 'Unrecognised message'}</div>
          <div className="small faint">{ev?.sender_label ?? 'Unknown sender'} · received {fmtDate(ev?.received_at ?? item.created_at, tz)}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          {suggestedAmount ? <Money minor={suggestedAmount} currency={t?.currency ?? currency} size="s" /> : <span className="small faint">No amount</span>}
          {snap.event_kind && <div className="tiny faint">suggested: {snap.event_kind}</div>}
        </div>
      </div>
      {ev?.sanitized_body && <div className="code mt" style={{ marginTop: 10 }}>{ev.sanitized_body}</div>}
      {err && <div className="banner banner--bad mt" role="alert">{err}</div>}

      <div className="grid-2 mt" style={{ marginTop: 12 }}>
        <button className="pill" disabled={busy} onClick={() => run('confirm', 'expense')}>Expense</button>
        <button className="pill" disabled={busy} onClick={() => run('confirm', 'income')}>Income</button>
        <button className="pill" disabled={busy} onClick={() => run('confirm', 'transfer')}>Transfer</button>
        <button className="pill" disabled={busy} onClick={() => run('confirm', 'refund')}>Refund</button>
      </div>
      <div className="row-flex mt" style={{ marginTop: 8 }}>
        <button className="pill" style={{ flex: 1 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}><Icon name="settings" /> {open ? 'Hide details' : 'Edit details'}</button>
        <button className="pill" style={{ flex: 1 }} disabled={busy} onClick={() => run('ignore')}><Icon name="x" /> Ignore</button>
      </div>

      {open && (
        <div className="mt">
          <div className="grid-2">
            <div className="field"><label htmlFor={`a-${item.id}`}>Amount</label><input id={`a-${item.id}`} className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div className="field"><label htmlFor={`w-${item.id}`}>Date & time</label><input id={`w-${item.id}`} type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor={`ac-${item.id}`}>Account</label>
              <select id={`ac-${item.id}`} className="select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Unknown</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`c-${item.id}`}>Category</label>
              <select id={`c-${item.id}`} className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Uncategorized</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          {descriptor && (
            <div className="field">
              <label htmlFor={`m-${item.id}`}>Always map “{descriptor}” to</label>
              <select id={`m-${item.id}`} className="select" value={mapMerchant} onChange={(e) => setMapMerchant(e.target.value)}>
                <option value="">Don’t add a mapping</option>
                {merchants.map((m) => <option key={m.id} value={m.id}>{m.canonical_name}</option>)}
              </select>
              <span className="small faint">Exact mapping applied to future captures of this descriptor.</span>
            </div>
          )}
          {item.candidate_transaction_ids.length > 0 && (
            <div className="field">
              <label htmlFor={`d-${item.id}`}>Duplicate of</label>
              <div className="row-flex">
                <select id={`d-${item.id}`} className="select" value={dupOf} onChange={(e) => setDupOf(e.target.value)}>
                  {item.candidate_transaction_ids.map((c, i) => <option key={c} value={c}>Candidate {i + 1} ({c.slice(0, 8)})</option>)}
                </select>
                <button className="pill" disabled={busy} onClick={() => run('mark_duplicate')}>Mark</button>
              </div>
            </div>
          )}
          {ev?.sanitized_body && (
            <button className="pill" style={{ width: '100%' }} onClick={reprocess}><Icon name="refresh" /> Re-run parser (keeps history)</button>
          )}
          {reparsed && (
            <div className="code mt">
              {`Parser ${reparsed.parser_id}@${reparsed.parser_version}\nkind: ${reparsed.event_kind ?? '—'}  amount: ${reparsed.amount_minor ?? '—'}  confidence: ${reparsed.confidence_level}\nreasons: ${(reparsed.review_reasons ?? []).join(', ') || 'none'}`}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function Review() {
  const items = useReviewItems();
  return (
    <>
      <PageHead title="Review" />
      <div className="pad">
        <p className="small muted" style={{ marginTop: 0 }}>Captures the parser couldn’t confirm. Nothing here is counted in your totals until you confirm it.</p>
        <ErrorBanner error={items.error} />
        {items.isLoading ? <Skeleton h={180} n={3} /> : (items.data?.length ?? 0) === 0 ? (
          <Empty icon="check">All caught up — no captures need review.</Empty>
        ) : (
          <div className="stack">{items.data!.map((i) => <ReviewCard key={i.id} item={i} />)}</div>
        )}
      </div>
    </>
  );
}
