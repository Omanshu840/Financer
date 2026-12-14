import { useEffect, useState, type FormEvent } from 'react';
import { setDirty } from '../dirty';
import { majorToMinor, minorToMajorString } from '@ft/domain';
import { Modal } from '../components/ui';
import { useAccounts, useCategories, useInvalidateFinancial, useMerchants, useTz } from '../services/queries';
import { api } from '../services/api';
import { useApp } from '../state';
import { drafts } from '../storage/drafts';
import { toLocalInput } from '../components/format';
import { zonedWallTimeToUtc } from '@ft/domain';
import type { Kind } from '../services/types';

export function localInputToIso(v: string, tz: string): string {
  const [d, t] = v.split('T');
  const [y, mo, da] = d!.split('-').map(Number);
  const [h, mi] = (t ?? '00:00').split(':').map(Number);
  return zonedWallTimeToUtc(y!, mo!, da!, tz, h, mi).toISOString();
}

/** Manual entry. Works offline: saved as a draft with a stable UUID and synced later. */
export function AddTransaction({ initialKind = 'expense', onClose }: { initialKind?: Kind; onClose(): void }) {
  const { tz, currency } = useTz();
  const { ns, online, refreshDrafts, showToast } = useApp();
  const cats = useCategories().data ?? [];
  const accounts = (useAccounts().data ?? []).filter((a) => !a.archived_at);
  const merchants = useMerchants().data ?? [];
  const invalidate = useInvalidateFinancial();
  const [kind, setKind] = useState<Kind>(initialKind);
  const [amount, setAmount] = useState('');
  const [when, setWhen] = useState(toLocalInput(null, tz));
  const [label, setLabel] = useState('');
  const [merchantId, setMerchantId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [counterId, setCounterId] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const dirty = amount !== '' || label !== '' || notes !== '';
  useEffect(() => { setDirty('add-txn', dirty); return () => setDirty('add-txn', false); }, [dirty]);

  const close = () => {
    if (dirty && !busy && !window.confirm('Discard this unsaved entry?')) return;
    onClose();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const minor = majorToMinor(amount, currency);
    if (minor === null || minor <= 0n) errs.amount = 'Enter an amount greater than zero (up to 2 decimals).';
    if (!when) errs.when = 'Choose a date and time.';
    if (kind === 'transfer' && accountId && counterId && accountId === counterId) errs.counter = 'Choose two different accounts.';
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const id = crypto.randomUUID();
    const payload = {
      kind, amount_minor: minor!.toString(), currency, occurred_at: localInputToIso(when, tz), date_precision: 'exact',
      merchant_id: merchantId || null, merchant_label: merchantId ? null : label.trim() || null,
      category_id: kind === 'transfer' ? null : categoryId || null, account_id: accountId || null,
      counterparty_account_id: kind === 'transfer' ? counterId || null : null, notes: notes.trim() || null,
    };
    setBusy(true);
    try {
      if (!online) throw new Error('offline');
      await api.createManual({ ...payload, id });
      await invalidate();
      showToast({ message: `${kind[0]!.toUpperCase() + kind.slice(1)} saved` });
    } catch (err) {
      const offline = !navigator.onLine || (err instanceof Error && /offline|fetch|network/i.test(err.message));
      if (!offline || !ns) {
        setErrors({ form: err instanceof Error ? err.message : String(err) });
        setBusy(false);
        return;
      }
      await drafts.add(ns, { id, payload, created_at: new Date().toISOString() });
      await refreshDrafts();
      showToast({ message: 'Saved offline as a draft. It will sync when you are back online.' });
    }
    setBusy(false);
    onClose();
  }

  return (
    <Modal title="New transaction" onClose={close}>
      <form onSubmit={submit} noValidate>
        <div className="kind-picker" role="group" aria-label="Type">
          {(['expense', 'income', 'refund', 'transfer'] as Kind[]).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{k[0]!.toUpperCase() + k.slice(1)}</button>
          ))}
        </div>
        <div className="field">
          <label htmlFor="amt" className="sr-only">Amount</label>
          <input id="amt" className="input amount-input num" inputMode="decimal" placeholder={`${currency === 'INR' ? '₹' : ''}0.00`} value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} aria-invalid={!!errors.amount} aria-describedby="amt-err" autoFocus />
          {errors.amount && <span id="amt-err" className="error-text" role="alert">{errors.amount}</span>}
        </div>
        {kind !== 'transfer' && (
          <div className="field">
            <label htmlFor="merchant">Merchant</label>
            <select id="merchant" className="select" value={merchantId} onChange={(e) => setMerchantId(e.target.value)}>
              <option value="">Other / type a name…</option>
              {merchants.map((m) => <option key={m.id} value={m.id}>{m.canonical_name}</option>)}
            </select>
            {!merchantId && <input className="input" placeholder="e.g. Corner bakery" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Merchant name" maxLength={120} />}
          </div>
        )}
        {kind !== 'transfer' && (
          <div className="field">
            <label htmlFor="cat">Category</label>
            <select id="cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Uncategorized</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="acct">{kind === 'transfer' ? 'From account' : 'Account'}</label>
          <select id="acct" className="select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Unknown</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        {kind === 'transfer' && (
          <div className="field">
            <label htmlFor="cacct">To account</label>
            <select id="cacct" className="select" value={counterId} onChange={(e) => setCounterId(e.target.value)} aria-invalid={!!errors.counter}>
              <option value="">Unknown</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            {errors.counter && <span className="error-text" role="alert">{errors.counter}</span>}
            <span className="small faint">Transfers (e.g. credit-card bill payments) never count as spending.</span>
          </div>
        )}
        <div className="field">
          <label htmlFor="when">Date & time</label>
          <input id="when" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} aria-invalid={!!errors.when} />
          {errors.when && <span className="error-text" role="alert">{errors.when}</span>}
        </div>
        <div className="field">
          <label htmlFor="notes">Notes</label>
          <textarea id="notes" className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </div>
        {errors.form && <div className="banner banner--bad" role="alert">{errors.form}</div>}
        {!online && <div className="banner banner--warn">You are offline. This entry will be stored on this device and synced later.</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy} type="submit">{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Modal>
  );
}

export { minorToMajorString };
