/**
 * Shared expenses between registered users — friends, visibility, ledgers,
 * balances, payments, groups and privacy (LOCAL stack only).
 *
 * Users (from seed.sql): owner@, other@, third@example.test.
 * Every test works on its own rows and compares deltas, so reruns and data
 * created by hand in the local app don't affect the results.
 */
import { execSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const st = JSON.parse(execSync('npx supabase status -o json', { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(st.API_URL)) throw new Error('Refusing to run against a non-local backend');

async function signIn(email: string) {
  const c = createClient(st.API_URL, st.PUBLISHABLE_KEY ?? st.ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password: 'local-dev-password' });
  if (error) throw error;
  return { c, id: data.user!.id };
}
const ok = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };

let owner: SupabaseClient, other: SupabaseClient, third: SupabaseClient;
let O: string, B: string, C: string;
const tag = Date.now().toString(36);
const when = new Date(Date.UTC(2033, 4, 12, 6)).toISOString();
const range = { p_start: new Date(Date.UTC(2033, 4, 1)).toISOString(), p_end: new Date(Date.UTC(2033, 5, 1)).toISOString() };
const inr = (s: any) => s.currencies.find((c: any) => c.currency === 'INR') ?? { gross_expense: '0', income: '0', paid_for_friends: '0' };
const spent = async (c: SupabaseClient) => BigInt(inr(ok(await c.rpc('report_month_summary', range))).gross_expense);
const balance = async (c: SupabaseClient, withUser: string) => {
  const b = ok(await c.rpc('friend_balances')) as any;
  return BigInt(b.friends.find((f: any) => f.friend_id === withUser)?.balances.find((x: any) => x.currency === 'INR')?.net ?? '0');
};
const cleanup: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  ({ c: owner, id: O } = await signIn('owner@example.test'));
  ({ c: other, id: B } = await signIn('other@example.test'));
  ({ c: third, id: C } = await signIn('third@example.test'));
  ok(await owner.rpc('add_friend', { p_email: 'other@example.test' }));
  ok(await owner.rpc('add_friend', { p_email: 'THIRD@example.test ' }));
});
afterAll(async () => { for (const f of cleanup.reverse()) await f(); });

describe('friends are registered accounts', () => {
  it('adding by email is mutual and shows the account name', async () => {
    const mine = ok(await owner.rpc('friend_balances')) as any;
    expect(mine.me).toBe(O);
    expect(mine.friends.find((f: any) => f.friend_id === B)).toMatchObject({ name: 'Other', email: 'other@example.test', is_friend: true });
    const theirs = ok(await other.rpc('friend_balances')) as any;
    expect(theirs.friends.some((f: any) => f.friend_id === O && f.is_friend)).toBe(true);
  });

  it('rejects unknown emails and your own email', async () => {
    expect((await owner.rpc('add_friend', { p_email: `nobody-${tag}@example.test` })).error?.message).toMatch(/No account uses that email/);
    expect((await owner.rpc('add_friend', { p_email: 'owner@example.test' })).error?.message).toMatch(/your own email/);
  });

  it('friendships, people and expenses are not writable directly', async () => {
    expect((await owner.from('friendships').insert({ user_id: O, friend_user_id: C })).error).not.toBeNull();
    expect((await owner.from('shared_expenses').insert({ payer_user_id: O, total_minor: 1, currency: 'INR', description: 'x', occurred_at: when })).error).not.toBeNull();
  });
});

describe('an expense you paid, split with a friend', () => {
  let txnId: string, expenseId: string;

  it('is visible to the friend, and each side counts only their share', async () => {
    const [o0, b0, bal0] = [await spent(owner), await spent(other), await balance(owner, B)];
    txnId = ok(await owner.rpc('create_manual_transaction', { p: { kind: 'expense', amount_minor: '90000', occurred_at: when, merchant_label: `Swiggy order ${tag}` } })).id as string;
    const r = ok(await owner.rpc('save_shared_expense', { p: {
      payer_transaction_id: txnId, total_minor: '90000', method: 'equal', description: `Dinner ${tag}`,
      shares: [{ user_id: O, share_minor: '45000' }, { user_id: B, share_minor: '45000' }],
    } })) as any;
    expenseId = r.expense_id;
    cleanup.push(() => owner.rpc('delete_transaction', { p_id: txnId }));
    expect(r.transaction_id).toBe(txnId);

    // Owner: the bank transaction now counts as 45000 (90000 − 45000 lent).
    expect((await spent(owner)) - o0).toBe(45000n);
    // Friend: gets their own share transaction.
    expect((await spent(other)) - b0).toBe(45000n);
    const share = ok(await other.from('transactions').select('id, amount_minor::text, source, merchant_label, shared_expense_id').eq('shared_expense_id', expenseId).single()) as any;
    expect(share).toMatchObject({ amount_minor: '45000', source: 'shared', merchant_label: `Dinner ${tag}` });
    // Balances are symmetric.
    expect((await balance(owner, B)) - bal0).toBe(45000n);
    expect((await balance(other, O)) + bal0).toBe(-45000n);
  });

  it('the friend sees the shared expense but never the payer\'s own transaction', async () => {
    const e = ok(await other.rpc('shared_expense', { p_id: expenseId })) as any;
    expect(e).toMatchObject({ description: `Dinner ${tag}`, total_minor: '90000', payer_linked: true, payer: { user_id: O, name: 'Owner' } });
    expect(e.my_transaction_id).not.toBe(txnId);
    expect(JSON.stringify(e)).not.toContain(txnId);
    expect(JSON.stringify(e)).not.toContain('Swiggy');
    const peek = ok(await other.from('transactions').select('id').eq('id', txnId)) as any[];
    expect(peek).toHaveLength(0);
    const viaEmbed = ok(await other.from('shared_expenses').select('payer_transaction_id').eq('id', expenseId).single()) as any;
    // The id alone exposes nothing (RLS hides the row), but make sure it's not joinable.
    if (viaEmbed.payer_transaction_id) expect((ok(await other.from('transactions').select('id').eq('id', viaEmbed.payer_transaction_id)) as any[]).length).toBe(0);
  });

  it('a third person who is not involved sees nothing', async () => {
    expect(ok(await third.rpc('shared_expense', { p_id: expenseId }))).toBeNull();
    expect(ok(await third.from('shared_expenses').select('id').eq('id', expenseId))).toHaveLength(0);
    expect(ok(await third.from('shared_expense_shares').select('user_id').eq('expense_id', expenseId))).toHaveLength(0);
  });

  it('the friend can edit it; the owner sees the change and stale edits conflict', async () => {
    const e = ok(await other.rpc('shared_expense', { p_id: expenseId })) as any;
    ok(await other.rpc('save_shared_expense', { p: {
      id: expenseId, expected_revision: e.revision, total_minor: '90000', method: 'exact', description: `Dinner ${tag} (edited)`,
      shares: [{ user_id: O, share_minor: '30000' }, { user_id: B, share_minor: '60000' }],
    } }));
    const seen = ok(await owner.rpc('shared_expense', { p_id: expenseId })) as any;
    expect(seen).toMatchObject({ description: `Dinner ${tag} (edited)`, updated_by: { user_id: B } });
    const share = ok(await other.from('transactions').select('amount_minor::text').eq('shared_expense_id', expenseId).single()) as any;
    expect(share.amount_minor).toBe('60000');
    const stale = await owner.rpc('save_shared_expense', { p: { id: expenseId, expected_revision: e.revision, total_minor: '90000',
      shares: [{ user_id: O, share_minor: '45000' }, { user_id: B, share_minor: '45000' }] } });
    expect(stale.error?.message).toMatch(/Someone else changed/);
  });

  it('only the payer can change the total of a linked expense', async () => {
    const r = await other.rpc('save_shared_expense', { p: { id: expenseId, total_minor: '100000',
      shares: [{ user_id: O, share_minor: '50000' }, { user_id: B, share_minor: '50000' }] } });
    expect(r.error?.message).toMatch(/only they can change the total/);
    const link = await other.rpc('save_shared_expense', { p: { id: expenseId, total_minor: '90000', payer_transaction_id: txnId,
      shares: [{ user_id: O, share_minor: '45000' }, { user_id: B, share_minor: '45000' }] } });
    expect(link.error?.message).toMatch(/only the person who paid/);
  });

  it('share and linked transactions are locked; categories stay editable', async () => {
    const share = ok(await other.from('transactions').select('id, revision').eq('shared_expense_id', expenseId).single()) as any;
    const amt = await other.rpc('update_transaction', { p_id: share.id, p_expected_revision: share.revision, p_changes: { amount_minor: '1' } });
    expect(amt.error?.message).toMatch(/your share of a shared expense/);
    expect((await other.rpc('delete_transaction', { p_id: share.id })).error?.message).toMatch(/your share of a shared expense/);
    const cats = ok(await other.from('categories').select('id').limit(1)) as any[];
    ok(await other.rpc('update_transaction', { p_id: share.id, p_expected_revision: share.revision, p_changes: { category_id: cats[0].id } }));
    const t = ok(await owner.from('transactions').select('revision').eq('id', txnId).single()) as any;
    expect((await owner.rpc('update_transaction', { p_id: txnId, p_expected_revision: t.revision, p_changes: { amount_minor: '1' } })).error?.message)
      .toMatch(/linked to a shared expense/);
    expect((await owner.rpc('delete_transaction', { p_id: txnId })).error?.message).toMatch(/linked to a shared expense/);
  });

  it('deleting the expense removes the friend\'s share and restores the payer\'s full amount', async () => {
    const [o0, b0] = [await spent(owner), await spent(other)];
    ok(await other.rpc('delete_shared_expense', { p_id: expenseId }));
    expect((await spent(owner)) - o0).toBe(60000n); // back to the full 90000 (it counted 30000)
    expect((await spent(other)) - b0).toBe(-60000n);
    const share = ok(await other.from('transactions').select('deleted_at').eq('shared_expense_id', expenseId).single()) as any;
    expect(share.deleted_at).not.toBeNull();
  });
});

describe('a friend paid', () => {
  it('creates share transactions for everyone (typed, no bank link) and the payer can link later', async () => {
    const [o0, b0] = [await spent(owner), await spent(other)];
    const r = ok(await owner.rpc('save_shared_expense', { p: {
      payer_user_id: B, total_minor: '60000', method: 'equal', description: `Cab ${tag}`, occurred_at: when,
      shares: [{ user_id: O, share_minor: '30000' }, { user_id: B, share_minor: '30000' }],
    } })) as any;
    cleanup.push(() => owner.rpc('delete_shared_expense', { p_id: r.expense_id }));
    expect(r.transaction_id).toBeTruthy();
    expect((await spent(owner)) - o0).toBe(30000n);
    expect((await spent(other)) - b0).toBe(30000n); // payer's own share, until they link their bank debit

    // The payer links their own (e.g. SMS) transaction: their share transaction goes away, the debit counts net.
    const bank = ok(await other.rpc('create_manual_transaction', { p: { kind: 'expense', amount_minor: '60000', occurred_at: when, merchant_label: `Uber ${tag}` } })).id as string;
    const e = ok(await other.rpc('shared_expense', { p_id: r.expense_id })) as any;
    ok(await other.rpc('save_shared_expense', { p: { id: r.expense_id, payer_transaction_id: bank, total_minor: '60000', method: 'equal',
      shares: e.shares.map((s: any) => ({ user_id: s.user_id, share_minor: s.share_minor })) } }));
    expect((await spent(other)) - b0).toBe(30000n); // 60000 bank debit − 30000 lent; no double count
    const own = ok(await other.from('transactions').select('deleted_at').eq('shared_expense_id', r.expense_id).single()) as any;
    expect(own.deleted_at).not.toBeNull();
    // Unlink (delete the expense) before deleting the bank transaction; the guard blocks it while linked.
    cleanup.push(async () => { await other.rpc('delete_shared_expense', { p_id: r.expense_id }); return other.rpc('delete_transaction', { p_id: bank }); });
  });

  it('cannot split with someone who isn\'t your friend outside a group', async () => {
    const { data: fr } = await other.rpc('friend_balances');
    const otherIsFriendsWithThird = (fr as any).friends.some((f: any) => f.friend_id === C && f.is_friend);
    if (otherIsFriendsWithThird) return; // someone made them friends by hand; nothing to assert
    const r = await other.rpc('save_shared_expense', { p: { total_minor: '1000', description: 'x', occurred_at: when,
      shares: [{ user_id: B, share_minor: '500' }, { user_id: C, share_minor: '500' }] } });
    expect(r.error?.message).toMatch(/only split with your friends/);
  });
});

describe('payments', () => {
  it('are shared, change both balances, and each side links only their own transaction', async () => {
    const bal0 = await balance(owner, B);
    const inc0 = BigInt(inr(ok(await owner.rpc('report_month_summary', range))).income);
    const credit = ok(await owner.rpc('create_manual_transaction', { p: { kind: 'income', amount_minor: '20000', occurred_at: when, merchant_label: `UPI from Other ${tag}` } })).id as string;
    cleanup.push(() => owner.rpc('delete_transaction', { p_id: credit }));
    const id = ok(await other.rpc('record_payment', { p: { from_user_id: B, to_user_id: O, amount_minor: '20000', occurred_at: when } })) as string;
    cleanup.push(() => other.rpc('delete_payment', { p_id: id }));
    expect((await balance(owner, B)) - bal0).toBe(-20000n);
    expect((await balance(other, O)) + bal0).toBe(20000n);

    ok(await owner.rpc('link_payment_transaction', { p_payment: id, p_txn: credit }));
    expect(BigInt(inr(ok(await owner.rpc('report_month_summary', range))).income) - inc0).toBe(0n);
    expect((ok(await owner.rpc('payment_for_transaction', { p_txn: credit })) as any).id).toBe(id);
    // The other side can't see or reuse owner's link.
    expect(ok(await other.from('payment_links').select('transaction_id').eq('payment_id', id))).toHaveLength(0);
    expect((await other.rpc('link_payment_transaction', { p_payment: id, p_txn: credit })).error).not.toBeNull();
    expect(ok(await third.from('payments').select('id').eq('id', id))).toHaveLength(0);
  });
});

describe('groups', () => {
  let groupId: string;
  it('are shared with every member; expenses that don\'t involve you still show in the group', async () => {
    groupId = ok(await owner.rpc('save_group', { p: { name: `Goa ${tag}`, kind: 'trip', member_ids: [B, C] } })) as string;
    cleanup.push(() => owner.rpc('save_group', { p: { id: groupId, archived: true } }));
    const list = ok(await third.rpc('group_list')) as any[];
    expect(list.find((g) => g.id === groupId)).toMatchObject({ name: `Goa ${tag}`, member_count: 3 });

    // Third paid for Other only (doesn't involve owner); third and other aren't friends — groups allow it.
    const e1 = ok(await third.rpc('save_shared_expense', { p: { group_id: groupId, payer_user_id: C, total_minor: '40000', method: 'equal',
      description: `Scooter ${tag}`, occurred_at: when, shares: [{ user_id: B, share_minor: '20000' }, { user_id: C, share_minor: '20000' }] } })) as any;
    // Owner paid for all three.
    const e2 = ok(await owner.rpc('save_shared_expense', { p: { group_id: groupId, total_minor: '90000', method: 'equal',
      description: `Villa ${tag}`, occurred_at: when, shares: [O, B, C].map((u) => ({ user_id: u, share_minor: '30000' })) } })) as any;
    cleanup.push(() => owner.rpc('delete_shared_expense', { p_id: e1.expense_id }), () => owner.rpc('delete_shared_expense', { p_id: e2.expense_id }));

    const s = ok(await other.rpc('group_summary', { p_group_id: groupId })) as any;
    const net = (u: string) => BigInt(s.nets.find((n: any) => n.member === u)?.net ?? '0');
    expect(net(O)).toBe(60000n);
    expect(net(B)).toBe(-50000n);
    expect(net(C)).toBe(-10000n);
    expect(net(O) + net(B) + net(C)).toBe(0n);
    expect(s.members.map((m: any) => m.user_id).sort()).toEqual([O, B, C].sort());
    // Owner sees the scooter expense in the group (not involved, effect 0) but has no transaction for it.
    const act = ok(await owner.rpc('group_activity', { p_group_id: groupId })) as any[];
    expect(act.find((a) => a.expense_id === e1.expense_id)).toMatchObject({ involves_you: false, effect: '0' });
    expect(ok(await owner.from('transactions').select('id').eq('shared_expense_id', e1.expense_id))).toHaveLength(0);
  });

  it('members involved in expenses can\'t be removed', async () => {
    ok(await owner.rpc('save_group', { p: { id: groupId, member_ids: [B, C] } }));
    const r = await owner.rpc('save_group', { p: { id: groupId, member_ids: [B] } });
    expect(r.error?.message).toMatch(/can't be removed/);
  });

  it('a group payment between two other members moves their nets only', async () => {
    const before = ok(await owner.rpc('group_summary', { p_group_id: groupId })) as any;
    const id = ok(await third.rpc('record_payment', { p: { group_id: groupId, from_user_id: B, to_user_id: C, amount_minor: '5000', occurred_at: when } })) as string;
    cleanup.push(() => third.rpc('delete_payment', { p_id: id }));
    const after = ok(await owner.rpc('group_summary', { p_group_id: groupId })) as any;
    const d = (u: string) => BigInt(after.nets.find((n: any) => n.member === u)?.net ?? '0') - BigInt(before.nets.find((n: any) => n.member === u)?.net ?? '0');
    expect(d(B)).toBe(5000n);
    expect(d(C)).toBe(-5000n);
    expect(d(O)).toBe(0n);
  });
});

describe('remove friend', () => {
  it('is blocked while there is a balance', async () => {
    const r = ok(await owner.rpc('save_shared_expense', { p: { total_minor: '1000', description: `Tea ${tag}`, occurred_at: when,
      shares: [{ user_id: O, share_minor: '500' }, { user_id: C, share_minor: '500' }] } })) as any;
    expect((await owner.rpc('remove_friend', { p_user: C })).error?.message).toMatch(/Settle up first/);
    ok(await owner.rpc('delete_shared_expense', { p_id: r.expense_id }));
  });
});
