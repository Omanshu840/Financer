import { useState, type FormEvent } from 'react';
import { Icon } from '../components/Icon';
import { config } from '../config/env';
import { supabase } from '../services/supabase';
import { useApp } from '../state';

export function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'signin' | 'forgot'>('signin');
  const [msg, setMsg] = useState<{ kind: 'bad' | 'good'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    if (mode === 'signin') {
      const { error } = await supabase().auth.signInWithPassword({ email: email.trim(), password });
      if (error) setMsg({ kind: 'bad', text: error.message === 'Failed to fetch' ? 'Backend unreachable — check your connection (a free-tier project may be paused).' : 'Email or password is incorrect.' });
    } else {
      // Return to the app root under its base path; PKCE code arrives as ?code=.
      const redirectTo = `${window.location.origin}${config!.basePath}`;
      const { error } = await supabase().auth.resetPasswordForEmail(email.trim(), { redirectTo });
      setMsg(error ? { kind: 'bad', text: error.message } : { kind: 'good', text: 'If an account exists, a reset link is on its way. Open it on this device.' });
    }
    setBusy(false);
  }

  return (
    <div className="auth">
      <section className="hero hero--blue" style={{ textAlign: 'center' }}>
        <div style={{ marginTop: 40 }}><Icon name="wallet" size={44} /></div>
        <h1 style={{ fontSize: '2.2rem', margin: '12px 0 4px', letterSpacing: '-0.03em' }}>Finance</h1>
        <p style={{ opacity: 0.8, margin: 0 }}>Your captured spending, in one place.</p>
      </section>
      <form className="auth__card" onSubmit={submit} noValidate>
        <h2 style={{ marginTop: 0 }}>{mode === 'signin' ? 'Sign in' : 'Reset password'}</h2>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {mode === 'signin' && (
          <div className="field">
            <label htmlFor="pw">Password</label>
            <input id="pw" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        {msg && <div className={`banner banner--${msg.kind}`} role="alert">{msg.text}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }} disabled={busy || !email || (mode === 'signin' && !password)}>
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Send reset link'}
        </button>
        <button type="button" className="link-btn" style={{ width: '100%' }} onClick={() => { setMode(mode === 'signin' ? 'forgot' : 'signin'); setMsg(null); }}>
          {mode === 'signin' ? 'Forgot password?' : 'Back to sign in'}
        </button>
        <p className="small faint" style={{ textAlign: 'center' }}>Registration is disabled. The owner account is provisioned by the administrator.</p>
      </form>
    </div>
  );
}

export function SetNewPassword() {
  const { setRecovery, showToast } = useApp();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 10) return setErr('Use at least 10 characters.');
    if (pw !== pw2) return setErr('Passwords do not match.');
    const { error } = await supabase().auth.updateUser({ password: pw });
    if (error) return setErr(error.message);
    setRecovery(false);
    showToast({ message: 'Password updated' });
  }
  return (
    <div className="auth">
      <section className="hero hero--blue" style={{ textAlign: 'center' }}><h1 style={{ marginTop: 48 }}>Choose a new password</h1></section>
      <form className="auth__card" onSubmit={submit}>
        <div className="field"><label htmlFor="np">New password</label><input id="np" className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div className="field"><label htmlFor="np2">Confirm password</label><input id="np2" className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {err && <div className="banner banner--bad" role="alert">{err}</div>}
        <button className="pill pill--dark mt" style={{ width: '100%' }}>Update password</button>
      </form>
    </div>
  );
}
