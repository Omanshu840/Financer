/**
 * Post-deploy fixes (LOCAL stack only):
 *  - SMS-created accounts are named "XX1234"
 *  - users missing their profile/default categories are repaired
 */
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const st = JSON.parse(execSync('npx supabase status -o json', { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(st.API_URL)) throw new Error('Refusing to run against a non-local backend');
const PUBLIC_KEY: string = st.PUBLISHABLE_KEY ?? st.ANON_KEY;
const SECRET_KEY: string = st.SECRET_KEY ?? st.SERVICE_ROLE_KEY;
const ok = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };

async function signIn(email: string, password = 'local-dev-password') {
  const c = createClient(st.API_URL, PUBLIC_KEY, { auth: { persistSession: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { c, id: data.user!.id };
}

let owner: SupabaseClient;
let token: string, tokenId: string;
const device = `fixes-${Date.now()}`;

beforeAll(async () => {
  ({ c: owner } = await signIn('owner@example.test'));
  const t = ok(await owner.rpc('create_ingestion_token', { p_label: 'Vitest fixes', p_device_id: device, p_expires_days: 1 })) as any;
  token = t.token; tokenId = t.id;
});
afterAll(async () => { await owner.rpc('revoke_ingestion_token', { p_id: tokenId }); });

describe('accounts created from SMS', () => {
  it('are named XX<last4>, not after the sender label', async () => {
    const last4 = String(1000 + Math.floor(Math.random() * 9000));
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: '2-digit' }).format(new Date()).replace(/\//g, '-');
    const body = {
      schema_version: 1, client_event_id: randomUUID(), device_id: device, source: 'apple_shortcuts_message',
      sender: 'iOS message trigger', sender_rule_label: 'iOS message trigger',
      message: `Rs.250.00 debited from A/c XX${last4} on ${day} to VPA cafe@demobank. UPI Ref ${Math.floor(1e11 + Math.random() * 8e11)}`,
      captured_at: new Date().toISOString(), shortcut_version: '1.0',
    };
    const res = await fetch(`${st.API_URL}/functions/v1/ingest-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ingest-Token': token, 'Idempotency-Key': body.client_event_id },
      body: JSON.stringify(body),
    });
    expect(res.status).toBeLessThan(300);
    const acct = ok(await owner.from('accounts').select('name').eq('masked_identifier', last4).single()) as any;
    expect(acct.name).toBe(`XX${last4}`);
    const r = (await res.json()) as any;
    for (const id of r.transaction_ids ?? []) await owner.rpc('delete_transaction', { p_id: id });
  });
});

describe('Dineout category', () => {
  it('exists for existing users, exactly once', async () => {
    const rows = ok(await owner.from('categories').select('name, icon').ilike('name', 'dineout').is('archived_at', null)) as any[];
    expect(rows).toEqual([{ name: 'Dineout', icon: 'coffee' }]);
  });
});

describe('missing defaults', () => {
  const email = `repair-${Date.now()}@example.test`;
  const admin = createClient(st.API_URL, SECRET_KEY, { auth: { persistSession: false } });
  let userId: string;
  afterAll(async () => { if (userId) await admin.auth.admin.deleteUser(userId); });

  it('ensure_my_defaults restores the profile and default categories', async () => {
    const created = await admin.auth.admin.createUser({ email, password: 'local-dev-password', email_confirm: true });
    if (created.error) throw created.error;
    userId = created.data.user!.id;
    // Simulate a user created before the migrations ran.
    ok(await admin.from('categories').delete().eq('user_id', userId));
    ok(await admin.from('profiles').delete().eq('user_id', userId));

    const { c: u } = await signIn(email);
    expect(ok(await u.from('categories').select('id'))).toHaveLength(0);
    ok(await u.rpc('ensure_my_defaults'));
    const cats = ok(await u.from('categories').select('name')) as any[];
    expect(cats.map((c) => c.name)).toContain('Uncategorized');
    expect(cats.map((c) => c.name)).toContain('Dineout');
    expect(cats).toHaveLength(9);
    expect(ok(await u.from('profiles').select('display_name').single())).toMatchObject({ display_name: email.split('@')[0] });
    // Idempotent: a second call adds nothing.
    ok(await u.rpc('ensure_my_defaults'));
    expect(ok(await u.from('categories').select('id'))).toHaveLength(9);
  });
});
