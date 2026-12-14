import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { majorToMinor, minorToMajorString, zonedWallTimeToUtc } from '@ft/domain';
import { sha256Hex } from '@ft/message-parser';
import { Icon } from '../components/Icon';
import { ErrorBanner, Modal, PageHead } from '../components/ui';
import { fmtDate, relTime } from '../components/format';
import { config } from '../config/env';
import { api } from '../services/api';
import { supabase } from '../services/supabase';
import { invalidateFinancial, useAccounts, useCategories, useIntegration, useProfile, useTz } from '../services/queries';
import { useApp } from '../state';
import type { Kind, Profile } from '../services/types';
import { parseCsv } from './csv';

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

interface ImportRow { line: number; ok: boolean; errors: string[]; data: Record<string, unknown> }

function ImportCsv({ onClose }: { onClose(): void }) {
  const { tz, currency } = useTz();
  const cats = useCategories().data ?? [];
  const accounts = useAccounts().data ?? [];
  const qc = useQueryClient();
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(file: File) {
    if (file.size > 2 * 1024 * 1024) return setResult('File too large (max 2 MB).');
    const table = parseCsv(await file.text());
    const header = (table.shift() ?? []).map((h) => h.trim().toLowerCase());
    const col = (n: string) => header.indexOf(n);
    if (col('date') < 0 || col('amount') < 0) return setResult('CSV needs at least "date" and "amount" columns.');
    const seen = new Map<string, number>();
    const out: ImportRow[] = [];
    for (const [i, r] of table.entries()) {
      const get = (n: string) => (col(n) >= 0 ? (r[col(n)] ?? '').trim() : '');
      const errors: string[] = [];
      const kind = (get('kind') || 'expense').toLowerCase() as Kind;
      if (!['expense', 'income', 'refund', 'transfer'].includes(kind)) errors.push(`unknown kind "${kind}"`);
      const cur = (get('currency') || currency).toUpperCase();
      const minor = majorToMinor(get('amount').replace(/^[-₹$]/, ''), cur);
      if (minor === null || minor <= 0n) errors.push('invalid amount');
      const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(get('date')) ?? /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(get('date'));
      let iso: string | null = null;
      if (!dm) errors.push('date must be YYYY-MM-DD or DD/MM/YYYY');
      else {
        const [y, m, d] = dm[1]!.length === 4 ? [+dm[1]!, +dm[2]!, +dm[3]!] : [+dm[3]!, +dm[2]!, +dm[1]!];
        iso = zonedWallTimeToUtc(y, m, d, tz).toISOString();
      }
      const catName = get('category');
      const cat = catName ? cats.find((c) => c.name.toLowerCase() === catName.toLowerCase()) : undefined;
      if (catName && !cat) errors.push(`unknown category "${catName}"`);
      const accName = get('account');
      const acc = accName ? accounts.find((a) => a.name.toLowerCase() === accName.toLowerCase()) : undefined;
      if (accName && !acc) errors.push(`unknown account "${accName}"`);
      const base = [iso, minor?.toString(), kind, cur, get('merchant'), get('notes')].join('|');
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      out.push({
        line: i + 2, ok: errors.length === 0, errors,
        data: {
          kind, amount_minor: minor?.toString(), currency: cur, occurred_at: iso, date_precision: 'date_only',
          merchant_label: get('merchant') || null, category_id: cat?.id ?? null, account_id: acc?.id ?? null, notes: get('notes') || null,
          row_hash: await sha256Hex(`${base}|${n}`),
        },
      });
    }
    setRows(out);
  }

  async function commit() {
    if (!rows) return;
    setBusy(true);
    try {
      const r = await api.importRows(crypto.randomUUID(), rows.filter((x) => x.ok).map((x) => x.data));
      setResult(`Imported ${r.inserted}; skipped ${r.skipped} already-imported row(s).`);
      setRows(null);
      await invalidateFinancial(qc);
    } catch (e) {
      setResult(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const good = rows?.filter((r) => r.ok).length ?? 0;
  return (
    <Modal title="Import CSV" onClose={onClose}>
      <p className="small muted" style={{ marginTop: 0 }}>Columns: <code>date, amount</code> (required), <code>kind, merchant, category, account, notes, currency</code>. Re-importing the same file won’t create duplicates.</p>
      <input type="file" accept=".csv,text/csv" className="input" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} aria-label="CSV file" />
      {result && <div className="banner banner--info mt" role="status">{result}</div>}
      {rows && (
        <>
          <p className="small mt"><b>{good}</b> valid · <b>{rows.length - good}</b> with errors (will be skipped)</p>
          <div style={{ maxHeight: 280, overflow: 'auto' }}>
            <table className="data">
              <thead><tr><th>Line</th><th>Date</th><th>Kind</th><th className="r">Amount</th><th>Issue</th></tr></thead>
              <tbody>
                {rows.slice(0, 200).map((r) => (
                  <tr key={r.line} style={{ color: r.ok ? undefined : 'var(--bad)' }}>
                    <td>{r.line}</td><td>{String(r.data.occurred_at ?? '').slice(0, 10)}</td><td>{String(r.data.kind)}</td>
                    <td className="r num">{r.data.amount_minor ? minorToMajorString(String(r.data.amount_minor), String(r.data.currency)) : '—'}</td>
                    <td>{r.errors.join('; ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={!good || busy} onClick={commit}>{busy ? 'Importing…' : `Import ${good} row(s)`}</button>
        </>
      )}
    </Modal>
  );
}

/** Change your password while signed in (friends get a temporary one from the admin). */
function ChangePassword() {
  const { showToast } = useApp();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (pw.length < 10) return setErr('Use at least 10 characters.');
    if (pw !== pw2) return setErr('The two passwords don’t match.');
    setBusy(true);
    const { error } = await supabase().auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setErr(error.message);
    setPw(''); setPw2('');
    showToast({ message: 'Password changed' });
  }
  return (
    <section className="section">
      <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Change password</h2>
      <form className="panel" onSubmit={submit} noValidate>
        <div className="field"><label htmlFor="cp-1">New password</label><input id="cp-1" className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div className="field"><label htmlFor="cp-2">Repeat new password</label><input id="cp-2" className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {err && <div className="banner banner--bad" role="alert">{err}</div>}
        <button className="pill pill--dark" style={{ width: '100%' }} disabled={busy || !pw}>{busy ? 'Saving…' : 'Change password'}</button>
      </form>
    </section>
  );
}

export function Settings() {
  const { signOut, showToast, persistentCache, pendingDrafts, online } = useApp();
  const { tz } = useTz();
  const qc = useQueryClient();
  const profile = useProfile();
  const integ = useIntegration().data;
  const lastReceipt = useQuery({ queryKey: ['integration', 'last'], queryFn: api.lastReceipt });
  const health = useQuery({
    queryKey: ['health'],
    queryFn: async () => {
      const t = performance.now();
      const { error } = await supabase().from('merchants').select('id', { head: true, count: 'exact' });
      if (error) throw error;
      return Math.round(performance.now() - t);
    },
    retry: 0,
    staleTime: 60_000,
  });
  const [form, setForm] = useState<Partial<Profile>>({});
  const [importing, setImporting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  useEffect(() => { if (profile.data) setForm(profile.data); }, [profile.data]);
  useEffect(() => { supabase().auth.getUser().then(({ data }) => setEmail(data.user?.email ?? '')); }, []);

  async function saveProfile() {
    setErr(null);
    try {
      await api.updateProfile({
        display_name: form.display_name, default_currency: form.default_currency?.toUpperCase(), reporting_timezone: form.reporting_timezone,
        retain_message_text: form.retain_message_text, message_retention_days: Number(form.message_retention_days), persistent_cache_enabled: form.persistent_cache_enabled,
      });
      // Timezone/currency are part of report query keys, so new keys fetch on demand.
      await qc.invalidateQueries({ queryKey: ['profile'] });
      showToast({ message: 'Settings saved' });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function exportJson() {
    const d = await api.exportData();
    download(`finance-export-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(d, null, 2), 'application/json');
  }
  async function exportCsv() {
    const d = await api.exportData();
    const cats = new Map((d.categories as any[]).map((c) => [c.id, c.name]));
    const accts = new Map((d.accounts as any[]).map((a) => [a.id, a.name]));
    const head = ['id', 'date', 'kind', 'amount', 'currency', 'merchant_label', 'merchant_id', 'category', 'account', 'status', 'source', 'notes', 'deleted'];
    const lines = (d.transactions as any[]).map((t) => [
      t.id, t.occurred_at, t.kind, minorToMajorString(t.amount_minor, t.currency), t.currency, t.merchant_label, t.merchant_id,
      cats.get(t.category_id) ?? '', accts.get(t.account_id) ?? '', t.status, t.source, t.notes, t.deleted_at ? 'yes' : '',
    ].map(csvCell).join(','));
    download(`finance-transactions-${new Date().toISOString().slice(0, 10)}.csv`, [head.join(','), ...lines].join('\n'), 'text/csv');
  }

  async function logout() {
    const r = await signOut();
    if (r && 'blocked' in r) {
      if (window.confirm(`${r.blocked} offline draft(s) have not synced and will be deleted from this device. Sign out anyway?`)) await signOut(true);
    }
  }

  const tokenExpiry = integ?.tokens.filter((t) => !t.revoked_at).map((t) => t.expires_at).sort()[0];

  return (
    <>
      <PageHead title="Settings" back="/more" />
      <div className="pad">
        <section className="section">
          <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Profile</h2>
          <div className="panel panel--outline">
            <p className="small muted" style={{ marginTop: 0 }}>Signed in as {email}</p>
            <div className="field"><label htmlFor="s-n">Display name</label><input id="s-n" className="input" value={form.display_name ?? ''} onChange={(e) => setForm({ ...form, display_name: e.target.value })} maxLength={80} /><span className="small faint">Friends and group members see this name.</span></div>
            <div className="grid-2">
              <div className="field"><label htmlFor="s-c">Default currency</label><input id="s-c" className="input" maxLength={3} value={form.default_currency ?? ''} onChange={(e) => setForm({ ...form, default_currency: e.target.value.toUpperCase() })} /></div>
              <div className="field"><label htmlFor="s-tz">Reporting timezone</label><input id="s-tz" className="input" value={form.reporting_timezone ?? ''} onChange={(e) => setForm({ ...form, reporting_timezone: e.target.value })} /></div>
            </div>
            <label className="row-flex" style={{ minHeight: 44 }}>
              <input type="checkbox" style={{ width: 22, height: 22 }} checked={!!form.retain_message_text} onChange={(e) => setForm({ ...form, retain_message_text: e.target.checked })} />
              Keep sanitized message text for review & reprocessing
            </label>
            <div className="field"><label htmlFor="s-r">Delete message text after (days)</label><input id="s-r" type="number" min={0} max={365} className="input" value={form.message_retention_days ?? 30} onChange={(e) => setForm({ ...form, message_retention_days: Number(e.target.value) })} /></div>
            <p className="small faint" style={{ marginTop: -6 }}>Once text is deleted, those captures can no longer be reprocessed.</p>
            <label className="row-flex" style={{ minHeight: 44 }}>
              <input type="checkbox" style={{ width: 22, height: 22 }} checked={!!form.persistent_cache_enabled} onChange={(e) => setForm({ ...form, persistent_cache_enabled: e.target.checked })} disabled={!config?.persistentCache} />
              Keep recent summaries on this device for offline viewing {config?.persistentCache ? '' : '(disabled in this build)'}
            </label>
            <p className="small faint" style={{ marginTop: 0 }}>Stored unencrypted in browser storage and cleared on sign-out.</p>
            {err && <div className="banner banner--bad" role="alert">{err}</div>}
            <button className="pill pill--dark mt" style={{ width: '100%' }} onClick={saveProfile}>Save settings</button>
          </div>
        </section>

        <ChangePassword />

        <section className="section">
          <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Your data</h2>
          <div className="grid-2">
            <button className="pill" onClick={exportJson}><Icon name="download" /> JSON</button>
            <button className="pill" onClick={exportCsv}><Icon name="download" /> CSV</button>
          </div>
          <button className="pill mt" style={{ width: '100%' }} onClick={() => setImporting(true)}><Icon name="upload" /> Import CSV</button>
          <p className="small faint">The JSON export includes transactions, corrections, categories, accounts, budgets, and mappings — never tokens or credentials. Export regularly; it is not a full backend backup.</p>
        </section>

        <section className="section">
          <h2 className="section__title" style={{ fontSize: '1.2rem', marginBottom: 10 }}>Diagnostics</h2>
          <div className="panel">
            <dl className="kv">
              <dt>Environment</dt><dd>{config?.appEnv.toUpperCase()}</dd>
              <dt>Build</dt><dd>{config?.buildId}</dd>
              <dt>Backend</dt><dd>{health.isLoading ? 'checking…' : health.isError ? '⚠ unreachable' : `✓ reachable (${health.data} ms)`}</dd>
              <dt>Network</dt><dd>{online ? 'online' : 'offline'}</dd>
              <dt>Last sync</dt><dd>{profile.dataUpdatedAt ? relTime(new Date(profile.dataUpdatedAt).toISOString()) : '—'}</dd>
              <dt>Last receipt</dt><dd>{lastReceipt.data ? `${fmtDate(lastReceipt.data.received_at, tz)} · ${lastReceipt.data.processing_status}` : 'none'}</dd>
              <dt>Token expiry</dt><dd>{tokenExpiry ? new Date(tokenExpiry).toLocaleDateString() : 'no active token'}</dd>
              <dt>Open reviews</dt><dd>{integ?.open_reviews ?? '—'}</dd>
              <dt>Offline drafts</dt><dd>{pendingDrafts.length}</dd>
              <dt>Persistent cache</dt><dd>{persistentCache ? 'on' : 'off'}</dd>
            </dl>
            {health.isError && <div className="mt"><ErrorBanner error={new Error('network')} /></div>}
          </div>
        </section>

        <button className="pill pill--danger mt" style={{ width: '100%' }} onClick={logout}><Icon name="logout" /> Sign out</button>
        <p className="note">Signing out clears cached financial data on this device.</p>
      </div>
      {importing && <ImportCsv onClose={() => setImporting(false)} />}
    </>
  );
}
