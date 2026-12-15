/**
 * Frontend configuration contract (TRD §8.2/§8.3). Shared by vite.config (build
 * time) and the app (runtime). Fails closed; never falls back to production.
 */
export type AppEnv = 'local' | 'test' | 'production';

export interface AppConfig {
  appEnv: AppEnv;
  supabaseUrl: string;
  supabaseKey: string;
  basePath: string;
  persistentCache: boolean;
  buildId: string | null;
  /** Optional iCloud share link of the capture shortcut (opens Shortcuts → Add Shortcut). */
  shortcutUrl: string | null;
}

export type ValidationResult = { ok: true; config: AppConfig } | { ok: false; errors: string[] };

export const ICLOUD_SHORTCUT = /^https:\/\/www\.icloud\.com\/shortcuts\/[0-9a-f]{32}$/;

const PRIVATE_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[^.]+\.local|host\.docker\.internal)$/i;

function looksPrivileged(key: string): boolean {
  if (/^sb_secret_/i.test(key)) return true;
  // Legacy JWT keys: reject service_role.
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const json = JSON.parse(atob(parts[1]!.replace(/-/g, '+').replace(/_/g, '/')));
      if (json?.role && json.role !== 'anon') return true;
    } catch {
      /* not a JWT */
    }
  }
  return false;
}

export function validateBuildEnv(env: Record<string, string | undefined>, mode?: string): ValidationResult {
  const errors: string[] = [];
  const appEnv = env.VITE_APP_ENV as AppEnv | undefined;
  if (!appEnv || !['local', 'test', 'production'].includes(appEnv)) {
    errors.push(`VITE_APP_ENV must be local, test, or production (got ${JSON.stringify(appEnv)})`);
  }
  if (mode === 'production' && appEnv !== 'production') errors.push('production build requires VITE_APP_ENV=production');
  if (mode === 'development' && appEnv === 'production') errors.push('development mode must not target production');

  let url: URL | null = null;
  try {
    url = new URL(env.VITE_SUPABASE_URL ?? '');
  } catch {
    errors.push('VITE_SUPABASE_URL is missing or not a URL');
  }
  if (url && appEnv === 'production') {
    if (url.protocol !== 'https:') errors.push('production VITE_SUPABASE_URL must use HTTPS');
    if (PRIVATE_HOST.test(url.hostname)) errors.push('production build must not point to localhost/loopback/private hosts');
  }

  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';
  if (!key) errors.push('VITE_SUPABASE_PUBLISHABLE_KEY is required');
  else if (looksPrivileged(key)) errors.push('VITE_SUPABASE_PUBLISHABLE_KEY looks like a privileged secret key — never ship it to the browser');

  const basePath = env.VITE_APP_BASE_PATH ?? '';
  if (!/^\/([A-Za-z0-9._-]+\/)*$/.test(basePath)) errors.push('VITE_APP_BASE_PATH must start and end with "/" (e.g. "/" or "/finance-tracker/")');

  const pc = env.VITE_ENABLE_PERSISTENT_CACHE;
  if (pc !== 'true' && pc !== 'false') errors.push('VITE_ENABLE_PERSISTENT_CACHE must be "true" or "false"');

  if (appEnv === 'production' && !env.VITE_BUILD_ID) errors.push('VITE_BUILD_ID is required for production');

  // Only Apple's own share-link format: it opens the Shortcuts app, nothing else.
  const shortcutUrl = (env.VITE_SHORTCUT_ICLOUD_URL ?? '').trim() || null;
  if (shortcutUrl && !ICLOUD_SHORTCUT.test(shortcutUrl)) {
    errors.push('VITE_SHORTCUT_ICLOUD_URL must look like https://www.icloud.com/shortcuts/<32 hex characters>');
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    config: {
      appEnv: appEnv!,
      supabaseUrl: url!.toString().replace(/\/$/, ''),
      supabaseKey: key,
      basePath,
      persistentCache: pc === 'true',
      buildId: env.VITE_BUILD_ID ?? null,
      shortcutUrl,
    },
  };
}
