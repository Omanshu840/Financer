export type Kind = 'expense' | 'income' | 'refund' | 'transfer';
export type Status = 'confirmed' | 'needs_review' | 'excluded';
export type Source = 'sms' | 'manual' | 'csv' | 'shared';

export interface Txn {
  id: string;
  kind: Kind;
  amount_minor: string;
  currency: string;
  occurred_at: string | null;
  date_precision: 'exact' | 'date_only' | 'received_fallback' | 'unknown';
  date_source: 'message' | 'user' | 'received_time';
  account_id: string | null;
  counterparty_account_id: string | null;
  merchant_id: string | null;
  merchant_label: string | null;
  category_id: string | null;
  status: Status;
  source: Source;
  original_transaction_id: string | null;
  notes: string | null;
  revision: number;
  deleted_at: string | null;
  created_at: string;
  /** Client-only: offline draft not yet confirmed by the server. */
  pending?: boolean;
  /** Set when this is YOUR share of a shared expense (amount/date follow the expense). */
  shared_expense_id?: string | null;
  /** Embedded: shared expenses you paid with this transaction (active ones have deleted_at null). */
  payer_of?: Array<{ id: string; deleted_at: string | null }>;
}

export interface Category { id: string; name: string; color: string | null; icon: string | null; parent_id: string | null; archived_at: string | null }
export interface Account { id: string; name: string; account_type: 'bank' | 'credit_card' | 'wallet' | 'cash' | 'unknown'; institution: string | null; masked_identifier: string | null; currency: string; archived_at: string | null }
export interface Merchant { id: string; canonical_name: string; platform_type: string; category_hint: string | null }
export interface Profile { user_id: string; display_name: string | null; default_currency: string; reporting_timezone: string; persistent_cache_enabled: boolean; retain_message_text: boolean; message_retention_days: number }

export interface CurrencyTotals { currency: string; gross_expense: string; paid_for_friends?: string; refunds: string; net_spending: string; unallocated_refunds: string; income: string; transfers: string; count: number }
export interface MonthSummary {
  currencies: CurrencyTotals[];
  categories: Array<{ currency: string; category_id: string | null; name: string; color: string | null; icon: string | null; amount: string; count: number }>;
  merchants: Array<{ currency: string; merchant_id: string | null; name: string; resolved: boolean; amount: string; count: number }>;
  open_reviews: number;
}
export interface SeriesPoint { bucket: string; expense: string; refunds: string; net_spending: string; income: string }
export interface BudgetRow { budget_id: string; category_id: string; name: string; color: string | null; icon: string | null; currency: string; budget: string; spent: string; remaining: string }

export interface IngestionEvent {
  id: string; device_id: string; sender_label: string | null; captured_at: string; received_at: string; message_time: string | null;
  sanitized_body: string | null; parser_id: string | null; parser_version: string | null; processing_status: string;
  reason_code: string | null; confidence_level: string | null; parse_snapshot: Record<string, any>;
}
export interface ReviewItem {
  id: string; ingestion_event_id: string | null; transaction_id: string | null; reason_code: string;
  candidate_transaction_ids: string[]; state: 'open' | 'resolved' | 'dismissed'; created_at: string;
  event?: IngestionEvent | null; transaction?: Txn | null;
}
export interface TokenMeta { id: string; device_id: string; label: string; token_prefix: string; created_at: string; expires_at: string; revoked_at: string | null; last_used_at: string | null }
export interface IntegrationStatus {
  tokens: TokenMeta[];
  devices: Array<{ device_id: string; last_received_at: string; last_status: string; last_reason: string | null; total: number }>;
  open_reviews: number;
}
export interface AuditEntry { id: string; actor_type: string; action: string; changed_fields: Record<string, any>; created_at: string }

// ---- Friends, shared expenses, groups ------------------------------------------
// People are registered accounts, identified by user id. "You" is your own user id.
export type SplitMethod = 'equal' | 'exact' | 'percent' | 'shares';
export interface Person { user_id: string | null; name: string | null }
export interface FriendBalanceRow {
  friend_id: string; name: string; email: string | null;
  /** false: no longer a friend, but you still have a balance or history */
  is_friend: boolean;
  /** net > 0: they owe you */
  balances: Array<{ currency: string; net: string }>;
}
export interface FriendBalances {
  me: string;
  friends: FriendBalanceRow[];
  totals: Array<{ currency: string; owed_to_you: string; you_owe: string; net: string }>;
}
export interface SharedExpense {
  id: string; revision: number; deleted: boolean;
  group: { id: string; name: string } | null;
  description: string; total_minor: string; currency: string; method: SplitMethod; occurred_at: string;
  payer: Person;
  shares: Array<{ user_id: string; name: string; share_minor: string; input: string | null }>;
  created_by: Person; updated_by: Person; created_at: string; updated_at: string;
  /** The payer linked their own bank/SMS transaction (only the payer sees which). */
  payer_linked: boolean;
  /** Your own transaction for this expense (your share, or the one you paid with). */
  my_transaction_id: string | null;
}
export interface PaymentInfo {
  id: string; from: Person; to: Person; amount_minor: string; currency: string; occurred_at: string; notes: string | null;
  group: { id: string; name: string } | null;
}
export interface ActivityItem {
  type: 'expense' | 'payment'; occurred_at: string; expense_id: string | null; payment_id: string | null;
  title: string; total: string; currency: string; paid_by: 'you' | 'friend';
  /** + they owe you more, − you owe more */
  effect: string; notes: string | null; group_name: string | null;
  /** payments: your linked bank transaction, if any */
  my_link: string | null;
}

export type GroupKind = 'trip' | 'home' | 'couple' | 'other';
export interface GroupListItem {
  id: string; name: string; kind: GroupKind; archived: boolean; member_count: number;
  /** everyone except you */
  member_names: string[];
  /** your net in this group; > 0 you get money back */
  my_balances: Array<{ currency: string; net: string }>;
}
export interface GroupSummary {
  me: string;
  group: { id: string; name: string; kind: GroupKind; simplify_debts: boolean; archived: boolean; created_by: Person };
  /** includes you (first) */
  members: Array<{ user_id: string; name: string; is_friend: boolean }>;
  /** net > 0: that member gets money back */
  nets: Array<{ member: string; currency: string; net: string }>;
  pairwise: Array<{ from: string; to: string; currency: string; amount: string }>;
  spend: Array<{ currency: string; total: string; count: number }>;
}
export interface GroupActivityItem {
  type: 'expense' | 'payment'; occurred_at: string; expense_id: string | null; payment_id: string | null;
  title: string; total: string; currency: string;
  /** expense: payer; payment: who paid */
  from_id: string; to_id: string | null;
  /** your effect: + others owe you more, − you owe more */
  effect: string; involves_you: boolean;
}
