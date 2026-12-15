import { describe, expect, it } from 'vitest';
import { validateBuildEnv } from '../src/config/validate';

const ok = {
  VITE_APP_ENV: 'production', VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc',
  VITE_APP_BASE_PATH: '/finance-tracker/', VITE_ENABLE_PERSISTENT_CACHE: 'false', VITE_BUILD_ID: 'abc123',
};
const errs = (env: Record<string, string>, mode?: string) => {
  const r = validateBuildEnv(env, mode);
  return r.ok ? [] : r.errors.join('\n');
};

describe('frontend configuration contract', () => {
  it('accepts a valid production config', () => expect(validateBuildEnv(ok, 'production').ok).toBe(true));
  it('accepts an optional iCloud shortcut link and rejects anything else', () => {
    const link = 'https://www.icloud.com/shortcuts/06ef14c1e86d497d9175231764fcc95e';
    const r = validateBuildEnv({ ...ok, VITE_SHORTCUT_ICLOUD_URL: link }, 'production');
    expect(r.ok && r.config.shortcutUrl).toBe(link);
    const none = validateBuildEnv({ ...ok, VITE_SHORTCUT_ICLOUD_URL: '' }, 'production');
    expect(none.ok && none.config.shortcutUrl).toBeNull();
    for (const bad of ['http://www.icloud.com/shortcuts/06ef14c1e86d497d9175231764fcc95e', 'https://evil.example/shortcuts/06ef14c1e86d497d9175231764fcc95e',
      'javascript:alert(1)', 'https://www.icloud.com/shortcuts/abc']) {
      expect(errs({ ...ok, VITE_SHORTCUT_ICLOUD_URL: bad })).toMatch(/VITE_SHORTCUT_ICLOUD_URL/);
    }
  });
  it('rejects production builds pointing at localhost / private hosts', () => {
    for (const host of ['http://127.0.0.1:54321', 'https://localhost', 'https://192.168.1.5', 'https://10.0.0.2', 'https://mac.local']) {
      expect(errs({ ...ok, VITE_SUPABASE_URL: host }, 'production')).toMatch(/localhost|HTTPS/);
    }
  });
  it('rejects non-HTTPS production URLs', () => expect(errs({ ...ok, VITE_SUPABASE_URL: 'http://abc.supabase.co' })).toMatch(/HTTPS/));
  it('rejects privileged keys', () => {
    expect(errs({ ...ok, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_xyz' })).toMatch(/privileged/);
    const jwt = ['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify({ role: 'service_role' })).replace(/=+$/, ''), 'sig'].join('.');
    expect(errs({ ...ok, VITE_SUPABASE_PUBLISHABLE_KEY: jwt })).toMatch(/privileged/);
  });
  it('rejects unsupported environments and never falls back', () => {
    expect(errs({ ...ok, VITE_APP_ENV: 'staging' })).toMatch(/VITE_APP_ENV/);
    expect(errs({ ...ok, VITE_APP_ENV: '' })).toMatch(/VITE_APP_ENV/);
  });
  it('requires explicit mode/env agreement', () => {
    expect(errs({ ...ok, VITE_APP_ENV: 'local' }, 'production')).toMatch(/production build requires/);
    expect(errs(ok, 'development')).toMatch(/must not target production/);
  });
  it('validates base path and booleans', () => {
    expect(errs({ ...ok, VITE_APP_BASE_PATH: 'finance' })).toMatch(/BASE_PATH/);
    expect(errs({ ...ok, VITE_ENABLE_PERSISTENT_CACHE: 'yes' })).toMatch(/PERSISTENT_CACHE/);
  });
  it('allows local http for local env', () => {
    expect(validateBuildEnv({ ...ok, VITE_APP_ENV: 'local', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_BUILD_ID: '' }, 'development').ok).toBe(true);
  });
});
