import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { addMonths, monthRange, monthStartDate, type MonthKey } from '@ft/domain';
import { api, PAGE, type TxnFilters } from './api';
import type { Txn } from './types';

/*
 * Cache policy (defaults live on the QueryClient in state.tsx):
 *  - Financial data: fresh for 5 min, kept 30 min, refreshed by mutations.
 *  - Reference data only this app can change (profile, categories) and the
 *    global merchant registry: never stale; mutations invalidate them.
 *    Accounts use the 5-min default because SMS ingestion can create them.
 *  - No polling anywhere.
 */
const FOREVER = Infinity;

export const useProfile = () => useQuery({ queryKey: ['profile'], queryFn: api.profile, staleTime: FOREVER });
export const useCategories = () => useQuery({ queryKey: ['categories'], queryFn: api.categories, staleTime: FOREVER });
export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: api.accounts });
export const useMerchants = () => useQuery({ queryKey: ['merchants'], queryFn: api.merchants, staleTime: FOREVER });

export function useTz() {
  const p = useProfile();
  return { tz: p.data?.reporting_timezone ?? 'Asia/Kolkata', currency: p.data?.default_currency ?? 'INR', ready: !!p.data };
}

export function useMonthSummary(month: MonthKey) {
  const { tz, ready } = useTz();
  return useQuery({
    queryKey: ['summary', month.year, month.month, tz],
    enabled: ready,
    queryFn: () => {
      const r = monthRange(month, tz);
      return api.monthSummary(r.start, r.end);
    },
  });
}

/** Last `n` months (ending at `month`) bucketed by month for the hero chart. */
export function useMonthSeries(month: MonthKey, n = 6) {
  const { tz, currency, ready } = useTz();
  return useQuery({
    queryKey: ['series', 'month', month.year, month.month, n, tz, currency],
    enabled: ready,
    queryFn: () => {
      const start = monthRange(addMonths(month, -(n - 1)), tz).start;
      const end = monthRange(month, tz).end;
      return api.series(start, end, 'month', tz, currency);
    },
  });
}

export function useBudgetStatus(month: MonthKey) {
  return useQuery({ queryKey: ['budgets', monthStartDate(month)], queryFn: () => api.budgetStatus(monthStartDate(month)) });
}

/**
 * Drop empty filter values so equivalent filter sets share one cache entry
 * (e.g. `{}` from Home and `{ kind: null, q: '' }` from the Transactions screen).
 */
export function normalizeFilters(f: TxnFilters): TxnFilters {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out as TxnFilters;
}

export function useTransactions(f: TxnFilters, opts: { enabled?: boolean } = {}) {
  const filters = normalizeFilters(f);
  return useInfiniteQuery({
    queryKey: ['txns', filters],
    enabled: opts.enabled ?? true,
    initialPageParam: null as { occurred_at: string; id: string } | null,
    queryFn: ({ pageParam }) => api.transactions(filters, pageParam),
    getNextPageParam: (last: Txn[]) => {
      const t = last[last.length - 1];
      return last.length === PAGE && t?.occurred_at ? { occurred_at: t.occurred_at, id: t.id } : undefined;
    },
  });
}

/** Home's recent list reuses the first page of the unfiltered transaction list (same cache entry). */
export function useRecent(limit = 6) {
  const q = useTransactions({});
  return { ...q, data: q.data ? q.data.pages[0]?.slice(0, limit) ?? [] : undefined };
}

/** Find a transaction already loaded by any list query, with that list's fetch time. */
function fromLists(qc: QueryClient, id: string): { txn: Txn; at: number } | undefined {
  for (const q of qc.getQueryCache().findAll({ queryKey: ['txns'] })) {
    const data = q.state.data as { pages?: Txn[][] } | undefined;
    const txn = data?.pages?.flat().find((t) => t.id === id);
    if (txn) return { txn, at: q.state.dataUpdatedAt };
  }
  return undefined;
}

/**
 * Detail view is seeded from the list cache, so opening a transaction from the
 * list costs no extra request while that list data is still fresh.
 */
export function useTransaction(id: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ['txn', id],
    queryFn: () => api.transaction(id),
    initialData: () => fromLists(qc, id)?.txn,
    initialDataUpdatedAt: () => fromLists(qc, id)?.at,
  });
}

export const useReviewItems = () => useQuery({ queryKey: ['review'], queryFn: api.reviewItems });
// Shared with other people, who can change it at any time: refetch when older than a minute.
const SHARED = 60_000;
export const useFriendBalances = () => useQuery({ queryKey: ['balances'], queryFn: api.friendBalances, staleTime: SHARED });
export const useFriendActivity = (id: string) => useQuery({ queryKey: ['activity', id], queryFn: () => api.friendActivity(id), staleTime: SHARED });
export const useExpenseForTxn = (txnId: string, enabled = true) =>
  useQuery({ queryKey: ['split', txnId], queryFn: () => api.expenseForTransaction(txnId), enabled, staleTime: SHARED });
export const useSharedExpense = (id: string | null) =>
  useQuery({ queryKey: ['split', 'id', id], queryFn: () => api.sharedExpense(id!), enabled: !!id, staleTime: SHARED });
export const usePaymentForTxn = (txnId: string, enabled = true) =>
  useQuery({ queryKey: ['settlement', txnId], queryFn: () => api.paymentForTransaction(txnId), enabled });
export const useGroups = () => useQuery({ queryKey: ['groups'], queryFn: api.groups, staleTime: SHARED });
export const useGroupSummary = (id: string, enabled = true) =>
  useQuery({ queryKey: ['group', id], queryFn: () => api.groupSummary(id), enabled, staleTime: SHARED });
export const useGroupActivity = (id: string) => useQuery({ queryKey: ['group-activity', id], queryFn: () => api.groupActivity(id), staleTime: SHARED });
export const useIntegration = () => useQuery({ queryKey: ['integration'], queryFn: api.integrationStatus });

/** Keys derived from transactions. Only on-screen queries refetch; others are marked stale. */
const FINANCIAL_KEYS = ['txns', 'txn', 'summary', 'series', 'budgets', 'review', 'audit', 'refunds', 'balances', 'activity', 'split', 'settlement', 'groups', 'group', 'group-activity'];

export function invalidateFinancial(qc: QueryClient, extra: string[] = []) {
  return Promise.all([...FINANCIAL_KEYS, ...extra].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

/** Invalidate everything derived from transactions after a mutation. */
export function useInvalidateFinancial() {
  const qc = useQueryClient();
  return (extra: string[] = []) => invalidateFinancial(qc, extra);
}

export function useFinancialMutation<V, R>(fn: (v: V) => Promise<R>) {
  const invalidate = useInvalidateFinancial();
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate() });
}
