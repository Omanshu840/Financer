import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { validateBuildEnv } from './src/config/validate';

/**
 * Minimal PWA plugin: emits a base-path-aware web manifest and a versioned
 * service worker that precaches only the static shell. It never intercepts
 * cross-origin requests (Supabase Auth/REST/Functions are never cached).
 */
function pwa(base: string, buildId: string, appEnv: string): Plugin {
  return {
    name: 'ft-pwa',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const name = appEnv === 'production' ? 'Finance Tracker' : `Finance Tracker (${appEnv.toUpperCase()})`;
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: JSON.stringify(
          {
            name,
            short_name: appEnv === 'production' ? 'Finance' : 'Finance LOCAL',
            start_url: base,
            scope: base,
            id: base,
            display: 'standalone',
            background_color: '#f4f5f7',
            theme_color: '#0b2a7a',
            icons: [
              { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
              { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
              { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            ],
          },
          null,
          2,
        ),
      });
      const assets = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const shell = [base, `${base}index.html`, `${base}icons/icon-192.png`, `${base}icons/apple-touch-icon.png`,
        ...assets.map((f) => base + f)];
      const sw = readFileSync(new URL('./src/sw-template.js', import.meta.url), 'utf8')
        .replace('__BUILD_ID__', JSON.stringify(buildId))
        .replace('__SHELL__', JSON.stringify([...new Set(shell)]))
        .replace('__BASE__', JSON.stringify(base));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // Fail closed at build time too (runtime validation runs again in the app).
  const result = validateBuildEnv(env, mode);
  if (!result.ok) throw new Error(`Invalid configuration for mode "${mode}":\n - ${result.errors.join('\n - ')}`);
  const base = result.config.basePath;
  const buildId = env.VITE_BUILD_ID || `${mode}-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)}`;
  return {
    base,
    define: { __BUILD_ID__: JSON.stringify(buildId) },
    plugins: [react(), pwa(base, buildId, result.config.appEnv)],
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    build: { sourcemap: false, target: 'es2022' },
  };
});
