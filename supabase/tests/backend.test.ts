/**
 * Integration tests against the LOCAL Supabase stack only (TRD §21.2, §21.3).
 * Requires `supabase start`. Reads local keys from `supabase status`.
 */
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const status = JSON.parse(execSync('npx supabase status -o json', { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
const API: string = status.API_URL;
const ANON: string = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(API)) throw new Error('Refusing to run integration tests against a non-local backend');

const INGEST = `${API}/functions/v1/ingest-message`;
const PASSWORD = 'local-dev-password';

async function signIn(email: string): Promise<SupabaseClient> {
  const c = createClient(API, ANON, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw error;
  return c;
}

function envelope(message: string, device_id: string, over: Record<string, unknown> = {}) {
  return {
    schema_version: 1,
    client_event_id: randomUUID(),
    device_id,
    source: 'apple_shortcuts_message',
    sender: 'AX-DEMOBK-S',
    message,
    captured_at: new Date().toISOString(),
    shortcut_version: '1.0',
    ...over,
  };
}

async function ingest(token: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = await fetch(INGEST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ingest-Token': token, 'Idempotency-Key': String(body.client_event_id), ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const today = () => {
  const d = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: '2-digit' }).format(new Date());
  return d.replace(/\//g, '-');
};
const ref = () => String(Math.floor(1e11 + Math.random() * 8e11));

let owner: SupabaseClient;
let other: SupabaseClient;
let token: string;
let tokenId: string;
const device = `test-${Date.now()}`;

beforeAll(async () => {
  owner = await signIn('owner@example.test');
  other = await signIn('other@example.test');
  const { data, error } = await owner.rpc('create_ingestion_token', { p_label: 'Vitest', p_device_id: device, p_expires_days: 1 });
  if (error) throw error;
  token = data.token;
  tokenId = data.id;
});

describe('RLS and grants', () => {
  it('user A cannot read user B records', async () => {
    const { data: theirs } = await other.from('transactions').select('id');
    expect(theirs!.length).toBeGreaterThan(0);
    const { data: leaked } = await owner.from('transactions').select('id').in('id', theirs!.map((r) => r.id));
    expect(leaked).toEqual([]);
    const { data: secret } = await owner.from('transactions').select('id').eq('merchant_label', 'Other user secret');
    expect(secret).toEqual([]);
  });

  it('anonymous reads return nothing / are denied', async () => {
    const anon = createClient(API, ANON, { auth: { persistSession: false } });
    const { data, error } = await anon.from('transactions').select('id').limit(1);
    expect(error !== null || (data ?? []).length === 0).toBe(true);
  });

  it('browser cannot write transactions directly or rewrite ingestion evidence', async () => {
    const ins = await owner.from('transactions').insert({ kind: 'expense', amount_minor: 1, source: 'manual' });
    expect(ins.error).not.toBeNull();
    const upd = await owner.from('ingestion_events').update({ sanitized_body: 'x' }).neq('id', randomUUID());
    expect(upd.error).not.toBeNull();
  });

  it('browser cannot call privileged ingestion RPCs', async () => {
    const r = await owner.rpc('svc_ingest_commit', { p: {} });
    expect(r.error).not.toBeNull();
    const t = await owner.rpc('svc_lookup_ingest_token', { p_prefix: 'abc' });
    expect(t.error).not.toBeNull();
  });

  it('token hashes are never readable', async () => {
    const { data } = await owner.rpc('list_ingestion_tokens');
    expect(Object.keys(data[0])).not.toContain('token_hash');
    const direct = await owner.schema('private' as any).from('ingestion_tokens').select('*');
    expect(direct.error).not.toBeNull();
  });

  it('cross-user category links fail', async () => {
    const { data: otherCats } = await other.from('categories').select('id').limit(1);
    const r = await owner.rpc('create_manual_transaction', {
      p: { kind: 'expense', amount_minor: '100', occurred_at: new Date().toISOString(), category_id: otherCats![0]!.id },
    });
    expect(r.error).not.toBeNull();
  });

  it('dashboard aggregates include only own data', async () => {
    const now = new Date();
    const p_start = new Date(now.getTime() - 40 * 86400e3).toISOString();
    const p_end = new Date(now.getTime() + 86400e3).toISOString();
    // Expected = sum of the other user's own confirmed expenses, computed from rows they can see.
    const { data: rows } = await other.from('transactions').select('amount_minor::text')
      .eq('kind', 'expense').eq('status', 'confirmed').is('deleted_at', null)
      .gte('occurred_at', p_start).lt('occurred_at', p_end);
    const expected = rows!.reduce((a, r) => a + BigInt(r.amount_minor), 0n).toString();
    const { data } = await other.rpc('report_month_summary', { p_start, p_end });
    expect(data.currencies.find((c: any) => c.currency === 'INR')?.gross_expense ?? '0').toBe(expected);
  });
});

describe('ingestion API', () => {
  it('rejects missing / invalid tokens', async () => {
    const b = envelope('Rs 1 debited', device);
    expect((await ingest('', b)).status).toBe(401);
    expect((await ingest('ftk_000000000000_' + 'a'.repeat(43), b)).status).toBe(401);
  });

  it('validates idempotency key, content type, and device', async () => {
    const b = envelope('Rs 1 debited', device);
    expect((await ingest(token, b, { 'Idempotency-Key': randomUUID() })).status).toBe(400);
    expect((await ingest(token, envelope('x', 'some-other-device'))).status).toBe(401);
    const r = await fetch(INGEST, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Ingest-Token': token }, body: 'hi' });
    expect(r.status).toBe(415);
  });

  it('rejects oversized payloads', async () => {
    const r = await ingest(token, envelope('x'.repeat(20000), device));
    expect(r.status).toBe(413);
  });

  it('creates a confirmed transaction, replays retries, and 409s on changed body', async () => {
    const b = envelope(`Rs.450.00 debited from A/c XX1234 on ${today()} to VPA swiggy@demobank. UPI Ref No ${ref()}.`, device);
    const first = await ingest(token, b);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.status).toBe('processed');
    expect(first.body.client_event_id).toBe(b.client_event_id);
    expect(first.body.transaction_ids).toHaveLength(1);

    const retry = await ingest(token, b);
    expect(retry.status).toBe(200);
    expect(retry.body.receipt_id).toBe(first.body.receipt_id);

    const changed = await ingest(token, { ...b, message: b.message + ' ' });
    expect(changed.status).toBe(409);

    const { data: txn } = await owner.from('transactions').select('kind, amount_minor::text, merchant_id, status').eq('id', first.body.transaction_ids[0]).single();
    expect(txn).toMatchObject({ kind: 'expense', amount_minor: '45000', status: 'confirmed' });
    expect(txn!.merchant_id).not.toBeNull(); // resolved to Swiggy via normalized alias
  });

  it('accepts a 32-hex event ID (Shortcuts "Generate Hash") and echoes it back unchanged', async () => {
    const hex = randomUUID().replace(/-/g, '').toUpperCase();
    const b = envelope(`Rs.12.00 debited from A/c XX1234 on ${today()} to VPA tea@demo. UPI Ref ${ref()}`, device, { client_event_id: hex });
    const first = await ingest(token, b);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.client_event_id).toBe(hex);
    const retry = await ingest(token, b);
    expect(retry.status).toBe(200);
    expect(retry.body.client_event_id).toBe(hex);
    expect(retry.body.receipt_id).toBe(first.body.receipt_id);
    expect((await ingest(token, { ...b, client_event_id: 'not-an-id' }, { 'Idempotency-Key': 'not-an-id' })).status).toBe(400);
  });

  it('concurrent duplicate submissions create one canonical transaction', async () => {
    const msg = `Rs.99.00 debited from A/c XX1234 on ${today()} to VPA zepto@demobank. UPI Ref ${ref()}`;
    const results = await Promise.all([1, 2, 3].map(() => ingest(token, envelope(msg, device))));
    const ids = new Set(results.flatMap((r) => r.body.transaction_ids));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.body.status === 'duplicate')).toHaveLength(2);
  });

  it('two legitimate same-value purchases remain distinct and confirmed', async () => {
    const a = await ingest(token, envelope(`Rs.199.00 debited from A/c XX1234 on ${today()} to VPA zepto@demobank. UPI Ref ${ref()}`, device));
    const b = await ingest(token, envelope(`Rs.199.00 debited from A/c XX1234 on ${today()} to VPA zepto@demobank. UPI Ref ${ref()}`, device));
    expect(a.body.status).toBe('processed');
    expect(b.body.status).toBe('processed');
    expect(a.body.transaction_ids[0]).not.toBe(b.body.transaction_ids[0]);
  });

  it('OTP messages are rejected without persisting text', async () => {
    const r = await ingest(token, envelope('482913 is your OTP for txn of Rs 1,299.00 at AMAZON. Do not share.', device));
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('ignored');
    expect(r.body.reason_code).toBe('credential_message');
    const { data } = await owner.from('ingestion_events').select('sanitized_body, parse_snapshot').eq('id', r.body.receipt_id).single();
    expect(data!.sanitized_body).toBeNull();
    expect(JSON.stringify(data!.parse_snapshot)).not.toContain('482913');
  });

  it('unknown templates create review items', async () => {
    const r = await ingest(token, envelope('Your order #ORD123 for Rs 649 has been placed successfully.', device));
    expect(r.body.status).toBe('review');
    expect(r.body.review_item_id).toBeTruthy();
  });

  it('credit-card repayment does not enter expense totals', async () => {
    const before = await owner.rpc('report_month_summary', { p_start: new Date(Date.now() - 3600e3).toISOString(), p_end: new Date(Date.now() + 86400e3 * 2).toISOString() });
    const r = await ingest(token, envelope(`Payment of Rs ${10000 + Math.floor(Math.random() * 5000)}.00 has been received on your Demo Bank Credit Card XX9876 on ${today()}. Thank you.`, device, { sender: 'VM-DEMOCC' }));
    expect(r.body.status).toBe('processed');
    const after = await owner.rpc('report_month_summary', { p_start: new Date(Date.now() - 3600e3).toISOString(), p_end: new Date(Date.now() + 86400e3 * 2).toISOString() });
    const g = (x: any) => x.data.currencies.find((c: any) => c.currency === 'INR')?.gross_expense ?? '0';
    expect(g(after)).toBe(g(before));
  });

  it('revoked tokens stop ingestion', async () => {
    const { data } = await owner.rpc('create_ingestion_token', { p_label: 'Revoke me', p_device_id: device + '-r', p_expires_days: 1 });
    expect((await ingest(data.token, envelope('Rs 1 debited', device + '-r'))).status).toBe(201);
    await owner.rpc('revoke_ingestion_token', { p_id: data.id });
    expect((await ingest(data.token, envelope('Rs 1 debited', device + '-r'))).status).toBe(401);
  });
});

describe('mutations', () => {
  it('detects concurrent edits with expected_revision and audits corrections', async () => {
    const { data: t } = await owner.rpc('create_manual_transaction', {
      p: { kind: 'expense', amount_minor: '5000', occurred_at: new Date().toISOString(), merchant_label: 'Test Cafe' },
    });
    const ok = await owner.rpc('update_transaction', { p_id: t.id, p_expected_revision: 1, p_changes: { amount_minor: '6000' } });
    expect(ok.error).toBeNull();
    const stale = await owner.rpc('update_transaction', { p_id: t.id, p_expected_revision: 1, p_changes: { amount_minor: '7000' } });
    expect(stale.error?.message).toMatch(/revision_conflict/);
    const { data: audit } = await owner.from('transaction_audit').select('action, changed_fields').eq('transaction_id', t.id).order('created_at');
    expect(audit!.map((a) => a.action)).toEqual(['created', 'updated']);
    expect(audit![1]!.changed_fields.amount_minor).toEqual({ from: '5000', to: '6000' });
  });

  it('server metadata cannot be changed via update', async () => {
    const { data: t } = await owner.rpc('create_manual_transaction', { p: { kind: 'expense', amount_minor: '100', occurred_at: new Date().toISOString() } });
    const r = await owner.rpc('update_transaction', { p_id: t.id, p_expected_revision: 1, p_changes: { dedupe_key: 'x' } });
    expect(r.error).not.toBeNull();
  });

  it('manual drafts are idempotent by client UUID', async () => {
    const id = randomUUID();
    const p = { id, kind: 'expense', amount_minor: '2500', occurred_at: new Date().toISOString() };
    const a = await owner.rpc('create_manual_transaction', { p });
    const b = await owner.rpc('create_manual_transaction', { p });
    expect(a.data.id).toBe(id);
    expect(b.data.id).toBe(id);
  });

  it('partial refunds reduce net spending and flag over-refunds', async () => {
    const { data: exp } = await owner.rpc('create_manual_transaction', { p: { kind: 'expense', amount_minor: '10000', occurred_at: new Date().toISOString() } });
    const { data: r1 } = await owner.rpc('create_manual_transaction', { p: { kind: 'refund', amount_minor: '4000', occurred_at: new Date().toISOString() } });
    const l1 = await owner.rpc('link_refund', { p_refund_id: r1.id, p_original_id: exp.id });
    expect(l1.data.over_refunded).toBe(false);
    const { data: r2 } = await owner.rpc('create_manual_transaction', { p: { kind: 'refund', amount_minor: '7000', occurred_at: new Date().toISOString() } });
    const l2 = await owner.rpc('link_refund', { p_refund_id: r2.id, p_original_id: exp.id });
    expect(l2.data.over_refunded).toBe(true);
  });

  it('resolves review items atomically', async () => {
    const r = await ingest(token, envelope(`Rs 5,000.00 debited from A/c XX1234 on ${today()} to CRED. UPI Ref ${ref()}`, device));
    expect(r.body.status).toBe('review');
    const res = await owner.rpc('resolve_review_item', { p_id: r.body.review_item_id, p_action: 'confirm', p_fields: { kind: 'transfer' } });
    expect(res.error).toBeNull();
    const { data: t } = await owner.from('transactions').select('kind, status').eq('id', res.data.transaction_id).single();
    expect(t).toEqual({ kind: 'transfer', status: 'confirmed' });
    const again = await owner.rpc('resolve_review_item', { p_id: r.body.review_item_id, p_action: 'ignore' });
    expect(again.error).not.toBeNull();
  });
});

describe('cleanup', () => {
  it('revokes the test token', async () => {
    expect((await owner.rpc('revoke_ingestion_token', { p_id: tokenId })).error).toBeNull();
  });
});
