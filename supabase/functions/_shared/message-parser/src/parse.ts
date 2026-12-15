/**
 * Deterministic financial-message parser (TRD §14). No AI, no network.
 * Pure TypeScript with Web Crypto only, so it runs identically in Vitest (Node),
 * the browser, and Supabase Edge Functions (Deno).
 *
 * Message text is untrusted input: it is only ever matched with regular
 * expressions, never executed or interpreted.
 */
import { isCredentialMessage, maskIdentifiers, sanitizeMessage, senderLabel } from './sanitize.ts';
import {
  extractAccounts,
  extractAmounts,
  extractDate,
  extractMerchantDescriptors,
  extractReference,
  type AccountCandidate,
} from './extract.ts';
import { sha256Hex } from './hash.ts';

export const PARSER_ID = 'in-sms-generic';
export const PARSER_VERSION = '1.1.0'; // 1.1: "Acc" label, 3-digit masks, merchant after the date
export const SUPPORTED_PARSER_VERSIONS = [PARSER_VERSION] as const;

export type EventKind = 'expense' | 'income' | 'refund' | 'transfer';
export type PaymentState = 'confirmed' | 'pending' | 'failed' | 'unknown';
export type Confidence = 'high' | 'medium' | 'low';
export type Disposition = 'confirmed' | 'review' | 'ignored' | 'rejected';
export type DatePrecision = 'exact' | 'date_only' | 'received_fallback' | 'unknown';
export type DateSource = 'message' | 'received_time';

export interface ParseInput {
  text: string;
  sender?: string | null;
  senderRuleLabel?: string | null;
  capturedAt: Date;
  messageTime?: Date | null;
  timeZone: string;
  defaultCurrency?: string;
}

export interface ParseResult {
  parser_id: string;
  parser_version: string;
  template_id: string | null;
  disposition: Disposition;
  event_kind: EventKind | null;
  payment_state: PaymentState;
  /** Decimal string of minor units, or null when absent/ambiguous. */
  amount_minor: string | null;
  currency: string | null;
  merchant_candidates: string[];
  account_candidates: AccountCandidate[];
  occurred_at: string | null;
  date_precision: DatePrecision;
  date_source: DateSource;
  reference_hash: string | null;
  confidence_level: Confidence;
  review_reasons: string[];
  ignored_reason: string | null;
  evidence_flags: string[];
  /** Safe-to-store text, null for rejected (credential) messages. */
  sanitized_text: string | null;
  /** Normalised-message fingerprint for duplicate *candidate* detection. */
  message_fingerprint: string;
  sender_label: string | null;
  /** Institution / rail context for strong dedupe identity. */
  institution: string | null;
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const CUR = String.raw`(?:Rs\.?|INR|₹)\s?[\d,]+(?:\.\d{1,2})?`;

const RE = {
  failed: /\b(failed|declined|unsuccessful|was not successful|could not be (?:processed|completed)|rejected|insufficient (?:funds|balance))\b/i,
  pending: /\b(initiated|pending|processing|is being processed|in progress|on hold|will be (?:debited|credited|processed))\b/i,
  informational:
    /\b(is due|due (?:on|by|date)|bill (?:is )?generated|statement (?:is )?(?:generated|ready)|minimum amount due|total amount due|reminder|e-?mandate .*registered|auto-?pay .*(?:set|scheduled))\b/i,
  promotional:
    /\b(offer|sale|discount|coupon|voucher|hurry|limited time|shop now|apply now|pre-?approved|click here|t&c apply|% off|win\b|reward points? (?:expire|worth))\b/i,
  delivery: /\b(out for delivery|has been delivered|delivered|shipped|dispatched|arriving|on the way|track your)\b/i,
  order: /\border\b[^.]{0,40}\b(placed|confirmed|received|successful)\b/i,
  refund: /\b(refund(?:ed)?|reversal|reversed|charge ?back)\b/i,
  cashback: /\bcash ?back\b/i,
  debit: /\b(debited|spent|paid|sent|withdrawn|purchase(?:d)?|charged|deducted|txn of|transaction of)\b/i,
  credit: /\b(credited|received|deposited|added to)\b/i,
  salary: /\b(salary|sal cr|payroll)\b/i,
  ccRepayment:
    /\b(payment|pymt)\b[^.]{0,40}\b(received|credited|successful|processed)\b[^.]{0,60}\bcredit\s*card\b|\bcredit\s*card\b[^.]{0,60}\b(payment|pymt)\b[^.]{0,30}\b(received|successful|credited)\b|\b(credit\s*card\s+bill|card\s+bill)\s+(?:payment|paid)\b/i,
  credWord: /\bCRED\b/,
  billPurpose: /\b(credit\s*card\s+bill|card\s+bill|bill\s+payment)\b/i,
};

interface Template {
  id: string;
  kind: EventKind;
  re: RegExp;
}

/**
 * Tested templates. Each template must be backed by synthetic fixtures in
 * fixtures/synthetic-messages. Add new templates only from real, sanitized examples.
 */
const TEMPLATES: Template[] = [
  {
    id: 'cc_payment_received_v1',
    kind: 'transfer',
    re: new RegExp(String.raw`\bpayment\s+of\s+${CUR}\s+(?:has\s+been\s+|was\s+)?(?:received|credited)\s+(?:on|towards|to|for|against)\s+(?:your\s+)?[^.]{0,30}credit\s*card`, 'i'),
  },
  {
    id: 'refund_credited_v1',
    kind: 'refund',
    re: new RegExp(String.raw`\brefund\s+of\s+${CUR}[^.]{0,80}\b(?:has\s+been\s+|is\s+)?(?:credited|processed|issued)`, 'i'),
  },
  {
    id: 'bank_debit_v1',
    kind: 'expense',
    re: new RegExp(
      String.raw`${CUR}\s+(?:has\s+been\s+|is\s+|was\s+)?debited\s+(?:from|to)\s+(?:your\s+)?(?:[A-Za-z]+\s+bank\s+)?(?:a\/c|acct|acc|account|ac)\b|\b(?:a\/c|acct|acc|account|ac)\s+(?:no\.?\s*)?[Xx*]*\d{3,4}\s+(?:is\s+|has\s+been\s+)?debited\s+(?:for|by|with)\s+${CUR}`,
      'i',
    ),
  },
  {
    id: 'card_spend_v1',
    kind: 'expense',
    re: new RegExp(
      String.raw`${CUR}\s+(?:spent|used|charged)\s+(?:on|using|via)\s+(?:your\s+)?[^.]{0,30}\bcard\b[^.]{0,30}\bat\b|\b(?:txn|transaction|purchase)\s+of\s+${CUR}\s+(?:on|using|via|done\s+on)\s+(?:your\s+)?[^.]{0,30}\bcard\b[^.]{0,40}\bat\b`,
      'i',
    ),
  },
  {
    id: 'upi_sent_v1',
    kind: 'expense',
    re: new RegExp(String.raw`\b(?:sent|paid)\s+${CUR}\s+(?:from\s+[^.]{0,40}\s+)?to\s+`, 'i'),
  },
  {
    id: 'bank_credit_v1',
    kind: 'income',
    re: new RegExp(
      String.raw`${CUR}\s+(?:has\s+been\s+|is\s+)?credited\s+to\s+(?:your\s+)?(?:[A-Za-z]+\s+bank\s+)?(?:a\/c|acct|acc|account|ac)\b|\b(?:a\/c|acct|acc|account|ac)\s+(?:no\.?\s*)?[Xx*]*\d{3,4}\s+(?:is\s+|has\s+been\s+)?credited\s+(?:with|by|for)\s+${CUR}`,
      'i',
    ),
  },
];

const PAYMENT_GATEWAYS = /^(razorpay|payu|billdesk|ccavenue|cashfree|paytm|phonepe|juspay|pinelabs|instamojo|easebuzz)/i;

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function parseMessage(input: ParseInput): Promise<ParseResult> {
  const defaultCurrency = input.defaultCurrency ?? 'INR';
  const sLabel = senderLabel(input.sender) ?? null;
  const institution = sLabel ?? (input.senderRuleLabel ? input.senderRuleLabel.slice(0, 40) : null);
  const { normalized, sanitized } = sanitizeMessage(input.text);
  const message_fingerprint = await sha256Hex(`${sLabel ?? ''}|${sanitized.toLowerCase()}`);

  const base: ParseResult = {
    parser_id: PARSER_ID,
    parser_version: PARSER_VERSION,
    template_id: null,
    disposition: 'review',
    event_kind: null,
    payment_state: 'unknown',
    amount_minor: null,
    currency: null,
    merchant_candidates: [],
    account_candidates: [],
    occurred_at: null,
    date_precision: 'unknown',
    date_source: 'received_time',
    reference_hash: null,
    confidence_level: 'low',
    review_reasons: [],
    ignored_reason: null,
    evidence_flags: [],
    sanitized_text: sanitized,
    message_fingerprint,
    sender_label: sLabel,
    institution,
  };

  if (!normalized) return { ...base, disposition: 'ignored', ignored_reason: 'empty_message', sanitized_text: null };

  // Stage 7: reject credentials before anything else is derived or stored.
  if (isCredentialMessage(normalized)) {
    return {
      ...base,
      disposition: 'rejected',
      ignored_reason: 'credential_message',
      sanitized_text: null,
      message_fingerprint: await sha256Hex(`otp|${sLabel ?? ''}|${input.capturedAt.toISOString()}`),
    };
  }

  const flags: string[] = [];
  const reasons: string[] = [];

  // Amounts ---------------------------------------------------------------
  const amounts = extractAmounts(normalized);
  const txnAmounts = amounts.filter((a) => a.role === 'transaction');
  if (amounts.some((a) => a.role === 'balance' || a.role === 'limit')) flags.push('balance_or_limit_ignored');
  const distinct = [...new Map(txnAmounts.map((a) => [`${a.currency}:${a.minor}`, a])).values()];
  const currencies = new Set(txnAmounts.map((a) => a.currency));

  // Signals ----------------------------------------------------------------
  const has = (k: keyof typeof RE) => RE[k].test(normalized);
  const sig = {
    failed: has('failed'),
    pending: has('pending'),
    informational: has('informational'),
    promotional: has('promotional'),
    delivery: has('delivery'),
    order: has('order'),
    refund: has('refund'),
    cashback: has('cashback'),
    debit: has('debit'),
    credit: has('credit'),
    salary: has('salary'),
    ccRepayment: has('ccRepayment'),
    cred: has('credWord'),
  };
  for (const [k, v] of Object.entries(sig)) if (v) flags.push(`signal:${k}`);
  const moneyVerb = sig.debit || sig.credit || sig.refund;

  // Irrelevant messages ----------------------------------------------------
  if (txnAmounts.length === 0 && !moneyVerb) {
    const reason = sig.informational
      ? 'informational'
      : sig.delivery
        ? 'delivery_update'
        : sig.promotional
          ? 'promotional'
          : 'not_financial';
    return { ...base, disposition: 'ignored', ignored_reason: reason, evidence_flags: flags };
  }
  if (sig.promotional && !sig.debit && !sig.credit && !sig.refund) {
    return { ...base, disposition: 'ignored', ignored_reason: 'promotional', evidence_flags: flags };
  }
  if (sig.informational && !sig.debit && !(sig.credit && !sig.ccRepayment) && !sig.refund) {
    return { ...base, disposition: 'ignored', ignored_reason: 'informational', evidence_flags: flags };
  }
  if (sig.delivery && !moneyVerb) {
    return { ...base, disposition: 'ignored', ignored_reason: 'delivery_update', evidence_flags: flags };
  }

  // Payment state ----------------------------------------------------------
  let payment_state: PaymentState = 'unknown';
  if (sig.failed) payment_state = 'failed';
  else if (sig.pending) payment_state = 'pending';
  else if (moneyVerb) payment_state = 'confirmed';

  if (payment_state === 'failed') {
    return { ...base, disposition: 'ignored', ignored_reason: 'payment_failed', payment_state, evidence_flags: flags };
  }

  // Template & kind --------------------------------------------------------
  const template = TEMPLATES.find((t) => t.re.test(normalized)) ?? null;
  if (template) flags.push(`template:${template.id}`);

  let kind: EventKind | null = template?.kind ?? null;
  if (!kind) {
    if (sig.ccRepayment) kind = 'transfer';
    else if (sig.refund && (sig.credit || /\bprocessed|issued\b/i.test(normalized))) kind = 'refund';
    else if (sig.debit && !sig.credit) kind = 'expense';
    else if (sig.credit && !sig.debit) kind = sig.salary ? 'income' : null;
    else if (sig.debit && sig.credit) {
      // "debited from your a/c ... credited to <payee>" — our side is the debit.
      kind = /\bdebited\s+from\s+(?:your\s+)?(?:a\/c|acct|acc|account|ac)\b/i.test(normalized) ? 'expense' : null;
      if (!kind) reasons.push('contradictory_direction');
    }
  }
  if (kind === 'income' && !sig.salary) {
    // A generic credit is not evidence of income or refund (TRD §7.4, §14.4 low).
    kind = sig.refund ? 'refund' : null;
  }
  if (sig.cashback && (kind === 'income' || kind === 'refund' || (sig.credit && !sig.debit))) {
    kind = 'refund';
    reasons.push('cashback_needs_review');
  }

  // CRED: a platform, not a category. Debit "to CRED" without a tested purpose → review.
  if (sig.cred && kind === 'expense') {
    if (RE.billPurpose.test(normalized)) {
      kind = 'transfer';
      flags.push('cred_bill_payment');
    } else reasons.push('cred_purpose_unknown');
  }

  if (sig.order && !sig.debit && !sig.credit) {
    reasons.push('order_without_payment_confirmation');
    kind = kind ?? 'expense';
  }

  // Amount -------------------------------------------------------------------
  let amount: bigint | null = null;
  let currency: string | null = null;
  if (currencies.size > 1) {
    reasons.push('currency_ambiguous');
  } else if (distinct.length === 1) {
    amount = distinct[0]!.minor;
    currency = distinct[0]!.currency;
  } else if (distinct.length > 1) {
    // Several plausible amounts: never guess silently. If a tested template
    // anchors one, offer it as a *suggestion* but still route to review.
    reasons.push('multiple_amounts');
    const m = template?.re.exec(normalized);
    const anchored = m ? txnAmounts.find((a) => a.index >= m.index && a.index < m.index + m[0].length) : undefined;
    if (anchored) {
      amount = anchored.minor;
      currency = anchored.currency;
      flags.push('amount_suggested_from_template');
    }
  } else {
    reasons.push('no_amount');
  }
  if (currency === null && amount === null && txnAmounts.length === 0) currency = defaultCurrency;
  if (amount !== null && amount === 0n) reasons.push('zero_amount');

  if (kind === null && !reasons.includes('contradictory_direction')) reasons.push('event_kind_unclear');
  if (payment_state === 'pending') reasons.push('payment_pending');
  if (payment_state === 'unknown') reasons.push('payment_state_unknown');

  // Date ---------------------------------------------------------------------
  let occurred_at: string | null;
  let date_precision: DatePrecision;
  let date_source: DateSource;
  const extracted = extractDate(normalized, input.timeZone);
  if (extracted) {
    occurred_at = extracted.occurredAt.toISOString();
    date_precision = extracted.precision;
    date_source = 'message';
    // Combine a date-only message with an actual message time on the same local day.
    if (extracted.precision === 'date_only' && input.messageTime) {
      const diff = input.messageTime.getTime() - extracted.occurredAt.getTime();
      if (diff >= 0 && diff < 86_400_000) {
        occurred_at = input.messageTime.toISOString();
        date_precision = 'exact';
      }
    }
  } else if (input.messageTime) {
    occurred_at = input.messageTime.toISOString();
    date_precision = 'exact';
    date_source = 'message';
    flags.push('date_from_message_time');
  } else {
    occurred_at = input.capturedAt.toISOString();
    date_precision = 'received_fallback';
    date_source = 'received_time';
    flags.push('date_from_capture_time');
  }
  const ref = input.messageTime ?? input.capturedAt;
  if (occurred_at && new Date(occurred_at).getTime() - ref.getTime() > 36 * 3_600_000) reasons.push('future_date');

  // Merchant / account / reference ------------------------------------------
  const merchant_candidates = extractMerchantDescriptors(normalized)
    .map((d) => maskIdentifiers(d))
    .filter((d) => !/^XX\d{4}$/.test(d));
  if (merchant_candidates.some((d) => PAYMENT_GATEWAYS.test(d.replace(/[^a-z]/gi, '')))) flags.push('gateway_descriptor');
  const account_candidates = extractAccounts(normalized);
  if (account_candidates.length === 0) flags.push('account_unknown');
  if (merchant_candidates.length === 0 && kind === 'expense') flags.push('merchant_unknown');
  const reference = extractReference(normalized);
  const reference_hash = reference ? await sha256Hex(`ref|${institution ?? ''}|${reference}`) : null;

  // Confidence ---------------------------------------------------------------
  let confidence: Confidence;
  if (
    template &&
    payment_state === 'confirmed' &&
    amount !== null &&
    amount > 0n &&
    currency &&
    kind !== null &&
    reasons.length === 0
  ) {
    confidence = 'high';
  } else if (
    (sig.debit || template) &&
    payment_state !== 'unknown' &&
    !reasons.includes('order_without_payment_confirmation') &&
    !reasons.includes('event_kind_unclear') &&
    !reasons.includes('contradictory_direction')
  ) {
    confidence = 'medium';
  } else confidence = 'low';

  return {
    ...base,
    template_id: template?.id ?? null,
    disposition: confidence === 'high' ? 'confirmed' : 'review',
    event_kind: kind,
    payment_state,
    amount_minor: amount === null ? null : amount.toString(),
    currency: currency ?? defaultCurrency,
    merchant_candidates,
    account_candidates,
    occurred_at,
    date_precision,
    date_source,
    reference_hash,
    confidence_level: confidence,
    review_reasons: [...new Set(reasons)],
    evidence_flags: flags,
  };
}
