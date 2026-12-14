// Dev helper: log in to the LOCAL app and capture iPhone-sized screenshots.
// Usage: node scripts/screenshots.mjs [outDir]
import { chromium, devices } from '@playwright/test';
const out = process.argv[2] ?? '/tmp/ft-shots';
const base = process.env.APP_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(base);
await page.getByLabel('Email').fill('owner@example.test');
await page.getByLabel('Password').fill('local-dev-password');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.getByText('Recent Transactions').waitFor();
await page.waitForTimeout(800);
const routes = (process.env.ROUTES ?? 'home:/,analytics:/analytics,categories:/categories,transactions:/transactions,review:/review,budgets:/budgets,more:/more,integrations:/integrations,settings:/settings').split(',');
for (const r of routes) {
  const [name, path] = r.split(':');
  await page.goto(base + '#' + path);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: process.env.FULL === '1' });
}
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
await browser.close();
