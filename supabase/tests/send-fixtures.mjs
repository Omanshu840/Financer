// LOCAL ONLY: replay synthetic SMS fixtures through the real ingest-message
// endpoint as the seeded owner. Usage: node supabase/tests/send-fixtures.mjs
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const root = new URL('../..', import.meta.url).pathname;
const st = JSON.parse(execSync('npx supabase status -o json', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(st.API_URL)) throw new Error('Refusing: not a local backend');
const sb = createClient(st.API_URL, st.PUBLISHABLE_KEY, { auth: { persistSession: false } });
await sb.auth.signInWithPassword({ email: 'owner@example.test', password: 'local-dev-password' });
const device = 'dev-fixtures';
const { data: tok, error } = await sb.rpc('create_ingestion_token', { p_label: 'Fixture replay', p_device_id: device, p_expires_days: 1 });
if (error) throw error;
const { cases } = JSON.parse(readFileSync(new URL('../../fixtures/synthetic-messages/messages.json', import.meta.url), 'utf8'));
const today = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: '2-digit' }).format(new Date()).replace(/\//g, '-');
for (const c of cases) {
  if (c.name.includes('future')) continue;
  const id = randomUUID();
  // Move fixture dates to today so they land in the current month.
  const message = c.message.replace(/\b\d{2}-\d{2}-(26|2026)\b/g, today).replace(/2026-03-09/g, new Date().toISOString().slice(0, 10));
  const body = { schema_version: 1, client_event_id: id, device_id: device, source: 'apple_shortcuts_message', sender: c.sender, sender_rule_label: c.senderRuleLabel ?? null, message, captured_at: new Date().toISOString(), shortcut_version: 'fixtures' };
  const r = await fetch(`${st.API_URL}/functions/v1/ingest-message`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Token': tok.token, 'Idempotency-Key': id }, body: JSON.stringify(body) });
  const j = await r.json();
  console.log(String(r.status).padEnd(4), (j.status ?? j.error ?? '').padEnd(10), (j.reason_code ?? '').padEnd(36), c.name);
}
await sb.rpc('revoke_ingestion_token', { p_id: tok.id });
