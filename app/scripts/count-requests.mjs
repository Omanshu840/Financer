// Dev helper: counts backend requests during a scripted session
// (bottom-nav tab switching + browser tab hide/show). LOCAL stack only.
import { chromium, devices } from '@playwright/test';
const base = process.env.APP_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' });
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
let phase = 'login';
const counts = {};
page.on('request', (r) => {
  const u = new URL(r.url());
  if (u.port !== '54321' || r.method() === 'OPTIONS') return;
  const name = u.pathname.replace(/^\/(rest|auth|functions)\/v1\//, '').replace(/[0-9a-f-]{36}/g, ':id');
  (counts[phase] ??= []).push(name);
});
const settle = () => page.waitForLoadState('networkidle').then(() => page.waitForTimeout(400));
const hideShow = async () => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('blur'));
  });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
};
await page.goto(base);
await page.getByLabel('Email').fill('owner@example.test');
await page.getByLabel('Password').fill('local-dev-password');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.getByText('Recent Transactions').waitFor();
await settle();
const nav = async (label) => { await page.getByRole('navigation').getByRole('link', { name: new RegExp(`^${label}`) }).click(); await settle(); };
phase = 'tabs: Transactions'; await nav('Transactions');
phase = 'tabs: Analytics'; await nav('Analytics');
phase = 'tabs: Home (revisit)'; await nav('Home');
phase = 'tabs: Transactions (revisit)'; await nav('Transactions');
phase = 'open first transaction'; await page.locator('main button.row').first().click(); await settle();
phase = 'back to list'; await page.goBack(); await settle();
phase = 'browser tab hide/show'; await hideShow();
phase = 'idle 35s'; await page.waitForTimeout(35_000);
let total = 0;
for (const [k, v] of Object.entries(counts)) {
  if (k === 'login') continue;
  total += v.length;
  console.log(`${String(v.length).padStart(3)}  ${k}${v.length ? '  ← ' + [...new Set(v)].join(', ') : ''}`);
}
console.log(`${String(total).padStart(3)}  TOTAL after initial load (initial load: ${counts.login?.length ?? 0})`);
await browser.close();
