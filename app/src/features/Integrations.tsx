import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '../components/Icon';
import { Empty, ErrorBanner, Modal, PageHead, Skeleton } from '../components/ui';
import { fmtDate, reasonLabel, relTime } from '../components/format';
import { config } from '../config/env';
import { api } from '../services/api';
import { invalidateFinancial, useIntegration, useTz } from '../services/queries';
import { useApp } from '../state';

const ENDPOINT = () => `${config!.supabaseUrl}/functions/v1/ingest-message`;

function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="pill" style={{ minHeight: 44 }} onClick={async () => { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }} aria-label={`Copy ${label}`}>
      <Icon name={done ? 'check' : 'copy'} size={18} /> {done ? 'Copied' : 'Copy'}
    </button>
  );
}

const SYNTHETIC = () => {
  const d = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: '2-digit' }).format(new Date()).replace(/\//g, '-');
  return `Rs.1.00 debited from A/c XX0000 on ${d} to VPA synthetic-test@demo. UPI Ref ${Date.now()}. SYNTHETIC TEST`;
};

function NewToken({ onClose }: { onClose(): void }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState('My iPhone');
  const [device, setDevice] = useState('iphone');
  const [days, setDays] = useState(180);
  const [token, setToken] = useState<{ token: string; device_id: string; expires_at: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<{ status: number; body: Record<string, any> } | null>(null);

  async function create() {
    setErr(null);
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(device)) return setErr('Device ID: letters, numbers, dot, dash, underscore only.');
    try {
      const t = await api.createToken(label.trim() || device, device, days);
      setToken(t);
      qc.invalidateQueries({ queryKey: ['integration'] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function synthetic() {
    if (!token) return;
    const id = crypto.randomUUID();
    const body = {
      schema_version: 1, client_event_id: id, device_id: token.device_id, source: 'apple_shortcuts_message',
      sender: 'SYNTHETIC', sender_rule_label: 'PWA synthetic test', message: SYNTHETIC(), captured_at: new Date().toISOString(), shortcut_version: 'pwa-test',
    };
    try {
      const r = await fetch(ENDPOINT(), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ingest-Token': token.token, 'Idempotency-Key': id }, body: JSON.stringify(body) });
      setTest({ status: r.status, body: await r.json() });
      await invalidateFinancial(qc, ['integration', 'accounts']);
    } catch (e) {
      setTest({ status: 0, body: { error: e instanceof Error ? e.message : String(e) } });
    }
  }

  return (
    <Modal title={token ? 'Token created' : 'New device token'} onClose={onClose}>
      {!token ? (
        <>
          <div className="field"><label htmlFor="t-l">Label</label><input id="t-l" className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} /></div>
          <div className="field"><label htmlFor="t-d">Device ID</label><input id="t-d" className="input" value={device} onChange={(e) => setDevice(e.target.value)} maxLength={64} autoCapitalize="off" /></div>
          <div className="field"><label htmlFor="t-x">Expires after (days)</label><input id="t-x" className="input" type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} /></div>
          {err && <div className="banner banner--bad" role="alert">{err}</div>}
          <button className="pill pill--dark mt" style={{ width: '100%' }} onClick={create}><Icon name="key" /> Create token</button>
        </>
      ) : (
        <div className="stack">
          <div className="banner banner--warn" role="alert"><Icon name="shield" /><div><b>Shown only once.</b> Paste it into your Shortcut now. Anyone with access to the configured Shortcut can recover this token — never share a Shortcut that contains it.</div></div>
          <div className="field"><span className="label">Endpoint</span><div className="code">{ENDPOINT()}</div><Copy value={ENDPOINT()} label="endpoint" /></div>
          <div className="field"><span className="label">X-Ingest-Token</span><div className="code">{token.token}</div><Copy value={token.token} label="token" /></div>
          <div className="field"><span className="label">device_id</span><div className="code">{token.device_id}</div></div>
          <p className="small muted">Expires {new Date(token.expires_at).toLocaleDateString()}. Environment: <b>{config!.appEnv.toUpperCase()}</b>.</p>
          <button className="pill" onClick={synthetic}><Icon name="pulse" /> Send synthetic test capture</button>
          {test && (
            <div className={`banner ${test.status === 201 || test.status === 200 ? 'banner--good' : 'banner--bad'}`} role="status">
              <div>
                <b>HTTP {test.status || 'network error'}</b> {test.body.status ? `· ${test.body.status}` : ''} {test.body.error ? `· ${test.body.error}` : ''}
                {test.body.client_event_id && <div className="small">Receipt matches event: {String(test.body.client_event_id).slice(0, 8)}… ✓ — check it on Home / Transactions, then delete it.</div>}
              </div>
            </div>
          )}
          <button className="pill pill--dark" onClick={onClose}>Done</button>
        </div>
      )}
    </Modal>
  );
}

const SHORTCUT_FILE = () => `${config!.basePath}shortcuts/capture-finance-message.shortcut`;

/** Name used throughout the setup guide; the deep link finds the shortcut by name. */
const SHORTCUT_NAME = 'Capture Finance Message';
const OPEN_IN_SHORTCUTS = `shortcuts://open-shortcut?name=${encodeURIComponent(SHORTCUT_NAME)}`;

/**
 * Ready-made shortcut. Two install routes, either may be configured:
 *  - VITE_SHORTCUT_ICLOUD_URL: an iCloud share link. Tapping it opens the Shortcuts
 *    app on an "Add Shortcut" screen (no file, no signing).
 *  - the signed .shortcut file built by scripts/build-shortcut.mjs.
 * Neither contains a real token: you paste the endpoint/token while adding it.
 * "Open in Shortcuts" jumps straight to the installed shortcut to edit triggers.
 */
function ReadyMadeShortcut() {
  const icloud = config!.shortcutUrl;
  const file = useQuery({
    queryKey: ['shortcut-file'],
    queryFn: async () => {
      const r = await fetch(SHORTCUT_FILE(), { method: 'HEAD', cache: 'no-store' });
      // Dev servers answer unknown paths with index.html — only a real file counts.
      return r.ok && !(r.headers.get('content-type') ?? '').includes('text/html');
    },
    enabled: !icloud,
    staleTime: Infinity,
    retry: 0,
  });
  const installable = !!icloud || !!file.data;
  return (
    <section className="section">
      <div className="section__head"><h2 className="section__title">Apple Shortcut</h2></div>
      <div className="panel stack">
        {installable ? (
          <>
            <ol className="steps">
              <li><div><b>Create a token</b> above and keep this screen open.</div></li>
              <li><div>Tap <b>Get the shortcut</b>. The Shortcuts app opens. Tap <b>Add Shortcut</b>, and when asked, paste the <b>Endpoint</b> and <b>Token</b> from this screen{icloud ? '' : ', the Device ID and your bank phrases separated by |'}.</div></li>
              <li><div>Tap <b>Open in Shortcuts</b> below, then add one <b>Message</b> trigger per bank phrase (“Message contains …”), with <b>Confirm Before Run</b> off.</div></li>
              <li><div>Run the shortcut once with a sample alert and check it appears under “Last delivery”.</div></li>
            </ol>
            {icloud
              ? <a className="pill pill--dark" href={icloud} target="_blank" rel="noopener noreferrer"><Icon name="download" /> Get the shortcut</a>
              : <a className="pill pill--dark" href={SHORTCUT_FILE()} download={`${SHORTCUT_NAME}.shortcut`}><Icon name="download" /> Get the shortcut</a>}
          </>
        ) : (
          <p className="small" style={{ margin: 0 }}>Build the shortcut with the steps below, then use this button to jump back to it.</p>
        )}
        <a className="pill" href={OPEN_IN_SHORTCUTS}><Icon name="phone" /> Open in Shortcuts</a>
        <p className="tiny faint" style={{ margin: 0 }}>
          “Open in Shortcuts” works on an iPhone where a shortcut named “{SHORTCUT_NAME}” exists. Once your token is in it, your copy is private: never share it.
        </p>
      </div>
    </section>
  );
}

export function Integrations() {
  const { tz } = useTz();
  const { showToast } = useApp();
  const qc = useQueryClient();
  const s = useIntegration();
  const [creating, setCreating] = useState(false);
  const env = config!.appEnv;

  async function revoke(id: string) {
    if (!window.confirm('Revoke this token? The Shortcut using it will immediately stop capturing.')) return;
    await api.revokeToken(id);
    qc.invalidateQueries({ queryKey: ['integration'] });
    showToast({ message: 'Token revoked' });
  }

  const active = s.data?.tokens.filter((t) => !t.revoked_at && new Date(t.expires_at) > new Date()) ?? [];

  return (
    <>
      <PageHead title="SMS capture" back="/more" action={
        <div className="row-flex">
          <span className="badge" style={{ background: env === 'production' ? 'var(--good-bg)' : '#ffd400', color: '#000' }}>{env.toUpperCase()}</span>
          <button className="icon-btn" onClick={() => s.refetch()} disabled={s.isFetching} aria-label="Refresh capture status"><Icon name="refresh" /></button>
        </div>
      } />
      <div className="pad">
        <ErrorBanner error={s.error} />
        <p className="small muted" style={{ marginTop: 0 }}>
          Apple Shortcuts forwards selected financial SMS to your backend. “Last delivery” only shows that captures arrived — it is not evidence that every SMS was captured.
        </p>

        <section className="section">
          <div className="section__head"><h2 className="section__title">Devices</h2></div>
          {s.isLoading ? <Skeleton n={2} /> : (s.data?.devices.length ?? 0) === 0 ? <Empty icon="phone">No captures received yet.</Empty> : (
            <div className="stack">
              {s.data!.devices.map((d) => (
                <div key={d.device_id} className="panel">
                  <div className="spread"><b>{d.device_id}</b><span className="small muted">{d.total} captures</span></div>
                  <dl className="kv mt" style={{ marginTop: 8 }}>
                    <dt>Last delivery</dt><dd>{relTime(d.last_received_at)} · {fmtDate(d.last_received_at, tz)}</dd>
                    <dt>Last status</dt><dd>{d.last_status}{d.last_reason ? ` · ${reasonLabel(d.last_reason)}` : ''}</dd>
                  </dl>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="section">
          <div className="section__head">
            <h2 className="section__title">Tokens</h2>
            <button className="link-btn" onClick={() => setCreating(true)} disabled={active.length >= 10}>+ New</button>
          </div>
          {(s.data?.tokens.length ?? 0) === 0 ? <Empty icon="key">No device tokens.</Empty> : (
            <div className="stack">
              {s.data!.tokens.map((t) => {
                const expired = new Date(t.expires_at) <= new Date();
                const soon = !expired && new Date(t.expires_at).getTime() - Date.now() < 14 * 86400e3;
                return (
                  <div key={t.id} className="panel" style={{ opacity: t.revoked_at || expired ? 0.55 : 1 }}>
                    <div className="spread">
                      <div><b>{t.label}</b><div className="small faint">device {t.device_id} · ftk_{t.token_prefix}_…</div></div>
                      {t.revoked_at ? <span className="badge">Revoked</span> : expired ? <span className="badge badge--review">Expired</span> : (
                        <button className="pill pill--danger" style={{ minHeight: 40 }} onClick={() => revoke(t.id)}>Revoke</button>
                      )}
                    </div>
                    <dl className="kv mt" style={{ marginTop: 8 }}>
                      <dt>Expires</dt><dd style={{ color: soon ? 'var(--warn)' : undefined }}>{soon && '⚠ '}{new Date(t.expires_at).toLocaleDateString()}</dd>
                      <dt>Last accepted</dt><dd>{relTime(t.last_used_at)}</dd>
                    </dl>
                  </div>
                );
              })}
            </div>
          )}
          <p className="small faint">To rotate: create a new token, update the Shortcut, confirm a capture arrives, then revoke the old one.</p>
        </section>

        <ReadyMadeShortcut />

        <section className="section">
          <div className="section__head"><h2 className="section__title">Setup guide</h2></div>
          <div className="panel">
            <ol className="steps">
              <li data-done={active.length > 0}><div><b>Create a device token</b> above and keep the screen open. You’ll copy the endpoint and token into the shortcut.</div></li>
              <li><div><b>Pick your bank phrases</b> from real alerts, e.g. “debited from ICICI Bank”. Use words that never change (no amounts, dates or merchants).</div></li>
              <li><div><b>Create one shortcut</b> named “Capture Finance Message”, with <b>one Message trigger per phrase</b> (“When I receive a message where <i>Message</i> contains …”). The shortcut only starts for those messages. On each trigger turn <b>Confirm Before Run</b> off and <b>Allow Running When Locked</b> on.</div></li>
              <li><div><b>Get the message text</b> into a variable called <code>Msg</code> (when you run it by hand, it asks you to paste a test SMS instead).</div></li>
              <li><div><b>Five safety checks on the phone</b>: your phrases again, then OTP, amount, money word, account word. Nothing leaves the phone unless all five pass.</div></li>
              <li><div><b>Remove card numbers and balances</b>, then create a timestamp and an ID (MD5 hash).</div></li>
              <li><div><b>Send it</b> with Get Contents of URL (POST, JSON body). Headers: <code>Content-Type</code>, <code>X-Ingest-Token</code>, <code>Idempotency-Key</code>. Never put the token in the URL.</div></li>
              <li><div><b>Check the reply</b>: if <code>client_event_id</code> doesn’t match, show a “capture failed” notification.</div></li>
              <li><div><b>Test it</b>: tap the shortcut and paste a sample alert containing one of your phrases. It should appear under Devices and in Transactions. An OTP or a message without your phrases must not appear.</div></li>
              <li><div><b>Keep it on only on this iPhone.</b> Automations sync to iPad/Mac but arrive turned off there; leave them off to avoid duplicates.</div></li>
            </ol>
            <p className="small muted" style={{ marginBottom: 0 }}>Full step-by-step instructions, with every action and pattern to paste: <b>docs/deployment-guide.md</b> (Part 6) in the project repository.</p>
          </div>
          <p className="small faint">Privacy: forwarded SMS text reaches your Supabase backend. OTP/credential messages are rejected and never stored; other text is sanitized (card/account numbers masked, balances removed) and kept per your retention setting.</p>
        </section>
      </div>
      {creating && <NewToken onClose={() => setCreating(false)} />}
    </>
  );
}
