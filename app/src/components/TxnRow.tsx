import { Icon, categoryIcon } from './Icon';
import { Money } from './Money';
import { fmtDate, KIND_LABEL } from './format';
import type { Category, Merchant, Txn } from '../services/types';

export function merchantName(t: Txn, merchants?: Merchant[]): string {
  const m = t.merchant_id ? merchants?.find((x) => x.id === t.merchant_id) : undefined;
  return m?.canonical_name ?? t.merchant_label ?? (t.kind === 'transfer' ? 'Transfer' : t.kind === 'income' ? 'Income' : 'Unknown merchant');
}

/** You paid this with your own transaction and split it with others. */
export const isSplitPayer = (t: Txn) => !!t.payer_of?.some((e) => !e.deleted_at);

export function TxnRow({ t, tz, categories, merchants, onClick }: {
  t: Txn; tz: string; categories?: Category[]; merchants?: Merchant[]; onClick?(): void;
}) {
  const cat = categories?.find((c) => c.id === t.category_id);
  const icon = t.kind === 'transfer' ? 'swap' : t.kind === 'income' ? 'down' : t.kind === 'refund' ? 'undo' : categoryIcon(cat?.icon);
  const sign = t.kind === 'expense' ? '-' : t.kind === 'transfer' ? null : '+';
  const name = merchantName(t, merchants);
  const unknown = !t.merchant_id && !t.merchant_label && t.kind === 'expense';
  return (
    <button className="row" onClick={onClick} disabled={!onClick || t.pending} aria-label={`${name}, ${KIND_LABEL[t.kind]}${t.status === 'needs_review' ? ', needs review' : ''}${t.pending ? ', pending sync' : ''}`}>
      <span className="row__icon" aria-hidden="true"><Icon name={icon} /></span>
      <span style={{ minWidth: 0 }}>
        <span className="row__title" style={{ display: 'block', fontStyle: unknown ? 'italic' : undefined }}>{name}</span>
        <span className="row__sub">
          <span>{fmtDate(t.occurred_at, tz, t.date_precision)}</span>
          {t.kind !== 'expense' && <span className={`badge badge--${t.kind}`}>{KIND_LABEL[t.kind]}</span>}
          {t.status === 'needs_review' && <span className="badge badge--review">Review</span>}
          {t.status === 'excluded' && <span className="badge badge--excluded">Excluded</span>}
          {t.pending && <span className="badge badge--pending">Pending sync</span>}
          {t.shared_expense_id ? <span className="badge badge--transfer">Your share</span>
            : isSplitPayer(t) && <span className="badge badge--transfer">Split</span>}
          {t.source === 'sms' && <span className="faint" aria-label="captured from SMS"><Icon name="sms" size={14} /></span>}
        </span>
      </span>
      <span className="row__amount">
        <Money minor={t.amount_minor} currency={t.currency} size="s" sign={sign} />
        {cat && t.kind === 'expense' && <span className="meta">{cat.name}</span>}
      </span>
    </button>
  );
}
