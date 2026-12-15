import { supabase } from './supabase';
import type {
  ActivityItem, FriendBalances, GroupActivityItem, GroupListItem, GroupSummary, PaymentInfo, SharedExpense,
  Account, AuditEntry, BudgetRow, Category, IngestionEvent, IntegrationStatus, Merchant, MonthSummary, Profile, ReviewItem, SeriesPoint, Txn,
} from './types';

export class ApiError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}

function unwrap<T>(r: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (r.error) {
    const conflict = /revision_conflict/.test(r.error.message);
    throw new ApiError(conflict ? 'This transaction was changed elsewhere. Reload and try again.' : r.error.message, conflict ? 'conflict' : r.error.code);
  }
  return r.data as T;
}

// Ask PostgREST for amounts as strings so bigint never passes through float.
export const TXN_COLS =
  'id,kind,amount_minor::text,currency,occurred_at,date_precision,date_source,account_id,counterparty_account_id,merchant_id,merchant_label,category_id,status,source,original_transaction_id,notes,revision,deleted_at,created_at,shared_expense_id,payer_of:shared_expenses!shared_expenses_payer_txn_fk(id,deleted_at)';

export interface TxnFilters {
  kind?: string | null;
  status?: 'review' | 'confirmed' | 'excluded' | null;
  source?: string | null;
  category_id?: string | null;
  account_id?: string | null;
  merchant_ids?: string[];
  q?: string;
  from?: string | null;
  to?: string | null;
  includeDeleted?: boolean;
}

export const PAGE = 30;

export const api = {
  async profile(): Promise<Profile> {
    return unwrap(await supabase().from('profiles').select('*').single());
  },
  async updateProfile(p: Partial<Profile>) {
    const { user_id: _u, ...rest } = p as Profile;
    const { data: u } = await supabase().auth.getUser();
    return unwrap(await supabase().from('profiles').update(rest).eq('user_id', u.user!.id).select('*').single());
  },
  async categories(): Promise<Category[]> {
    const load = async () => unwrap(await supabase().from('categories').select('*').is('archived_at', null).order('name')) as Category[];
    const cats = await load();
    if (cats.length) return cats;
    // An account created before the database was set up has no default categories: repair once.
    unwrap(await supabase().rpc('ensure_my_defaults'));
    return load();
  },
  async createCategory(name: string, color: string | null, icon: string | null) {
    const { data: u } = await supabase().auth.getUser();
    return unwrap(await supabase().from('categories').insert({ name, color, icon, user_id: u.user!.id }).select('*').single());
  },
  async accounts(): Promise<Account[]> {
    return unwrap(await supabase().from('accounts').select('*').order('archived_at', { nullsFirst: true }).order('name'));
  },
  async saveAccount(a: Partial<Account> & { name: string }) {
    // Only these columns are writable (column-level grants); sending the whole row
    // (id, user_id, created_at…) fails with "permission denied for table accounts".
    const fields = {
      name: a.name, account_type: a.account_type, institution: a.institution ?? null,
      masked_identifier: a.masked_identifier ?? null, ...(a.currency ? { currency: a.currency } : {}),
      ...('archived_at' in a ? { archived_at: a.archived_at ?? null } : {}),
    };
    if (a.id) return unwrap(await supabase().from('accounts').update(fields).eq('id', a.id).select('*').single());
    const { data: u } = await supabase().auth.getUser();
    return unwrap(await supabase().from('accounts').insert({ ...fields, user_id: u.user!.id }).select('*').single());
  },
  async merchants(): Promise<Merchant[]> {
    return unwrap(await supabase().from('merchants').select('id,canonical_name,platform_type,category_hint').order('canonical_name'));
  },

  async monthSummary(start: Date, end: Date): Promise<MonthSummary> {
    return unwrap(await supabase().rpc('report_month_summary', { p_start: start.toISOString(), p_end: end.toISOString() }));
  },
  async series(start: Date, end: Date, bucket: 'day' | 'month', tz: string, currency: string): Promise<SeriesPoint[]> {
    return unwrap(await supabase().rpc('report_series', { p_start: start.toISOString(), p_end: end.toISOString(), p_bucket: bucket, p_tz: tz, p_currency: currency }));
  },
  async budgetStatus(monthStart: string): Promise<BudgetRow[]> {
    return unwrap(await supabase().rpc('budget_status', { p_month_start: monthStart }));
  },
  async saveBudget(category_id: string, month_start: string, amount_minor: string, currency: string) {
    // Only amount_minor is updatable (column grant), so update an existing budget
    // explicitly instead of upserting every column.
    const existing = unwrap(await supabase().from('budgets').select('id')
      .eq('category_id', category_id).eq('month_start', month_start).eq('currency', currency).maybeSingle()) as { id: string } | null;
    if (existing) return unwrap(await supabase().from('budgets').update({ amount_minor }).eq('id', existing.id).select('id').single());
    const { data: u } = await supabase().auth.getUser();
    return unwrap(await supabase().from('budgets').insert({ user_id: u.user!.id, category_id, month_start, amount_minor, currency }).select('id').single());
  },
  async deleteBudget(id: string) {
    return unwrap(await supabase().from('budgets').delete().eq('id', id));
  },

  /** Keyset (cursor) pagination on (occurred_at desc, id desc). */
  async transactions(f: TxnFilters, cursor: { occurred_at: string; id: string } | null): Promise<Txn[]> {
    let q = supabase().from('transactions').select(TXN_COLS).order('occurred_at', { ascending: false, nullsFirst: false }).order('id', { ascending: false }).limit(PAGE);
    if (!f.includeDeleted) q = q.is('deleted_at', null);
    if (f.kind) q = q.eq('kind', f.kind);
    if (f.status === 'review') q = q.eq('status', 'needs_review');
    else if (f.status) q = q.eq('status', f.status);
    if (f.source) q = q.eq('source', f.source);
    if (f.category_id) q = q.eq('category_id', f.category_id);
    // Combine every OR-group into one nested logic tree (one `or` param).
    const groups: string[] = [];
    if (f.account_id) groups.push(`or(account_id.eq.${f.account_id},counterparty_account_id.eq.${f.account_id})`);
    if (f.from) q = q.gte('occurred_at', f.from);
    if (f.to) q = q.lt('occurred_at', f.to);
    if (f.q) {
      const safe = f.q.replace(/[%*,()."\\:]/g, ' ').trim();
      if (safe) {
        const parts = [`merchant_label.ilike.*${safe}*`, `notes.ilike.*${safe}*`];
        if (f.merchant_ids?.length) parts.push(`merchant_id.in.(${f.merchant_ids.join(',')})`);
        groups.push(`or(${parts.join(',')})`);
      }
    }
    if (cursor) {
      groups.push(`or(occurred_at.lt."${cursor.occurred_at}",and(occurred_at.eq."${cursor.occurred_at}",id.lt.${cursor.id}))`);
    }
    if (groups.length) q = q.or(`and(${groups.join(',')})`);
    return unwrap(await q) as unknown as Txn[];
  },
  async transaction(id: string): Promise<Txn> {
    return unwrap(await supabase().from('transactions').select(TXN_COLS).eq('id', id).single()) as unknown as Txn;
  },
  async refundsFor(id: string): Promise<Txn[]> {
    return unwrap(await supabase().from('transactions').select(TXN_COLS).eq('original_transaction_id', id).is('deleted_at', null)) as unknown as Txn[];
  },
  async sourcesFor(id: string): Promise<IngestionEvent[]> {
    const rows = unwrap(await supabase().from('transaction_sources').select('ingestion_events(*)').eq('transaction_id', id)) as any[];
    return rows.map((r) => r.ingestion_events).filter(Boolean);
  },
  async audit(id: string): Promise<AuditEntry[]> {
    return unwrap(await supabase().from('transaction_audit').select('id,actor_type,action,changed_fields,created_at').eq('transaction_id', id).order('created_at'));
  },
  async createManual(p: Record<string, unknown>): Promise<Txn> {
    return unwrap(await supabase().rpc('create_manual_transaction', { p }));
  },
  async update(id: string, revision: number, changes: Record<string, unknown>): Promise<Txn> {
    return unwrap(await supabase().rpc('update_transaction', { p_id: id, p_expected_revision: revision, p_changes: changes }));
  },
  async remove(id: string): Promise<Txn> { return unwrap(await supabase().rpc('delete_transaction', { p_id: id })); },
  async restore(id: string): Promise<Txn> { return unwrap(await supabase().rpc('restore_transaction', { p_id: id })); },
  async setExcluded(id: string, excluded: boolean): Promise<Txn> {
    return unwrap(await supabase().rpc('set_transaction_excluded', { p_id: id, p_excluded: excluded }));
  },
  async linkRefund(refundId: string, originalId: string | null): Promise<{ over_refunded: boolean; refunded_total?: string; original_amount?: string }> {
    return unwrap(await supabase().rpc('link_refund', { p_refund_id: refundId, p_original_id: originalId }));
  },
  async mergeDuplicate(dupId: string, canonicalId: string) {
    return unwrap(await supabase().rpc('merge_duplicate', { p_duplicate_id: dupId, p_canonical_id: canonicalId }));
  },
  async addMapping(descriptor: string, merchantId: string) {
    return unwrap(await supabase().rpc('add_merchant_mapping', { p_descriptor: descriptor, p_merchant_id: merchantId }));
  },

  async reviewItems(): Promise<ReviewItem[]> {
    const items = unwrap(await supabase().from('review_items').select('*, event:ingestion_events(*)').eq('state', 'open').order('created_at', { ascending: false }).limit(100)) as ReviewItem[];
    const ids = items.map((i) => i.transaction_id).filter(Boolean) as string[];
    if (ids.length) {
      const txns = unwrap(await supabase().from('transactions').select(TXN_COLS).in('id', ids)) as unknown as Txn[];
      for (const i of items) i.transaction = txns.find((t) => t.id === i.transaction_id) ?? null;
    }
    return items;
  },
  async reviewForTransaction(id: string): Promise<ReviewItem | null> {
    return unwrap(await supabase().from('review_items').select('*').eq('transaction_id', id).order('created_at', { ascending: false }).limit(1).maybeSingle());
  },
  async resolveReview(id: string, action: 'confirm' | 'mark_duplicate' | 'ignore', fields: Record<string, unknown> = {}) {
    return unwrap(await supabase().rpc('resolve_review_item', { p_id: id, p_action: action, p_fields: fields }));
  },
  async reprocess(eventId: string) {
    const r = await supabase().functions.invoke('reprocess-message', { body: { ingestion_event_id: eventId } });
    if (r.error) throw new ApiError(r.error.message);
    return r.data as { result: Record<string, any> };
  },

  async integrationStatus(): Promise<IntegrationStatus> { return unwrap(await supabase().rpc('integration_status')); },
  async createToken(label: string, deviceId: string, days: number): Promise<{ id: string; token: string; expires_at: string; device_id: string }> {
    return unwrap(await supabase().rpc('create_ingestion_token', { p_label: label, p_device_id: deviceId, p_expires_days: days }));
  },
  async revokeToken(id: string) { return unwrap(await supabase().rpc('revoke_ingestion_token', { p_id: id })); },
  async lastReceipt(): Promise<IngestionEvent | null> {
    return unwrap(await supabase().from('ingestion_events').select('*').order('received_at', { ascending: false }).limit(1).maybeSingle());
  },

  // ---- Friends, shared expenses, payments, groups ---------------------------------
  async friendBalances(): Promise<FriendBalances> { return unwrap(await supabase().rpc('friend_balances')); },
  async addFriend(email: string): Promise<{ user_id: string; name: string; email: string }> {
    return unwrap(await supabase().rpc('add_friend', { p_email: email }));
  },
  async removeFriend(userId: string) { return unwrap(await supabase().rpc('remove_friend', { p_user: userId })); },
  async friendActivity(friendId: string): Promise<ActivityItem[]> {
    return unwrap(await supabase().rpc('friend_activity', { p_friend_id: friendId }));
  },
  async sharedExpense(id: string): Promise<SharedExpense | null> { return unwrap(await supabase().rpc('shared_expense', { p_id: id })); },
  async expenseForTransaction(txnId: string): Promise<SharedExpense | null> {
    return unwrap(await supabase().rpc('expense_for_transaction', { p_txn: txnId }));
  },
  async saveSharedExpense(p: Record<string, unknown>): Promise<{ expense_id: string; transaction_id: string | null; revision: number }> {
    return unwrap(await supabase().rpc('save_shared_expense', { p }));
  },
  async deleteSharedExpense(id: string) { return unwrap(await supabase().rpc('delete_shared_expense', { p_id: id })); },
  async recordPayment(p: Record<string, unknown>): Promise<string> { return unwrap(await supabase().rpc('record_payment', { p })); },
  async deletePayment(id: string) { return unwrap(await supabase().rpc('delete_payment', { p_id: id })); },
  async linkPayment(paymentId: string, txnId: string | null) {
    return unwrap(await supabase().rpc('link_payment_transaction', { p_payment: paymentId, p_txn: txnId }));
  },
  async paymentForTransaction(txnId: string): Promise<PaymentInfo | null> {
    return unwrap(await supabase().rpc('payment_for_transaction', { p_txn: txnId }));
  },
  async groups(): Promise<GroupListItem[]> { return unwrap(await supabase().rpc('group_list')); },
  async groupSummary(id: string): Promise<GroupSummary | null> { return unwrap(await supabase().rpc('group_summary', { p_group_id: id })); },
  async groupActivity(id: string): Promise<GroupActivityItem[]> { return unwrap(await supabase().rpc('group_activity', { p_group_id: id })); },
  async saveGroup(p: Record<string, unknown>): Promise<string> { return unwrap(await supabase().rpc('save_group', { p })); },

  async exportData(): Promise<Record<string, any>> { return unwrap(await supabase().rpc('export_data')); },
  async importRows(batchId: string, rows: Record<string, unknown>[]) {
    return unwrap(await supabase().rpc('import_transactions', { p_batch_id: batchId, p_rows: rows })) as { inserted: number; skipped: number };
  },
};
