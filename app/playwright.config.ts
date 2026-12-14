import { defineConfig, devices } from '@playwright/test';

// Browser smoke tests against the LOCAL stack only (supabase start + vite dev).
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  use: { baseURL: process.env.APP_URL ?? 'http://127.0.0.1:5173/', ...devices['iPhone 13'], channel: process.env.PW_CHANNEL || undefined, browserName: process.env.PW_CHANNEL ? 'chromium' : 'webkit' },
  webServer: process.env.APP_URL ? undefined : { command: 'pnpm dev', url: 'http://127.0.0.1:5173/', reuseExistingServer: true, timeout: 60_000 },
});
