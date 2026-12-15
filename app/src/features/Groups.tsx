import { useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { formatMoney, majorToMinor, minorToMajorString, simplifyDebts } from '@ft/domain';
import { Icon } from '../components/Icon';
import { Money } from '../components/Money';
import { Empty, ErrorBanner, Modal, Skeleton } from '../components/ui';
import { fmtDate, toLocalInput } from '../components/format';
import { isSplitPayer, merchantName } from '../components/TxnRow';
import { navigate } from '../router';
import { useApp } from '../state';
import { api } from '../services/api';
import { useFriendBalances, useGroupActivity, useGroupSummary, useGroups, useInvalidateFinancial, useMerchants, useRecent, useTz } from '../services/queries';
import type { GroupActivityItem, GroupKind, GroupSummary } from '../services/types';
import { localInputToIso } from './AddTransaction';
import { AddFriendForm, Avatar, colorFor, PaymentModal, RefreshButton, SharedExpenseModal, SplitEditor } from './Friends';

const KINDS: Array<{ id: GroupKind; label: string; icon: string }> = [
  { id: 'trip', label: 'Trip', icon: 'plane' },
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'couple', label: 'Couple', icon: 'heart' },
  { id: 'other', label: 'Other', icon: 'users' },
];
const kindIcon = (k: GroupKind) => KINDS.find((x) => x.id === k)?.icon ?? 'users';
const abs = (v: bigint) => (v < 0n ? -v : v);

/** Friends | Groups switch shown in both heroes. */
export function FriendsTabs({ active }: { active: 'friends' | 'groups' }) {
  return (
    <div className="segmented" role="tablist" aria-label="Friends or groups" style={{ marginTop: 12 }}>
      <button role="tab" aria-pressed={active === 'friends'} aria-selected={active === 'friends'} onClick={() => navigate('/friends')}><Icon name="users" /> Friends</button>
      <button role="tab" aria-pressed={active === 'groups'} aria-selected={active === 'groups'} onClick={() => navigate('/groups')}><Icon name="grid" /> Groups</button>
    </div>
  );
}

function GroupStatus({ balances, currency }: { balances: Array<{ currency: string; net: string }>; currency: string }) {
  const main = balances.find((b) => b.currency === currency) ?? balances[0];
  if (!main) return <span className="small faint">settled up</span>;
  const n = BigInt(main.net);
  return (
    <span style={{ textAlign: 'right', display: 'block' }}>
      <span className="tiny" style={{ display: 'block', fontWeight: 600, color: n > 0n ? 'var(--good)' : 'var(--warn)' }}>{n > 0n ? 'you get back' : 'you owe'}</span>
      <Money minor={abs(n).toString()} currency={main.currency} size="s" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Create / edit group
// ---------------------------------------------------------------------------
export function GroupForm({ summary, onClose }: { summary?: GroupSummary; onClose(): void }) {
  const qc = useQueryClient();
  const { showToast, userId } = useApp();
  const me = userId ?? '';
  const friends = useFriendBalances().data?.friends ?? [];
  // Your friends, plus anyone already in the group (they may be someone else's friend).
  const choices = [
    ...(summary?.members ?? []).filter((m) => m.user_id !== me).map((m) => ({ id: m.user_id, name: m.name })),
    ...friends.filter((f) => f.is_friend && !summary?.members.some((m) => m.user_id === f.friend_id)).map((f) => ({ id: f.friend_id, name: f.name })),
  ];
  const [name, setName] = useState(summary?.group.name ?? '');
  const [kind, setKind] = useState<GroupKind>(summary?.group.kind ?? 'trip');
  const [simplify, setSimplify] = useState(summary?.group.simplify_debts ?? true);
  const [members, setMembers] = useState<string[]>(summary?.members.map((m) => m.user_id).filter((id) => id !== me) ?? []);
  const [addingFriend, setAddingFriend] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!name.trim()) return setErr('Give the group a name.');
    if (!members.length) return setErr('Add at least one friend to the group.');
    setBusy(true);
    try {
      const id = await api.saveGroup({ id: summary?.group.id, name: name.trim(), kind, simplify_debts: simplify, member_ids: members });
      await Promise.all(['groups', 'group', 'group-activity'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      showToast({ message: summary ? 'Group updated for everyone' : 'Group created — members see it in their login' });
      onClose();
      if (!summary) navigate(`/groups/${id}`);
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  async function archive() {
    if (!summary) return;
    if (!window.confirm(summary.group.archived ? 'Unarchive this group for everyone?' : 'Archive this group for everyone in it?')) return;
    await api.saveGroup({ id: summary.group.id, archived: !summary.group.archived, member_ids: members });
    await Promise.all(['groups', 'group'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    onClose();
  }

  return (
    <Modal title={summary ? 'Edit group' : 'New group'} onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="field"><label htmlFor="g-n">Group name</label><input id="g-n" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Goa trip" /></div>
        <div className="field">
          <span className="label">Type</span>
          <div className="kind-picker" role="group" aria-label="Group type">
            {KINDS.map((k) => <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>{k.label}</button>)}
          </div>
        </div>
        <div className="field">
          <span className="label">Members (you’re always included)</span>
          <div className="chips" style={{ flexWrap: 'wrap' }} role="group" aria-label="Members">
            {choices.map((f) => (
              <button key={f.id} type="button" className="fchip" aria-pressed={members.includes(f.id)}
                onClick={() => setMembers((m) => (m.includes(f.id) ? m.filter((x) => x !== f.id) : [...m, f.id]))}>{f.name}</button>
            ))}
            {choices.length === 0 && <span className="small faint">No friends yet.</span>}
          </div>
          <button type="button" className="link-btn" onClick={() => setAddingFriend(true)}><Icon name="userPlus" size={16} /> Add a friend by email</button>
          <span className="small faint" style={{ display: 'block' }}>Everyone in the group sees all its expenses and payments in their own login.</span>
        </div>
        <label className="row-flex" style={{ minHeight: 44, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={simplify} onChange={(e) => setSimplify(e.target.checked)} style={{ width: 22, height: 22, marginTop: 2 }} />
          <span><b>Simplify debts</b><br /><span className="small muted">Suggest the fewest payments to settle everyone (e.g. if A owes B and B owes C, A pays C directly).</span></span>
        </label>
        {err && <div className="banner banner--bad mt" role="alert">{err}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy}>{busy ? 'Saving…' : summary ? 'Save' : 'Create group'}</button>
        {summary && <button type="button" className="pill mt" style={{ width: '100%' }} onClick={archive}>{summary.group.archived ? 'Unarchive group' : 'Archive group'}</button>}
      </form>
      {addingFriend && <AddFriendForm onClose={() => setAddingFriend(false)} onAdded={(id) => setMembers((m) => [...m, id])} />}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Record a payment between any two members
// ---------------------------------------------------------------------------
export function GroupPayment({ summary, preset, onClose }: {
  summary: GroupSummary; preset?: { from: string; to: string; amount: bigint; currency: string }; onClose(): void;
}) {
  const { tz, currency: defaultCurrency } = useTz();
  const { showToast, userId } = useApp();
  const me = userId ?? '';
  const invalidate = useInvalidateFinancial();
  const recent = useRecent(30).data ?? [];
  const merchants = useMerchants().data;
  const currency = preset?.currency ?? defaultCurrency;
  const people = summary.members.map((m) => ({ id: m.user_id, name: m.user_id === me ? 'You' : m.name }));
  const [from, setFrom] = useState<string>(preset?.from ?? '');
  const [to, setTo] = useState<string>(preset?.to ?? '');
  const [amount, setAmount] = useState(preset ? minorToMajorString(preset.amount.toString(), currency) : '');
  const [when, setWhen] = useState(toLocalInput(null, tz));
  const [link, setLink] = useState('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const involvesYou = from === me || to === me;
  const linkable = recent.filter((t) => !t.deleted_at && !t.shared_expense_id && !isSplitPayer(t) && t.status !== 'needs_review'
    && (from === me ? ['expense', 'transfer'] : ['income', 'refund', 'transfer']).includes(t.kind));
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!from || !to) return setErr('Choose who paid and who received.');
    if (from === to) return setErr('Payer and receiver must be different.');
    const minor = majorToMinor(amount, currency);
    if (minor === null || minor <= 0n) return setErr('Enter an amount greater than zero.');
    setBusy(true);
    try {
      await api.recordPayment({
        group_id: summary.group.id, from_user_id: from, to_user_id: to,
        amount_minor: minor.toString(), currency, occurred_at: localInputToIso(when, tz), notes: notes.trim() || null,
        transaction_id: involvesYou && link ? link : null,
      });
      await invalidate();
      showToast({ message: 'Payment recorded for the group' });
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
      setBusy(false);
    }
  }

  return (
    <Modal title="Record a payment" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="gp-f">Who paid</label>
            <select id="gp-f" className="select" value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">Choose…</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="gp-t">Paid to</label>
            <select id="gp-t" className="select" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose…</option>
              {people.filter((p) => p.id !== from).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        </div>
        <div className="grid-2">
          <div className="field"><label htmlFor="gp-a">Amount ({currency})</label><input id="gp-a" className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ''))} /></div>
          <div className="field"><label htmlFor="gp-w">Date</label><input id="gp-w" type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
        </div>
        {involvesYou && from && to && (
          <div className="field">
            <label htmlFor="gp-l">My matching bank transaction (optional)</label>
            <select id="gp-l" className="select" value={link} onChange={(e) => {
              setLink(e.target.value);
              const t = recent.find((x) => x.id === e.target.value);
              if (t) { setAmount(minorToMajorString(t.amount_minor, t.currency)); setWhen(toLocalInput(t.occurred_at, tz)); }
            }}>
              <option value="">None</option>
              {linkable.map((t) => <option key={t.id} value={t.id}>{merchantName(t, merchants)} · {minorToMajorString(t.amount_minor, t.currency)} · {fmtDate(t.occurred_at, tz, t.date_precision)}</option>)}
            </select>
            {link && <span className="small faint">That transaction won’t count as {from === me ? 'spending' : 'income'}. Only you see the link.</span>}
          </div>
        )}
        {from && to && !involvesYou && <p className="small muted">A payment between {nameOf(from)} and {nameOf(to)}: it changes the group balances only, not yours.</p>}
        <div className="field"><label htmlFor="gp-n">Note (the group sees it)</label><input id="gp-n" className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></div>
        {err && <div className="banner banner--bad" role="alert">{err}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Groups list
// ---------------------------------------------------------------------------
export function Groups() {
  const { currency } = useTz();
  const groups = useGroups();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const rows = (groups.data ?? []).filter((g) => showArchived || !g.archived);
  const archived = (groups.data ?? []).filter((g) => g.archived).length;
  const totals = useMemo(() => {
    let owed = 0n, owe = 0n;
    for (const g of groups.data ?? []) {
      if (g.archived) continue;
      const n = BigInt(g.my_balances.find((b) => b.currency === currency)?.net ?? '0');
      if (n > 0n) owed += n; else owe -= n;
    }
    return { owed, owe };
  }, [groups.data, currency]);

  return (
    <>
      <section className="hero hero--blue" aria-labelledby="g-title">
        <div className="hero__top">
          <h1 id="g-title" style={{ margin: 0, fontSize: '1.4rem' }}>Groups</h1>
          <span className="row-flex" style={{ gap: 8 }}>
            <RefreshButton label="Refresh groups" />
            <button className="glass-btn" onClick={() => setCreating(true)} aria-label="New group"><Icon name="plus" /></button>
          </span>
        </div>
        <FriendsTabs active="groups" />
        <div className="hero__sub" style={{ gap: 8, flexWrap: 'wrap', marginTop: 18 }}>
          <span className="chip">In groups you get back <Money minor={totals.owed} currency={currency} size="s" /></span>
          <span className="chip">You owe <Money minor={totals.owe} currency={currency} size="s" /></span>
        </div>
      </section>
      <div className="sheet">
        <ErrorBanner error={groups.error} />
        <button className="pill pill--dark" style={{ width: '100%' }} onClick={() => setCreating(true)}><Icon name="plus" /> Start a new group</button>
        <section className="section" aria-labelledby="gl-title">
          <div className="section__head">
            <h2 className="section__title" id="gl-title">Your groups</h2>
            {archived > 0 && <button className="link-btn" onClick={() => setShowArchived((v) => !v)}>{showArchived ? 'Hide archived' : `Archived (${archived})`}</button>}
          </div>
          {groups.isLoading ? <Skeleton h={80} n={3} /> : rows.length === 0 ? (
            <Empty icon="grid">No groups yet. Create one for a trip, your home, or anything you share.</Empty>
          ) : (
            <div className="stack">
              {rows.map((g) => (
                <button key={g.id} className="tile" style={{ minHeight: 0, flexDirection: 'row', alignItems: 'center', opacity: g.archived ? 0.55 : 1 }} onClick={() => navigate(`/groups/${g.id}`)}>
                  <span className="row__icon" style={{ width: 40, height: 40, borderRadius: 12, background: '#fff' }} aria-hidden="true"><Icon name={kindIcon(g.kind)} /></span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="row__title" style={{ display: 'block' }}>{g.name}</span>
                    <span className="row__sub" style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      You{g.member_names.length ? `, ${g.member_names.join(', ')}` : ''}
                    </span>
                  </span>
                  <GroupStatus balances={g.my_balances} currency={currency} />
                </button>
              ))}
            </div>
          )}
        </section>
        <p className="note">Groups are shared: every member sees the same expenses and balances. Your spending only counts your share.</p>
      </div>
      {creating && <GroupForm onClose={() => setCreating(false)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Group detail
// ---------------------------------------------------------------------------
export function GroupDetail({ id }: { id: string }) {
  const { tz, currency: defaultCurrency } = useTz();
  const { userId } = useApp();
  const me = userId ?? '';
  const summary = useGroupSummary(id);
  const activity = useGroupActivity(id);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<null | { from: string; to: string; amount: bigint; currency: string } | 'blank'>(null);
  const [openExpense, setOpenExpense] = useState<string | null>(null);
  const [openPayment, setOpenPayment] = useState<GroupActivityItem | null>(null);
  const [showing, setShowing] = useState<'balances' | 'settle' | null>(null);

  const s = summary.data;
  const currency = s?.spend[0]?.currency ?? defaultCurrency;
  const nameOf = (m: string | null) => (m === me ? 'You' : s?.members.find((x) => x.user_id === m)?.name ?? 'Former member');
  const myNet = BigInt(s?.nets.find((n) => n.member === me && n.currency === currency)?.net ?? '0');
  const spent = s?.spend.find((x) => x.currency === currency);

  const suggestions = useMemo(() => {
    if (!s) return [];
    if (!s.group.simplify_debts) return s.pairwise.filter((p) => p.currency === currency).map((p) => ({ from: p.from, to: p.to, amount: BigInt(p.amount) }));
    const nets = new Map<string, bigint>();
    for (const n of s.nets) if (n.currency === currency) nets.set(n.member, BigInt(n.net));
    return simplifyDebts(nets);
  }, [s, currency]);
  const otherCurrencies = [...new Set((s?.nets ?? []).map((n) => n.currency))].filter((c) => c !== currency);

  const months = useMemo(() => {
    const out: Array<{ month: string; items: GroupActivityItem[] }> = [];
    for (const a of activity.data ?? []) {
      const m = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'long', year: 'numeric' }).format(new Date(a.occurred_at));
      const last = out[out.length - 1];
      if (last?.month === m) last.items.push(a); else out.push({ month: m, items: [a] });
    }
    return out;
  }, [activity.data, tz]);

  if (summary.isLoading) return <div className="pad" style={{ paddingTop: 40 }}><Skeleton n={5} /></div>;
  if (!s) return <div className="pad" style={{ paddingTop: 40 }}><ErrorBanner error={summary.error ?? 'Group not found'} /></div>;

  return (
    <>
      <section className="hero hero--blue" aria-label={s.group.name}>
        <div className="hero__top">
          <button className="glass-btn" onClick={() => (window.history.length > 1 ? window.history.back() : navigate('/groups'))} aria-label="Back"><Icon name="back" /></button>
          <span className="row-flex" style={{ gap: 8 }}>
            <RefreshButton />
            <button className="glass-btn" onClick={() => setEditing(true)} aria-label="Edit group"><Icon name="settings" /></button>
          </span>
        </div>
        <div style={{ display: 'grid', placeItems: 'center', marginTop: 4 }}>
          <span className="glass-btn" style={{ width: 72, height: 72, borderRadius: 24 }} aria-hidden="true"><Icon name={kindIcon(s.group.kind)} size={32} /></span>
        </div>
        <p className="hero__label" style={{ marginTop: 10, fontWeight: 600, opacity: 1 }}>{s.group.name}{s.group.archived ? ' (archived)' : ''}</p>
        <p className="hero__label" style={{ margin: '0 0 6px' }}>{myNet > 0n ? 'You get back' : myNet < 0n ? 'You owe' : 'You’re settled up in this group'}</p>
        {myNet !== 0n && <div className="hero__amount"><Money minor={abs(myNet).toString()} currency={currency} size="xl" /></div>}
        <div className="hero__sub" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="chip">Total spent <Money minor={spent?.total ?? '0'} currency={currency} size="s" /></span>
          <span className="chip">{s.members.length} people</span>
        </div>
      </section>

      <div className="sheet">
        <div className="pill-actions">
          <button className="pill" onClick={() => setAdding(true)}><Icon name="receipt" /> Expense</button>
          <button className="pill pill--round" onClick={() => setPaying('blank')} aria-label="Record a payment"><Icon name="swap" /></button>
          <button className="pill" onClick={() => setEditing(true)}><Icon name="userPlus" /> Members</button>
        </div>

        <div className="grid-2 mt">
          <button className="tile tile--compact" onClick={() => setShowing('balances')}>
            <span className="tile__head"><span>Balances</span><span className="tile__icon"><Icon name="users" size={18} /></span></span>
            <span className="small">{myNet > 0n ? <>You get back <b><Money minor={abs(myNet).toString()} currency={currency} size="s" /></b></> : myNet < 0n ? <>You owe <b><Money minor={abs(myNet).toString()} currency={currency} size="s" /></b></> : 'Everyone’s settled up'}</span>
          </button>
          <button className="tile tile--compact" onClick={() => setShowing('settle')}>
            <span className="tile__head"><span>{s.group.simplify_debts ? 'Settle up' : 'Who owes whom'}</span><span className="tile__icon"><Icon name="check" size={18} /></span></span>
            <span className="small">{suggestions.length === 0 ? 'Nothing to settle' : `${suggestions.length} suggested payment${suggestions.length === 1 ? '' : 's'}`}</span>
          </button>
        </div>

        <section className="section" aria-labelledby="ge-title">
          <div className="section__head"><h2 className="section__title" id="ge-title">Expenses</h2></div>
          <ErrorBanner error={activity.error} />
          {activity.isLoading ? <Skeleton n={3} /> : months.length === 0 ? <Empty icon="receipt">No expenses yet. Tap Expense to add the first one.</Empty> : months.map((g) => (
            <section key={g.month} aria-label={g.month}>
              <h3 className="day-head">{g.month}</h3>
              <div className="list">
                {g.items.map((a, i) => {
                  const eff = BigInt(a.effect);
                  const isPay = a.type === 'payment';
                  const label = isPay ? 'settled' : !a.involves_you ? 'not involved' : eff > 0n ? 'you lent' : eff < 0n ? 'you borrowed' : 'your share only';
                  return (
                    <button key={(a.expense_id ?? a.payment_id ?? '') + i} className="row"
                      onClick={() => (isPay ? setOpenPayment(a) : setOpenExpense(a.expense_id))}
                      aria-label={isPay ? `${nameOf(a.from_id)} paid ${nameOf(a.to_id)}` : undefined}>
                      <span className="row__icon" aria-hidden="true"><Icon name={isPay ? 'check' : 'receipt'} /></span>
                      <span style={{ minWidth: 0 }}>
                        <span className="row__title" style={{ display: 'block' }}>{isPay ? `${nameOf(a.from_id)} paid ${nameOf(a.to_id)}` : a.title}</span>
                        <span className="row__sub">{fmtDate(a.occurred_at, tz)}{!isPay && ` · ${nameOf(a.from_id)} paid ${formatMoney(a.total, a.currency).text}`}</span>
                      </span>
                      <span className="row__amount">
                        <span className="tiny" style={{ display: 'block', fontWeight: 600, color: isPay || !a.involves_you || eff === 0n ? 'var(--ink-3)' : eff > 0n ? 'var(--good)' : 'var(--warn)' }}>{label}</span>
                        <Money minor={(isPay || !a.involves_you || eff === 0n ? BigInt(a.total) : abs(eff)).toString()} currency={a.currency} size="s" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </section>
      </div>
      {showing === 'balances' && (
        <Modal title="Balances" onClose={() => setShowing(null)}>
          <div className="list">
            {s.members.map((m) => {
              const n = BigInt(s.nets.find((x) => x.member === m.user_id && x.currency === currency)?.net ?? '0');
              const you = m.user_id === me;
              return (
                <div key={m.user_id} className="row" style={{ gridTemplateColumns: '36px 1fr auto' }}>
                  <Avatar name={nameOf(m.user_id)} color={colorFor(m.user_id, me)} />
                  <span className="row__title">{nameOf(m.user_id)}</span>
                  <span className="row__amount">
                    {n === 0n ? <span className="small faint">settled up</span> : (
                      <>
                        <span className="tiny" style={{ display: 'block', fontWeight: 600, color: n > 0n ? 'var(--good)' : 'var(--warn)' }}>{n > 0n ? (you ? 'you get back' : 'gets back') : (you ? 'you owe' : 'owes')}</span>
                        <Money minor={abs(n).toString()} currency={currency} size="s" />
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          {otherCurrencies.length > 0 && <p className="small faint">Balances in other currencies ({otherCurrencies.join(', ')}) are kept separately and never converted.</p>}
        </Modal>
      )}
      {showing === 'settle' && (
        <Modal title={s.group.simplify_debts ? 'Suggested payments' : 'Who owes whom'} onClose={() => setShowing(null)}>
          {suggestions.length === 0 ? <Empty icon="check">Everyone is settled up.</Empty> : (
            <div className="stack">
              {suggestions.map((t, i) => (
                <div key={i} className="panel" style={{ padding: 12 }}>
                  <div className="spread">
                    <span className="row-flex" style={{ gap: 8, minWidth: 0 }}>
                      <Avatar name={nameOf(t.from)} color={colorFor(t.from, me)} size={32} />
                      <span style={{ minWidth: 0 }}>
                        <b>{nameOf(t.from)}</b> {t.from === me ? 'pay' : 'pays'} <b>{nameOf(t.to)}</b>
                        <span style={{ display: 'block' }}><Money minor={t.amount} currency={currency} size="s" /></span>
                      </span>
                    </span>
                    <button className="pill" style={{ minHeight: 40, padding: '0 14px' }} onClick={() => { setShowing(null); setPaying({ ...t, currency }); }}>Record</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {s.group.simplify_debts && <p className="small faint">Simplified: the fewest payments that settle everyone. Turn this off in the group settings to see who owes whom directly.</p>}
        </Modal>
      )}
      {editing && <GroupForm summary={s} onClose={() => setEditing(false)} />}
      {adding && <SplitEditor groupId={id} onClose={() => setAdding(false)} />}
      {paying && <GroupPayment summary={s} preset={paying === 'blank' ? undefined : paying} onClose={() => setPaying(null)} />}
      {openExpense && <SharedExpenseModal id={openExpense} groupId={id} onClose={() => setOpenExpense(null)} />}
      {openPayment && (
        <PaymentModal paymentId={openPayment.payment_id!} involvesMe={openPayment.involves_you} iPaid={openPayment.from_id === me} myLink={null}
          title={`${nameOf(openPayment.from_id)} paid ${nameOf(openPayment.to_id)} ${formatMoney(openPayment.total, openPayment.currency).text} on ${fmtDate(openPayment.occurred_at, tz)}.`}
          onClose={() => setOpenPayment(null)} />
      )}
    </>
  );
}
