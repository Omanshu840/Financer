/**
 * Reporting rules (TRD §19). Shared by the client (offline/cached summaries,
 * tests) and mirrored by the SQL aggregation RPC `report_month_summary`.
 *
 *   Net spending = confirmed expenses - confirmed refunds
 *   Transfers are excluded. Only confirmed, non-deleted rows count.
 *   Linked refunds reduce the original expense's category; unlinked refunds
 *   stay unallocated. Currencies are never summed together.
 */

export type TransactionKind = 'expense' | 'income' | 'refund' | 'transfer';
export type TransactionStatus = 'confirmed' | 'needs_review' | 'excluded';

export interface ReportableTransaction {
  id: string;
  kind: TransactionKind;
  status: TransactionStatus;
  amount_minor: bigint;
  currency: string;
  category_id: string | null;
  merchant_id: string | null;
  merchant_label: string | null;
  original_transaction_id: string | null;
  deleted_at: string | null;
}

export interface CurrencyTotals {
  currency: string;
  gross_expense: bigint;
  refunds: bigint;
  net_spending: bigint;
  income: bigint;
  unallocated_refunds: bigint;
  by_category: Map<string | null, bigint>;
  by_merchant: Map<string, bigint>;
}

export function isReportable(t: Pick<ReportableTransaction, 'status' | 'deleted_at'>): boolean {
  return t.status === 'confirmed' && t.deleted_at === null;
}

/**
 * @param txns transactions occurring in the reporting period
 * @param originals lookup of original expenses (any period) for linked refunds
 */
export function summarize(
  txns: ReportableTransaction[],
  originals: Map<string, Pick<ReportableTransaction, 'category_id' | 'merchant_id' | 'merchant_label'>> = new Map(),
): Map<string, CurrencyTotals> {
  const out = new Map<string, CurrencyTotals>();
  const get = (c: string): CurrencyTotals => {
    let t = out.get(c);
    if (!t) {
      t = {
        currency: c,
        gross_expense: 0n,
        refunds: 0n,
        net_spending: 0n,
        income: 0n,
        unallocated_refunds: 0n,
        by_category: new Map(),
        by_merchant: new Map(),
      };
      out.set(c, t);
    }
    return t;
  };
  const add = <K>(m: Map<K, bigint>, k: K, v: bigint) => m.set(k, (m.get(k) ?? 0n) + v);

  for (const t of txns) {
    if (!isReportable(t)) continue;
    const tot = get(t.currency);
    switch (t.kind) {
      case 'expense': {
        tot.gross_expense += t.amount_minor;
        add(tot.by_category, t.category_id, t.amount_minor);
        add(tot.by_merchant, merchantKey(t), t.amount_minor);
        break;
      }
      case 'refund': {
        tot.refunds += t.amount_minor;
        const orig = t.original_transaction_id ? originals.get(t.original_transaction_id) : undefined;
        if (orig) {
          add(tot.by_category, orig.category_id, -t.amount_minor);
          add(tot.by_merchant, merchantKey(orig), -t.amount_minor);
        } else {
          tot.unallocated_refunds += t.amount_minor;
        }
        break;
      }
      case 'income':
        tot.income += t.amount_minor;
        break;
      case 'transfer':
        break;
    }
  }
  for (const tot of out.values()) tot.net_spending = tot.gross_expense - tot.refunds;
  return out;
}

function merchantKey(t: Pick<ReportableTransaction, 'merchant_id' | 'merchant_label'>): string {
  return t.merchant_id ?? `label:${t.merchant_label ?? 'Unknown'}`;
}

/** Budget progress (TRD §6.5). Uses the same net-spending figure as reports. */
export function budgetProgress(budgetMinor: bigint, spentMinor: bigint) {
  const remaining = budgetMinor - spentMinor;
  const pct = budgetMinor > 0n ? Number((spentMinor * 1000n) / budgetMinor) / 10 : 0;
  return { spent: spentMinor, remaining, percentUsed: pct, over: remaining < 0n };
}
