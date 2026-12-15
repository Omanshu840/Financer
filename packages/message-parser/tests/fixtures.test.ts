import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computeDedupeKey, matchMerchant, parseMessage, type MerchantAlias } from '../src/index.ts';

interface Expect {
  disposition?: string;
  kind?: string;
  amount?: string;
  currency?: string;
  precision?: string;
  confidence?: string;
  account?: string;
  merchantIncludes?: string;
  merchantFirst?: string;
  merchantExcludes?: string[];
  hasReference?: boolean;
  occurredAt?: string;
  reasons?: string[];
  flags?: string[];
  ignoredReason?: string;
  sanitizedNull?: boolean;
  sanitizedExcludes?: string;
  sanitizedIncludes?: string;
  institution?: string;
}

const file = fileURLToPath(new URL('../../../fixtures/synthetic-messages/messages.json', import.meta.url));
const data = JSON.parse(readFileSync(file, 'utf8')) as {
  timeZone: string;
  capturedAt: string;
  cases: Array<{ name: string; sender: string | null; senderRuleLabel?: string; messageTime?: string; message: string; expect: Expect }>;
};

describe('synthetic message fixtures', () => {
  for (const c of data.cases) {
    it(c.name, async () => {
      const r = await parseMessage({
        text: c.message,
        sender: c.sender,
        senderRuleLabel: c.senderRuleLabel ?? null,
        capturedAt: new Date(data.capturedAt),
        messageTime: c.messageTime ? new Date(c.messageTime) : null,
        timeZone: data.timeZone,
      });
      const e = c.expect;
      if (e.disposition) expect(r.disposition, JSON.stringify(r, null, 1)).toBe(e.disposition);
      if (e.kind) expect(r.event_kind).toBe(e.kind);
      if (e.amount) expect(r.amount_minor).toBe(e.amount);
      if (e.currency) expect(r.currency).toBe(e.currency);
      if (e.precision) expect(r.date_precision).toBe(e.precision);
      if (e.confidence) expect(r.confidence_level).toBe(e.confidence);
      if (e.account) expect(r.account_candidates.map((a) => a.last4)).toContain(e.account);
      if (e.merchantIncludes) expect(r.merchant_candidates).toContain(e.merchantIncludes);
      if (e.merchantFirst) expect(r.merchant_candidates[0]).toBe(e.merchantFirst);
      for (const x of e.merchantExcludes ?? []) expect(r.merchant_candidates).not.toContain(x);
      if (e.hasReference) expect(r.reference_hash).toMatch(/^[0-9a-f]{64}$/);
      if (e.occurredAt) expect(r.occurred_at).toBe(e.occurredAt);
      for (const reason of e.reasons ?? []) expect(r.review_reasons).toContain(reason);
      for (const flag of e.flags ?? []) expect(r.evidence_flags).toContain(flag);
      if (e.ignoredReason) expect(r.ignored_reason).toBe(e.ignoredReason);
      if (e.sanitizedNull) expect(r.sanitized_text).toBeNull();
      if (e.sanitizedExcludes) expect(r.sanitized_text).not.toContain(e.sanitizedExcludes);
      if (e.sanitizedIncludes) expect(r.sanitized_text).toContain(e.sanitizedIncludes);
      if (e.institution) expect(r.institution).toBe(e.institution);
      // Universal invariants
      if (r.disposition === 'confirmed') {
        expect(r.confidence_level).toBe('high');
        expect(BigInt(r.amount_minor!)).toBeGreaterThan(0n);
      }
      if (r.sanitized_text) {
        expect(r.sanitized_text).not.toMatch(/\d{9,}/); // no long identifiers stored
      }
    });
  }
});

describe('idempotency and duplicates', () => {
  const opts = { sender: 'AX-DEMOBK', capturedAt: new Date('2026-03-10T09:00:00+05:30'), timeZone: 'Asia/Kolkata' };

  it('repeated delivery of the same message yields the same dedupe key and fingerprint', async () => {
    const text = 'Rs.450.00 debited from A/c XX1234 on 09-03-26 to VPA swiggy@demobank. UPI Ref No 600012345678.';
    const a = await parseMessage({ ...opts, text });
    const b = await parseMessage({ ...opts, text, capturedAt: new Date('2026-03-10T09:05:00+05:30') });
    expect(a.message_fingerprint).toBe(b.message_fingerprint);
    expect(await computeDedupeKey('u1', a, opts.timeZone)).toBe(await computeDedupeKey('u1', b, opts.timeZone));
  });

  it('two legitimate same-value purchases stay distinct', async () => {
    const a = await parseMessage({ ...opts, text: 'Rs.99.00 debited from A/c XX1234 on 09-03-26 to VPA zepto@demobank. UPI Ref 600000000001' });
    const b = await parseMessage({ ...opts, text: 'Rs.99.00 debited from A/c XX1234 on 09-03-26 to VPA zepto@demobank. UPI Ref 600000000002' });
    expect(await computeDedupeKey('u1', a, opts.timeZone)).not.toBe(await computeDedupeKey('u1', b, opts.timeZone));
  });

  it('dedupe key is scoped per user', async () => {
    const r = await parseMessage({ ...opts, text: 'Rs.99.00 debited from A/c XX1234 on 09-03-26 to VPA zepto@demobank. UPI Ref 600000000001' });
    expect(await computeDedupeKey('u1', r, opts.timeZone)).not.toBe(await computeDedupeKey('u2', r, opts.timeZone));
  });

  it('no reference → no strong identity', async () => {
    const r = await parseMessage({ ...opts, text: 'Rs 80.00 debited from A/c XX1234 on 09-03-26.' });
    expect(await computeDedupeKey('u1', r, opts.timeZone)).toBeNull();
  });
});

describe('merchant matching', () => {
  const aliases: MerchantAlias[] = [
    { id: 'g1', merchant_id: 'swiggy', user_id: null, match_type: 'normalized_exact', pattern: 'Swiggy', priority: 0 },
    { id: 'g2', merchant_id: 'amazon', user_id: null, match_type: 'regex', pattern: '^amazon', priority: 0 },
    { id: 'u1', merchant_id: 'zepto', user_id: 'user', match_type: 'normalized_exact', pattern: 'zepto@demobank', priority: 0 },
  ];
  it('matches normalized exact aliases', () => {
    expect(matchMerchant(['SWIGGY LIMITED'], aliases)?.merchant_id).toBe('swiggy');
    expect(matchMerchant(['swiggy@demobank'], aliases)?.merchant_id).toBe('swiggy');
  });
  it('prefers user aliases', () => {
    expect(matchMerchant(['zepto@demobank'], aliases)?.alias_id).toBe('u1');
  });
  it('applies regex only for global aliases', () => {
    expect(matchMerchant(['AMAZON PAY'], aliases)?.merchant_id).toBe('amazon');
    expect(matchMerchant(['Demo Cafe'], aliases)).toBeNull();
  });
});
