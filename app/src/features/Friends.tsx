import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { computeSplit, formatMoney, majorToMinor, minorToMajorString, type SplitMethod } from '@ft/domain';
import { Icon } from '../components/Icon';
import { Money } from '../components/Money';
import { Empty, ErrorBanner, Modal, Skeleton } from '../components/ui';
import { fmtDate, toLocalInput } from '../components/format';
import { isSplitPayer, merchantName } from '../components/TxnRow';
import { navigate } from '../router';
import { useApp } from '../state';
import { api } from '../services/api';
import {
  useCategories, useExpenseForTxn, useFriendActivity, useFriendBalances, useGroupSummary, useGroups, useInvalidateFinancial,
  useMerchants, usePaymentForTxn, useRecent, useSharedExpense, useTz,
} from '../services/queries';
import type { ActivityItem, FriendBalanceRow, SharedExpense, Txn } from '../services/types';
import { localInputToIso } from './AddTransaction';
import { FriendsTabs } from './Groups';

// Validated categorical order (same as categories); identity is always also the name + initials.
const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
const DARK_TEXT = new Set(['#eda100', '#e87ba4', '#1baf7a']);

/** Stable colour per account, so a person looks the same everywhere. */
export function colorFor(userId: string | null | undefined, me?: string | null): string {
  if (!userId) return '#8a8f98';
  if (me && userId === me) return '#0b0b0c';
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export function Avatar({ name, color, size = 36 }: { name: string; color: string | null; size?: number }) {
  const bg = color ?? '#8a8f98';
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';
  return (
    <span aria-hidden="true" style={{
      width: size, height: size, borderRadius: '50%', background: bg, color: DARK_TEXT.has(bg) ? '#0b0b0c' : '#fff',
      display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: size * 0.38, flex: 'none',
    }}>{initials}</span>
  );
}

/** "owes you ₹300.00" / "you owe ₹200.00" / "settled up" — text + colour, never colour alone. */
function BalanceLabel({ row, currency, align = 'right' }: { row?: FriendBalanceRow; currency: string; align?: 'right' | 'left' }) {
  const main = row?.balances.find((b) => b.currency === currency) ?? row?.balances[0];
  const others = row?.balances.filter((b) => b !== main) ?? [];
  if (!main) return <span className="small faint" style={{ textAlign: align }}>settled up</span>;
  const net = BigInt(main.net);
  return (
    <span style={{ textAlign: align, display: 'block' }}>
      <span className="tiny" style={{ display: 'block', color: net > 0n ? 'var(--good)' : 'var(--warn)', fontWeight: 600 }}>
        {net > 0n ? 'owes you' : 'you owe'}
      </span>
      <Money minor={(net > 0n ? net : -net).toString()} currency={main.currency} size="s" />
      {others.map((o) => (
        <span key={o.currency} className="tiny faint" style={{ display: 'block' }}>
          {BigInt(o.net) > 0n ? '+' : '−'}{formatMoney((BigInt(o.net) > 0n ? BigInt(o.net) : -BigInt(o.net)).toString(), o.currency).text}
        </span>
      ))}
    </span>
  );
}

/** Refetch everything shared (other people may have changed it). */
export function RefreshButton({ label = 'Refresh' }: { label?: string }) {
  const invalidate = useInvalidateFinancial();
  const [busy, setBusy] = useState(false);
  return (
    <button className="glass-btn" aria-label={label} disabled={busy}
      onClick={async () => { setBusy(true); try { await invalidate(); } finally { setBusy(false); } }}>
      <Icon name="refresh" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Add friend (registered accounts only)
// ---------------------------------------------------------------------------
export function AddFriendForm({ onClose, onAdded }: { onClose(): void; onAdded?(id: string): void }) {
  const qc = useQueryClient();
  const { showToast } = useApp();
  const [email, setEmail] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setErr('Enter the email address of their account.');
    setBusy(true);
    try {
      const f = await api.addFriend(email.trim());
      await qc.invalidateQueries({ queryKey: ['balances'] });
      showToast({ message: `${f.name} added` });
      onAdded?.(f.user_id);
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  return (
    <Modal title="Add friend" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="fr-e">Their account email</label>
          <input id="fr-e" className="input" type="email" inputMode="email" autoComplete="off" autoCapitalize="off"
            value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} placeholder="friend@example.com" />
          <span className="small faint">
            Friends need their own account on this app (sign-up is off, so the admin creates it). Once added, you both see each
            other and any expenses you share.
          </span>
        </div>
        {err && <div className="banner banner--bad" role="alert">{err}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy}>{busy ? 'Adding…' : 'Add friend'}</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Shared expense editor
// ---------------------------------------------------------------------------
const METHODS: Array<{ id: SplitMethod; label: string }> = [
  { id: 'equal', label: 'Equally' }, { id: 'exact', label: 'Amounts' }, { id: 'percent', label: '%' }, { id: 'shares', label: 'Shares' },
];

/**
 * One editor for every shared expense.
 *  - `txn`: one of YOUR expenses (SMS/manual) — you paid, amount fixed, it stays private.
 *  - `existing`: an expense already shared (anyone in it can edit).
 *  - neither: a new expense typed in (paid by you or someone else), optionally in a group.
 * Everyone involved sees the description, amount, date, payer and shares.
 */
export function SplitEditor({ txn, existing, presetFriendId, groupId, onClose }: {
  txn?: Txn; existing?: SharedExpense | null; presetFriendId?: string; groupId?: string; onClose(): void;
}) {
  const { tz, currency: defaultCurrency } = useTz();
  const { showToast, userId } = useApp();
  const me = userId ?? '';
  const invalidate = useInvalidateFinancial();
  const balances = useFriendBalances().data;
  const groups = (useGroups().data ?? []).filter((g) => !g.archived || g.id === (existing?.group?.id ?? groupId));
  const cats = useCategories().data ?? [];
  const recent = useRecent(30).data ?? [];
  const merchants = useMerchants().data;

  const fixed = !!txn && !txn.shared_expense_id;
  const isNew = !existing;
  const currency = txn?.currency ?? existing?.currency ?? defaultCurrency;
  const [group, setGroup] = useState<string>(existing?.group?.id ?? groupId ?? '');
  const groupSummary = useGroupSummary(group || 'none', !!group);

  // Who can be in this expense: group members, or your friends (+ anyone already in it).
  const pool = useMemo(() => {
    const out = new Map<string, string>();
    if (group) for (const m of groupSummary.data?.members ?? []) out.set(m.user_id, m.name);
    else for (const f of balances?.friends ?? []) if (f.is_friend) out.set(f.friend_id, f.name);
    for (const s of existing?.shares ?? []) if (!out.has(s.user_id)) out.set(s.user_id, s.name);
    if (existing?.payer.user_id && !out.has(existing.payer.user_id)) out.set(existing.payer.user_id, existing.payer.name ?? 'Someone');
    out.delete(me);
    return [...out].map(([id, name]) => ({ id, name }));
  }, [group, groupSummary.data, balances, existing, me]);
  const nameOf = (id: string) => (id === me ? 'You' : pool.find((p) => p.id === id)?.name ?? existing?.shares.find((s) => s.user_id === id)?.name ?? 'Someone');

  const [payer, setPayer] = useState<string>(fixed ? me : existing?.payer.user_id ?? me);
  const linkedByOther = !!existing?.payer_linked && existing.payer.user_id !== me;
  const [link, setLink] = useState<string>(fixed ? txn!.id : existing?.payer_linked && existing.payer.user_id === me ? existing.my_transaction_id ?? '' : '');
  const linkedTxn = fixed ? txn! : recent.find((t) => t.id === link);
  const [amountText, setAmountText] = useState(existing ? minorToMajorString(existing.total_minor, currency) : '');
  const [description, setDescription] = useState(existing?.description ?? (txn ? merchantName(txn, merchants) : ''));
  const [when, setWhen] = useState(toLocalInput(existing?.occurred_at ?? txn?.occurred_at ?? null, tz));
  const [categoryId, setCategoryId] = useState('');
  const [method, setMethod] = useState<SplitMethod>(existing?.method ?? 'equal');
  const [people, setPeople] = useState<string[]>(() =>
    existing ? existing.shares.map((s) => s.user_id) : [me, ...(presetFriendId ? [presetFriendId] : [])]);
  const [inputs, setInputs] = useState<Record<string, string>>(() =>
    Object.fromEntries((existing?.shares ?? []).map((s) => [s.user_id, s.input ?? ''])));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Opening a new group expense from the group screen: start with everyone selected.
  const [seeded, setSeeded] = useState(!isNew || !groupId);
  if (!seeded && groupSummary.data) {
    setPeople(groupSummary.data.members.map((m) => m.user_id));
    setSeeded(true);
  }

  const totalLocked = fixed || !!linkedTxn || linkedByOther;
  const total = linkedTxn ? BigInt(linkedTxn.amount_minor)
    : linkedByOther ? BigInt(existing!.total_minor) : majorToMinor(amountText || '0', currency) ?? 0n;
  const result = useMemo(
    () => computeSplit(total, method, people.map((x) => ({ friend_id: x, input: inputs[x] })), currency, { requireFriend: false }),
    [total, method, people, inputs, currency],
  );
  const shareList = result.ok ? result.shares : [];
  const shareOf = (x: string) => shareList.find((y) => y.friend_id === x)?.share_minor;
  const othersOwe = shareList.filter((s) => s.friend_id !== payer).reduce((a, s) => a + s.share_minor, 0n);
  const mine = people.includes(me) ? shareOf(me) ?? 0n : 0n;
  const valid = result.ok && othersOwe > 0n;

  // Your own expenses that could be the payment for this (only when you paid).
  const linkable = recent.filter((t) => t.kind === 'expense' && !t.deleted_at && !t.shared_expense_id && t.status !== 'needs_review'
    && (!isSplitPayer(t) || t.id === link));

  const toggle = (id: string) => setPeople((ps) => (ps.includes(id) ? ps.filter((x) => x !== id) : [...ps, id]));

  async function save() {
    setErr(null);
    if (!description.trim()) return setErr('Add a short description, e.g. “Dinner”.');
    if (!result.ok) return setErr(result.error);
    if (othersOwe === 0n) return setErr('Split with at least one other person.');
    if (!group && !people.includes(me) && payer !== me) return setErr('An expense that doesn’t involve you can only be added inside a group.');
    setBusy(true);
    try {
      await api.saveSharedExpense({
        id: existing?.id, expected_revision: existing?.revision,
        group_id: group || null, payer_user_id: payer,
        total_minor: total.toString(), currency, method, description: description.trim(),
        occurred_at: when ? localInputToIso(when, tz) : null,
        category_id: isNew && !fixed ? categoryId || null : undefined,
        ...(payer === me ? { payer_transaction_id: link || null } : {}),
        shares: shareList.map((x) => ({ user_id: x.friend_id, share_minor: x.share_minor.toString(), input: x.input ?? null })),
      });
      await invalidate();
      showToast({ message: existing ? 'Expense updated for everyone in it' : 'Expense shared' });
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  async function remove() {
    if (!existing) return;
    if (!window.confirm('Delete this expense for everyone in it? Their share transactions are removed too.')) return;
    try {
      await api.deleteSharedExpense(existing.id);
      await invalidate();
      showToast({ message: 'Expense deleted' });
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  }

  const status = !result.ok ? (
    <span>{result.error}{method === 'exact' && result.assigned !== undefined && total > 0n ? <> ({formatMoney(result.assigned, currency).text} of {formatMoney(total, currency).text})</> : null}</span>
  ) : othersOwe === 0n ? (
    <span>Choose at least one other person to share this with.</span>
  ) : payer === me ? (
    <span>Others owe you <b><Money minor={othersOwe} currency={currency} size="s" /></b>. Your spending counts <b><Money minor={mine} currency={currency} size="s" /></b>.</span>
  ) : mine > 0n ? (
    <span>You owe {nameOf(payer)} <b><Money minor={mine} currency={currency} size="s" /></b>. It appears in your transactions as your share.</span>
  ) : (
    <span>This doesn’t involve you. It’s tracked in the group only and doesn’t change your spending.</span>
  );

  return (
    <Modal title={existing ? 'Shared expense' : fixed ? 'Split with friends' : 'Add expense'} onClose={onClose}>
      {existing && (
        <p className="small faint" style={{ marginTop: 0 }}>
          Added by {existing.created_by.user_id === me ? 'you' : existing.created_by.name ?? 'someone'}
          {existing.updated_by.user_id && existing.updated_by.user_id !== existing.created_by.user_id ? ` · last edited by ${existing.updated_by.user_id === me ? 'you' : existing.updated_by.name}` : ''}
          {existing.my_transaction_id && <> · <button className="link-btn" onClick={() => { onClose(); navigate(`/transactions/${existing.my_transaction_id}`); }}>Open my transaction</button></>}
        </p>
      )}
      {fixed && (
        <div className="panel" style={{ textAlign: 'center', marginBottom: 14 }}>
          <Money minor={txn!.amount_minor} currency={currency} size="l" />
          <div className="small muted" style={{ marginTop: 4 }}>Paid by you · {fmtDate(txn!.occurred_at, tz, txn!.date_precision)}</div>
        </div>
      )}
      <div className="field">
        <label htmlFor="sp-desc">Description</label>
        <input id="sp-desc" className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Dinner at the beach" maxLength={120} />
        <span className="small faint">Everyone in this expense sees the description, amount, date and shares — never your bank, card or SMS details.</span>
      </div>
      {!fixed && (
        <>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="sp-amt">Amount ({currency})</label>
              <input id="sp-amt" className="input num" inputMode="decimal" disabled={totalLocked}
                value={totalLocked ? minorToMajorString(total.toString(), currency) : amountText}
                onChange={(e) => setAmountText(e.target.value.replace(/[^\d.,]/g, ''))} />
            </div>
            <div className="field">
              <label htmlFor="sp-payer">Paid by</label>
              <select id="sp-payer" className="select" value={payer} onChange={(e) => {
                const v = e.target.value;
                setPayer(v);
                if (v !== me) setLink('');
                if (!people.includes(v)) setPeople((ps) => [...ps, v]);
              }}>
                <option value={me}>You</option>
                {pool.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          </div>
          {linkedByOther && <p className="small faint" style={{ marginTop: -6 }}>{existing!.payer.name} linked this to their own payment, so only they can change the amount.</p>}
          {payer === me && (
            <div className="field">
              <label htmlFor="sp-link">Paid with (optional)</label>
              <select id="sp-link" className="select" value={link} onChange={(e) => {
                setLink(e.target.value);
                const t = recent.find((x) => x.id === e.target.value);
                if (t) {
                  if (!when) setWhen(toLocalInput(t.occurred_at, tz));
                  if (!description.trim()) setDescription(merchantName(t, merchants));
                } else if (linkedTxn) setAmountText(minorToMajorString(linkedTxn.amount_minor, linkedTxn.currency));
              }}>
                <option value="">Not linked</option>
                {linkable.map((t) => <option key={t.id} value={t.id}>{merchantName(t, merchants)} · {minorToMajorString(t.amount_minor, t.currency)} · {fmtDate(t.occurred_at, tz, t.date_precision)}</option>)}
              </select>
              <span className="small faint">
                {link ? 'That transaction then counts only your share — no double counting. Friends never see it.'
                  : 'If this payment is already in your transactions (e.g. from SMS), pick it so it isn’t counted twice.'}
              </span>
            </div>
          )}
          <div className="grid-2">
            <div className="field"><label htmlFor="sp-when">Date</label><input id="sp-when" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
            {isNew ? (
              <div className="field">
                <label htmlFor="sp-cat">Your category</label>
                <select id="sp-cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Uncategorized</option>
                  {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            ) : <div />}
          </div>
        </>
      )}

      {!groupId && (
        <div className="field">
          <label htmlFor="sp-group">Group</label>
          <select id="sp-group" className="select" value={group} onChange={(e) => { setGroup(e.target.value); setPeople([me]); if (!fixed) setPayer(me); }}>
            <option value="">No group</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </div>
      )}

      <div className="field">
        <span className="label">Split between</span>
        <div className="chips" style={{ flexWrap: 'wrap' }} role="group" aria-label="People">
          <button type="button" className="fchip" aria-pressed={people.includes(me)} onClick={() => toggle(me)}>You</button>
          {pool.map((p) => (
            <button key={p.id} type="button" className="fchip" aria-pressed={people.includes(p.id)} onClick={() => toggle(p.id)}>{p.name}</button>
          ))}
        </div>
        {pool.length === 0 && (
          <span className="small faint">
            {group ? 'Add members to this group first.' : <>No friends yet. <button type="button" className="link-btn" onClick={() => { onClose(); navigate('/friends'); }}>Add a friend</button> by their account email.</>}
          </span>
        )}
      </div>

      <div className="kind-picker" role="group" aria-label="How to split" style={{ marginTop: 4 }}>
        {METHODS.map((m) => <button key={m.id} type="button" aria-pressed={method === m.id} onClick={() => setMethod(m.id)}>{m.label}</button>)}
      </div>

      <div className="list" aria-label="Shares">
        {people.map((x) => {
          const share = shareOf(x);
          return (
            <div key={x} className="row" style={{ gridTemplateColumns: '36px 1fr auto', minHeight: 50 }}>
              <Avatar name={nameOf(x)} color={colorFor(x, me)} size={36} />
              <span>
                <span className="row__title" style={{ display: 'block', fontSize: '0.98rem' }}>{nameOf(x)}{x === payer ? ' · paid' : ''}</span>
                {method !== 'equal' && (
                  <input className="input num" style={{ minHeight: 40, padding: '6px 12px', marginTop: 4, maxWidth: 140 }} inputMode="decimal"
                    aria-label={`${nameOf(x)} ${method === 'exact' ? 'amount' : method === 'percent' ? 'percent' : 'shares'}`}
                    placeholder={method === 'exact' ? '0.00' : method === 'percent' ? '%' : '1'}
                    value={inputs[x] ?? ''} onChange={(e) => setInputs((i) => ({ ...i, [x]: e.target.value.replace(/[^\d.]/g, '') }))} />
                )}
              </span>
              <span className="row__amount">{share !== undefined ? <Money minor={share} currency={currency} size="s" /> : <span className="faint">—</span>}</span>
            </div>
          );
        })}
      </div>

      <div className={`banner ${valid ? 'banner--info' : 'banner--warn'} mt`} role="status">{status}</div>
      {err && <div className="banner banner--bad mt" role="alert">{err}</div>}
      <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy || !valid} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      {existing && <button className="pill pill--danger mt" style={{ width: '100%' }} onClick={remove}><Icon name="trash" /> Delete expense</button>}
    </Modal>
  );
}

/** Loads a shared expense by id and opens the editor. */
export function SharedExpenseModal({ id, groupId, onClose }: { id: string; groupId?: string; onClose(): void }) {
  const q = useSharedExpense(id);
  if (q.isLoading) return null;
  if (!q.data || q.data.deleted) {
    return <Modal title="Shared expense" onClose={onClose}><ErrorBanner error={q.error ?? 'This expense was deleted or isn’t shared with you.'} /></Modal>;
  }
  return <SplitEditor existing={q.data} groupId={groupId} onClose={onClose} />;
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------
/** Your own transactions that could be the money movement for a payment. */
function useLinkable(direction: 'out' | 'in', keep?: string | null) {
  const recent = useRecent(30).data ?? [];
  return recent.filter((t) => !t.deleted_at && !t.shared_expense_id && !isSplitPayer(t) && t.status !== 'needs_review'
    && ((direction === 'out' ? ['expense', 'transfer'] : ['income', 'refund', 'transfer']).includes(t.kind) || t.id === keep));
}

export function SettleUp({ friendId, linkTxn, onClose }: { friendId?: string; linkTxn?: Txn; onClose(): void }) {
  const { tz, currency: defaultCurrency } = useTz();
  const { showToast, userId } = useApp();
  const me = userId ?? '';
  const invalidate = useInvalidateFinancial();
  const balances = useFriendBalances().data;
  const people = balances?.friends ?? [];
  const merchants = useMerchants().data;
  const currency = linkTxn?.currency ?? defaultCurrency;
  const [friend, setFriend] = useState(friendId ?? '');
  const balanceFor = (id: string) => BigInt(people.find((f) => f.friend_id === id)?.balances.find((b) => b.currency === currency)?.net ?? '0');
  const initialDir = linkTxn ? (linkTxn.kind === 'expense' ? 'i_paid' : 'they_paid') : balanceFor(friendId ?? '') < 0n ? 'i_paid' : 'they_paid';
  const [direction, setDirection] = useState<'they_paid' | 'i_paid'>(initialDir);
  const owed = friend ? balanceFor(friend) : 0n;
  const [amount, setAmount] = useState(linkTxn ? minorToMajorString(linkTxn.amount_minor, currency) : owed !== 0n ? minorToMajorString((owed > 0n ? owed : -owed).toString(), currency) : '');
  const [when, setWhen] = useState(toLocalInput(linkTxn?.occurred_at ?? null, tz));
  const [link, setLink] = useState(linkTxn?.id ?? '');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = people.find((f) => f.friend_id === friend)?.name ?? 'Friend';
  const linkable = useLinkable(direction === 'i_paid' ? 'out' : 'in');
  const recent = useRecent(30).data ?? [];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!friend) return setErr('Choose a friend.');
    const minor = majorToMinor(amount, currency);
    if (minor === null || minor <= 0n) return setErr('Enter an amount greater than zero.');
    setBusy(true);
    try {
      await api.recordPayment({
        from_user_id: direction === 'i_paid' ? me : friend, to_user_id: direction === 'i_paid' ? friend : me,
        amount_minor: minor.toString(), currency, occurred_at: localInputToIso(when, tz), transaction_id: link || null, notes: notes.trim() || null,
      });
      await invalidate();
      showToast({ message: `Payment recorded — ${name} sees it too` });
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  return (
    <Modal title="Settle up" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="st-f">Friend</label>
          <select id="st-f" className="select" value={friend} onChange={(e) => {
            setFriend(e.target.value);
            const b = balanceFor(e.target.value);
            if (!linkTxn) { setDirection(b < 0n ? 'i_paid' : 'they_paid'); setAmount(b !== 0n ? minorToMajorString((b > 0n ? b : -b).toString(), currency) : ''); }
          }}>
            <option value="">Choose…</option>
            {people.map((f) => <option key={f.friend_id} value={f.friend_id}>{f.name}</option>)}
          </select>
          {friend && <span className="small muted">{owed > 0n ? <>{name} owes you <Money minor={owed} currency={currency} size="s" /></> : owed < 0n ? <>You owe {name} <Money minor={-owed} currency={currency} size="s" /></> : 'You’re settled up.'}</span>}
        </div>
        <div className="kind-picker" style={{ gridTemplateColumns: '1fr 1fr' }} role="group" aria-label="Who paid">
          <button type="button" aria-pressed={direction === 'they_paid'} onClick={() => setDirection('they_paid')} disabled={!!linkTxn && linkTxn.kind === 'expense'}>{friend ? `${name} paid me` : 'They paid me'}</button>
          <button type="button" aria-pressed={direction === 'i_paid'} onClick={() => setDirection('i_paid')} disabled={!!linkTxn && ['income', 'refund'].includes(linkTxn.kind)}>{friend ? `I paid ${name}` : 'I paid them'}</button>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="st-a">Amount ({currency})</label><input id="st-a" className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} disabled={!!linkTxn} /></div>
          <div className="field"><label htmlFor="st-w">Date</label><input id="st-w" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
        </div>
        {!linkTxn && (
          <div className="field">
            <label htmlFor="st-l">My matching bank transaction (optional)</label>
            <select id="st-l" className="select" value={link} onChange={(e) => {
              setLink(e.target.value);
              const t = recent.find((x) => x.id === e.target.value);
              if (t) { setAmount(minorToMajorString(t.amount_minor, t.currency)); setWhen(toLocalInput(t.occurred_at, tz)); }
            }}>
              <option value="">None</option>
              {linkable.map((t) => <option key={t.id} value={t.id}>{merchantName(t, merchants)} · {minorToMajorString(t.amount_minor, t.currency)} · {fmtDate(t.occurred_at, tz, t.date_precision)}</option>)}
            </select>
          </div>
        )}
        {(link || linkTxn) && <p className="small faint" style={{ marginTop: -6 }}>Your linked transaction won’t count as {direction === 'they_paid' ? 'income' : 'spending'}. {name} only sees the payment.</p>}
        <div className="field"><label htmlFor="st-n">Note (they see it)</label><input id="st-n" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></div>
        {err && <div className="banner banner--bad" role="alert">{err}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button>
      </form>
    </Modal>
  );
}

/** A recorded payment: link your own bank transaction to it, or delete it. */
export function PaymentModal({ paymentId, title, involvesMe, iPaid, myLink, onClose }: {
  paymentId: string; title: string; involvesMe: boolean; iPaid: boolean; myLink: string | null; onClose(): void;
}) {
  const { tz } = useTz();
  const { showToast } = useApp();
  const invalidate = useInvalidateFinancial();
  const merchants = useMerchants().data;
  const linkable = useLinkable(iPaid ? 'out' : 'in', myLink);
  const [link, setLink] = useState(myLink ?? '');
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, msg: string) {
    setErr(null);
    try { await fn(); await invalidate(); showToast({ message: msg }); onClose(); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); }
  }

  return (
    <Modal title="Payment" onClose={onClose}>
      <p style={{ marginTop: 0 }}>{title}</p>
      {involvesMe && (
        <div className="field">
          <label htmlFor="pm-l">My matching bank transaction</label>
          <select id="pm-l" className="select" value={link} onChange={(e) => setLink(e.target.value)}>
            <option value="">Not linked</option>
            {linkable.map((t) => <option key={t.id} value={t.id}>{merchantName(t, merchants)} · {minorToMajorString(t.amount_minor, t.currency)} · {fmtDate(t.occurred_at, tz, t.date_precision)}</option>)}
          </select>
          <span className="small faint">Linking stops that transaction counting as {iPaid ? 'spending' : 'income'}. Only you see the link.</span>
          <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={(link || null) === myLink}
            onClick={() => run(() => api.linkPayment(paymentId, link || null), link ? 'Linked' : 'Unlinked')}>Save link</button>
        </div>
      )}
      {err && <div className="banner banner--bad" role="alert">{err}</div>}
      <button className="pill pill--danger mt" style={{ width: '100%' }}
        onClick={() => window.confirm('Delete this payment for everyone?') && run(() => api.deletePayment(paymentId), 'Payment deleted')}>
        <Icon name="trash" /> Delete payment
      </button>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Friends screen
// ---------------------------------------------------------------------------
export function Friends() {
  const { currency } = useTz();
  const balances = useFriendBalances();
  const [adding, setAdding] = useState(false);
  const [settling, setSettling] = useState(false);
  const [sharedExpense, setSharedExpense] = useState(false);
  const t = balances.data?.totals.find((x) => x.currency === currency);
  const net = BigInt(t?.net ?? '0');
  const rows = balances.data?.friends ?? [];
  const otherTotals = balances.data?.totals.filter((x) => x.currency !== currency) ?? [];

  return (
    <>
      <section className="hero hero--blue" aria-labelledby="fr-title">
        <div className="hero__top">
          <h1 id="fr-title" style={{ margin: 0, fontSize: '1.4rem' }}>Friends</h1>
          <span className="row-flex" style={{ gap: 8 }}>
            <RefreshButton label="Refresh balances" />
            <button className="glass-btn" onClick={() => setAdding(true)} aria-label="Add friend"><Icon name="userPlus" /></button>
          </span>
        </div>
        <FriendsTabs active="friends" />
        <p className="hero__label">{net > 0n ? 'Overall, you are owed' : net < 0n ? 'Overall, you owe' : 'You’re all settled up'}</p>
        <div className="hero__amount"><Money minor={(net < 0n ? -net : net).toString()} currency={currency} size="xl" /></div>
        <div className="hero__sub" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="chip">You’re owed <Money minor={t?.owed_to_you ?? '0'} currency={currency} size="s" /></span>
          <span className="chip">You owe <Money minor={t?.you_owe ?? '0'} currency={currency} size="s" /></span>
        </div>
        {otherTotals.length > 0 && (
          <p className="tiny" style={{ textAlign: 'center', opacity: 0.8, margin: '10px 0 0' }}>
            Also: {otherTotals.map((o) => `${BigInt(o.net) >= 0n ? '+' : '−'}${formatMoney((BigInt(o.net) < 0n ? -BigInt(o.net) : BigInt(o.net)).toString(), o.currency).text}`).join(' · ')}
          </p>
        )}
      </section>

      <div className="sheet">
        <ErrorBanner error={balances.error} />
        <div className="pill-actions">
          <button className="pill" onClick={() => setSharedExpense(true)}><Icon name="receipt" /> Expense</button>
          <button className="pill pill--round" onClick={() => setSettling(true)} aria-label="Settle up"><Icon name="swap" /></button>
          <button className="pill" onClick={() => setAdding(true)}><Icon name="userPlus" /> Friend</button>
        </div>
        <p className="small faint" style={{ margin: '10px 4px 0' }}>
          To split something you already paid, open it under <b>Transactions</b> and tap <b>Split with friends</b>.
        </p>

        <section className="section" aria-labelledby="fl-title">
          <div className="section__head"><h2 className="section__title" id="fl-title">Balances</h2></div>
          {balances.isLoading ? <Skeleton n={4} /> : rows.length === 0 ? (
            <Empty icon="users">No friends yet. Add one by the email of their account.</Empty>
          ) : (
            <div className="list">
              {rows.map((f) => (
                <button key={f.friend_id} className="row" onClick={() => navigate(`/friends/${f.friend_id}`)} style={{ opacity: f.is_friend ? 1 : 0.6 }}>
                  <Avatar name={f.name} color={colorFor(f.friend_id)} />
                  <span style={{ minWidth: 0 }}>
                    <span className="row__title" style={{ display: 'block' }}>{f.name}</span>
                    <span className="row__sub">{f.is_friend ? f.email : 'No longer a friend'}</span>
                  </span>
                  <span className="row__amount"><BalanceLabel row={f} currency={currency} /></span>
                </button>
              ))}
            </div>
          )}
        </section>
        <p className="note">Friends are other people with an account here. Anything you share appears in their login too; your own transactions stay private.</p>
      </div>
      {adding && <AddFriendForm onClose={() => setAdding(false)} />}
      {settling && <SettleUp onClose={() => setSettling(false)} />}
      {sharedExpense && <SplitEditor onClose={() => setSharedExpense(false)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Friend detail
// ---------------------------------------------------------------------------
export function FriendDetail({ id }: { id: string }) {
  const { tz, currency } = useTz();
  const { showToast } = useApp();
  const qc = useQueryClient();
  const row = useFriendBalances().data?.friends.find((f) => f.friend_id === id);
  const activity = useFriendActivity(id);
  const [settling, setSettling] = useState(false);
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  const [openExpense, setOpenExpense] = useState<string | null>(null);
  const [openPayment, setOpenPayment] = useState<ActivityItem | null>(null);

  const main = row?.balances.find((b) => b.currency === currency) ?? row?.balances[0];
  const net = BigInt(main?.net ?? '0');
  const cur = main?.currency ?? currency;
  const name = row?.name ?? 'Friend';

  async function remind() {
    if (net <= 0n) return;
    const text = `Hi ${name}, just a reminder: you owe me ${formatMoney(net, cur).text}. It's in the Friends tab of the app.`;
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); showToast({ message: 'Reminder copied — paste it in a message' }); }
    } catch { /* user cancelled */ }
  }

  async function removeFriend() {
    if (!window.confirm(`Remove ${name} as a friend? Your shared history stays visible to both of you.`)) return;
    try {
      await api.removeFriend(id);
      await qc.invalidateQueries({ queryKey: ['balances'] });
      showToast({ message: `${name} removed` });
      navigate('/friends');
    } catch (x) {
      showToast({ message: x instanceof Error ? x.message : String(x) });
    }
  }

  const months = useMemo(() => {
    const out: Array<{ month: string; items: ActivityItem[] }> = [];
    for (const a of activity.data ?? []) {
      const m = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'long', year: 'numeric' }).format(new Date(a.occurred_at));
      const last = out[out.length - 1];
      if (last?.month === m) last.items.push(a); else out.push({ month: m, items: [a] });
    }
    return out;
  }, [activity.data, tz]);

  return (
    <>
      <section className="hero hero--blue" aria-label={name}>
        <div className="hero__top">
          <button className="glass-btn" onClick={() => (window.history.length > 1 ? window.history.back() : navigate('/friends'))} aria-label="Back"><Icon name="back" /></button>
          <span className="row-flex" style={{ gap: 8 }}>
            <RefreshButton />
            {row?.is_friend && <button className="glass-btn" onClick={() => setManaging(true)} aria-label="Friend settings"><Icon name="settings" /></button>}
          </span>
        </div>
        <div style={{ display: 'grid', placeItems: 'center', marginTop: 4 }}><Avatar name={name} color={colorFor(id)} size={60} /></div>
        <p className="hero__label" style={{ marginTop: 12 }}>{net > 0n ? `${name} owes you` : net < 0n ? `You owe ${name}` : `You and ${name} are settled up`}</p>
        {net !== 0n && <div className="hero__amount"><Money minor={(net < 0n ? -net : net).toString()} currency={cur} size="xl" /></div>}
        {row && row.balances.length > 1 && (
          <p className="tiny" style={{ textAlign: 'center', opacity: 0.8 }}>
            {row.balances.filter((b) => b !== main).map((b) => `${BigInt(b.net) > 0n ? 'owes you' : 'you owe'} ${formatMoney((BigInt(b.net) < 0n ? -BigInt(b.net) : BigInt(b.net)).toString(), b.currency).text}`).join(' · ')}
          </p>
        )}
      </section>

      <div className="sheet">
        <div className="pill-actions">
          <button className="pill" onClick={() => setSettling(true)}><Icon name="check" /> Settle up</button>
          <button className="pill pill--round" onClick={remind} disabled={net <= 0n} aria-label="Send a reminder"><Icon name="share" /></button>
          <button className="pill" onClick={() => setAdding(true)} disabled={!row?.is_friend}><Icon name="receipt" /> Expense</button>
        </div>

        <section className="section" aria-labelledby="act-title">
          <div className="section__head"><h2 className="section__title" id="act-title">Activity</h2></div>
          <ErrorBanner error={activity.error} />
          {activity.isLoading ? <Skeleton n={4} /> : months.length === 0 ? <Empty icon="receipt">Nothing shared with {name} yet.</Empty> : months.map((g) => (
            <section key={g.month} aria-label={g.month}>
              <h3 className="day-head">{g.month}</h3>
              <div className="list">
                {g.items.map((a, i) => {
                  const eff = BigInt(a.effect);
                  const isPay = a.type === 'payment';
                  const sub = isPay
                    ? (a.paid_by === 'friend' ? `${name} paid you` : `You paid ${name}`)
                    : (a.paid_by === 'you' ? `You paid ${formatMoney(a.total, a.currency).text}` : `${name} paid ${formatMoney(a.total, a.currency).text}`);
                  return (
                    <button key={(a.expense_id ?? a.payment_id ?? '') + i} className="row"
                      onClick={() => (isPay ? setOpenPayment(a) : setOpenExpense(a.expense_id))}>
                      <span className="row__icon" aria-hidden="true"><Icon name={isPay ? 'check' : 'receipt'} /></span>
                      <span style={{ minWidth: 0 }}>
                        <span className="row__title" style={{ display: 'block' }}>{isPay ? 'Payment' : a.title}</span>
                        <span className="row__sub">{fmtDate(a.occurred_at, tz)} · {sub}{a.group_name ? ` · ${a.group_name}` : ''}{a.notes ? ` · ${a.notes}` : ''}</span>
                      </span>
                      <span className="row__amount">
                        <span className="tiny" style={{ display: 'block', fontWeight: 600, color: isPay ? 'var(--ink-3)' : eff > 0n ? 'var(--good)' : 'var(--warn)' }}>
                          {isPay ? 'settled' : eff > 0n ? 'you lent' : 'you borrowed'}
                        </span>
                        <Money minor={(isPay ? BigInt(a.total) : eff < 0n ? -eff : eff).toString()} currency={a.currency} size="s" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </section>
        {row?.email && <p className="note">{row.email}</p>}
      </div>
      {settling && <SettleUp friendId={id} onClose={() => setSettling(false)} />}
      {adding && <SplitEditor presetFriendId={id} onClose={() => setAdding(false)} />}
      {openExpense && <SharedExpenseModal id={openExpense} onClose={() => setOpenExpense(null)} />}
      {openPayment && (
        <PaymentModal paymentId={openPayment.payment_id!} involvesMe iPaid={openPayment.paid_by === 'you'} myLink={openPayment.my_link}
          title={`${openPayment.paid_by === 'you' ? `You paid ${name}` : `${name} paid you`} ${formatMoney(openPayment.total, openPayment.currency).text} on ${fmtDate(openPayment.occurred_at, tz)}.`}
          onClose={() => setOpenPayment(null)} />
      )}
      {managing && (
        <Modal title={name} onClose={() => setManaging(false)}>
          <p className="small muted" style={{ marginTop: 0 }}>{row?.email}</p>
          <p className="small faint">Their name comes from their own profile. Removing a friend is only possible once you’re settled up; past shared expenses stay visible to both of you.</p>
          <button className="pill pill--danger mt" style={{ width: '100%' }} onClick={removeFriend}><Icon name="trash" /> Remove friend</button>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Shared-expense section on the transaction detail screen
// ---------------------------------------------------------------------------
export function SplitSection({ t }: { t: Txn }) {
  const { userId } = useApp();
  const me = userId ?? '';
  const isShared = !!t.shared_expense_id || isSplitPayer(t);
  const expense = useExpenseForTxn(t.id, isShared);
  const payment = usePaymentForTxn(t.id, !isShared);
  const invalidate = useInvalidateFinancial();
  const { showToast } = useApp();
  const [editing, setEditing] = useState(false);
  const [settling, setSettling] = useState(false);

  if (t.deleted_at || t.status === 'needs_review') return null;
  if ((isShared && expense.isLoading) || (!isShared && payment.isLoading)) return null;

  if (payment.data) {
    const p = payment.data;
    const iPaid = p.from.user_id === me;
    return (
      <section className="section">
        <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Repayment</h2>
        <div className="panel">
          <p style={{ margin: 0 }}>{iPaid ? `You paid ${p.to.name} back` : `${p.from.name} paid you back`} <Money minor={p.amount_minor} currency={p.currency} size="s" />{p.group ? ` (${p.group.name})` : ''}.</p>
          <p className="small faint">Not counted as {iPaid ? 'spending' : 'income'}.</p>
          <button className="pill" style={{ width: '100%' }} onClick={async () => { await api.linkPayment(p.id, null); await invalidate(); showToast({ message: 'Unlinked from the payment' }); }}>Not this payment</button>
        </div>
      </section>
    );
  }

  const e = expense.data;
  if (isShared && e) {
    const youPaid = e.payer.user_id === me;
    return (
      <section className="section">
        <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Shared expense</h2>
        <div className="panel">
          {e.group && (
            <button className="badge" style={{ border: 0, marginBottom: 8 }} onClick={() => navigate(`/groups/${e.group!.id}`)}>
              <Icon name="grid" size={12} /> {e.group.name}
            </button>
          )}
          <p className="small muted" style={{ marginTop: 0 }}>
            <b>{e.description}</b> · {youPaid ? 'You' : e.payer.name} paid {formatMoney(e.total_minor, e.currency).text}.{' '}
            {t.shared_expense_id ? 'This transaction is your share; its amount and date follow the shared expense.' : 'Only your share counts as spending.'}
          </p>
          <div className="list">
            {e.shares.map((s) => (
              <div key={s.user_id} className="row" style={{ gridTemplateColumns: '36px 1fr auto', minHeight: 48 }}>
                <Avatar name={s.user_id === me ? 'You' : s.name} color={colorFor(s.user_id, me)} size={32} />
                <span className="row__title" style={{ fontSize: '0.98rem' }}>{s.user_id === me ? 'You' : s.name}</span>
                <span className="row__amount">
                  <Money minor={s.share_minor} currency={e.currency} size="s" />
                  <span className="meta">{s.user_id === me ? 'your share' : youPaid ? 'owes you' : s.user_id === e.payer.user_id ? 'paid' : ''}</span>
                </span>
              </div>
            ))}
          </div>
          <p className="small faint">Added by {e.created_by.user_id === me ? 'you' : e.created_by.name} · everyone in it can see and edit it.</p>
          <button className="pill mt" style={{ width: '100%' }} onClick={() => setEditing(true)}><Icon name="split" /> Edit shared expense</button>
        </div>
        {editing && <SplitEditor txn={youPaid && !t.shared_expense_id ? t : undefined} existing={e} onClose={() => setEditing(false)} />}
      </section>
    );
  }

  return (
    <section className="section">
      <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Split</h2>
      {t.kind === 'expense' ? (
        <div className="stack">
          <button className="pill" onClick={() => setEditing(true)}><Icon name="users" /> Split with friends</button>
          <button className="pill" onClick={() => setSettling(true)}>This was me paying a friend back</button>
        </div>
      ) : (
        <button className="pill" style={{ width: '100%' }} onClick={() => setSettling(true)}><Icon name="users" /> {t.kind === 'transfer' ? 'This was a repayment with a friend' : 'This was a friend paying me back'}</button>
      )}
      {editing && <SplitEditor txn={t} onClose={() => setEditing(false)} />}
      {settling && <SettleUp linkTxn={t} onClose={() => setSettling(false)} />}
    </section>
  );
}
