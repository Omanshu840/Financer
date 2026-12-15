import { expect, test } from '@playwright/test';

async function login(page: import('@playwright/test').Page, email = 'owner@example.test') {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('local-dev-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Top merchants' })).toBeVisible();
}

test('shows LOCAL badge and requires auth', async ({ page }) => {
  await page.goto('/#/transactions');
  await expect(page.getByRole('status').filter({ hasText: 'LOCAL' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('wrong password is rejected', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill('owner@example.test');
  await page.getByLabel('Password').fill('nope-nope');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('incorrect');
});

test('home combines spending/income analytics with add buttons', async ({ page }) => {
  await login(page);
  await expect(page.getByText(/^Net spending ·/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Categories' })).toBeVisible();
  for (const k of ['Expense', 'Income', 'Refund', 'Transfer']) {
    await expect(page.getByRole('group', { name: 'Add a transaction' }).getByRole('button', { name: k })).toBeVisible();
  }
  // No duplicate summary/recent sections, and no Analytics tab any more.
  await expect(page.getByText('Recent Transactions')).toHaveCount(0);
  await expect(page.getByRole('navigation').getByRole('link', { name: /^Analytics/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Income', exact: true }).first().click();
  await expect(page.getByText(/^Income ·/).first()).toBeVisible();
});

test('accounts can be renamed (no "permission denied")', async ({ page }) => {
  await login(page);
  await page.goto('/#/accounts');
  const name = `E2E acct ${Date.now().toString(36)}`;
  await page.getByRole('button', { name: 'Add account' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(`${name} renamed`);
  await page.getByRole('dialog').getByLabel('Type').selectOption({ label: 'Wallet' });
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: new RegExp(`${name} renamed`) })).toContainText('Wallet');
  // Archive so test accounts don't pile up.
  await page.getByRole('button', { name: new RegExp(`${name} renamed`) }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click();
});

test('manual expense entry appears in transactions', async ({ page }) => {
  await login(page);
  const name = `E2E Cafe ${Date.now()}`;
  await page.getByRole('group', { name: 'Add a transaction' }).getByRole('button', { name: 'Expense' }).click();
  await page.getByLabel('Amount').fill('123.45');
  await page.getByLabel('Merchant name').fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.goto('/#/transactions');
  await expect(page.getByText(name)).toBeVisible();
});

test('logout clears financial data from the page', async ({ page }) => {
  await login(page);
  await page.goto('/#/settings');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Top merchants' })).toHaveCount(0);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ft-auth')));
  expect(keys).toEqual([]);
});

test('cached data is not refetched on tab switches or browser focus', async ({ page }) => {
  await login(page);
  const nav = (name: string) => page.getByRole('navigation').getByRole('link', { name: new RegExp(`^${name}`) }).click();
  // Warm the caches once: let Home's queries (which wait for the profile) finish first.
  await page.waitForLoadState('networkidle');
  await nav('Transactions');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await page.waitForLoadState('networkidle');

  const calls: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).port === '54321' && r.method() !== 'OPTIONS') calls.push(`${r.url()} ${r.postData() ?? ''}`); });
  await nav('Home');
  await expect(page.getByRole('heading', { name: 'Top merchants' })).toBeVisible();
  await nav('Transactions');
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForLoadState('networkidle');
  expect(calls).toEqual([]);
});

test('typing in the new-transaction drawer keeps focus in the field', async ({ page }) => {
  await login(page);
  await page.getByRole('group', { name: 'Add a transaction' }).getByRole('button', { name: 'Expense' }).click();
  const amount = page.getByLabel('Amount');
  await expect(amount).toBeFocused(); // autofocus is respected, not stolen by Close
  await amount.pressSequentially('123.45');
  await expect(amount).toHaveValue('123.45');
  await expect(amount).toBeFocused();

  const name = page.getByLabel('Merchant name');
  await name.click();
  await name.pressSequentially('Corner bakery');
  await expect(name).toHaveValue('Corner bakery');
  await expect(name).toBeFocused();

  const notes = page.getByLabel('Notes');
  await notes.click();
  await notes.pressSequentially('typed one key at a time');
  await expect(notes).toHaveValue('typed one key at a time');

  // Escape still closes (asks to discard because the form is dirty).
  page.once('dialog', (d) => d.accept());
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('budget drawer field keeps focus while typing (month picker must not cover the page)', async ({ page }) => {
  await login(page);
  await page.goto('/#/budgets');
  await page.getByRole('button', { name: 'Add budget' }).click();
  const amt = page.getByLabel(/Amount for/);
  await amt.click();
  await amt.pressSequentially('2500');
  await expect(amt).toHaveValue('2500');
  await expect(amt).toBeFocused();
});

/** A second, independent login (another person's phone). */
async function asUser(browser: import('@playwright/test').Browser, email: string) {
  // Same device/baseURL as the test project; browser launch options don't apply to a context.
  const { channel: _c, browserName: _b, defaultBrowserType: _d, ...use } = test.info().project.use as Record<string, unknown>;
  const ctx = await browser.newContext(use);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await login(page, email);
  return { page, close: () => ctx.close() };
}

async function addFriend(page: import('@playwright/test').Page, email: string) {
  await page.getByRole('navigation').getByRole('link', { name: /^Friends/ }).click();
  await page.getByRole('button', { name: 'Friend', exact: true }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Their account email').fill(email);
  await d.getByRole('button', { name: 'Add friend' }).click();
  await expect(page.getByRole('button', { name: new RegExp(email.replace('.', '\\.')) })).toBeVisible();
}

test('friends: only registered accounts can be added', async ({ page }) => {
  await login(page);
  await page.getByRole('navigation').getByRole('link', { name: /^Friends/ }).click();
  await page.getByRole('button', { name: 'Friend', exact: true }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Their account email').fill(`nobody-${Date.now()}@example.test`);
  await d.getByRole('button', { name: 'Add friend' }).click();
  await expect(d.getByRole('alert')).toContainText('No account uses that email');
});

test('friends: a split expense shows up in the friend\'s own login', async ({ page, browser }) => {
  page.on('dialog', (d) => d.accept());
  await login(page);
  await addFriend(page, 'other@example.test');
  const merchant = `Split dinner ${Date.now().toString(36)}`;

  // Owner: create an expense and split it equally with Other.
  await page.getByRole('navigation').getByRole('link', { name: /^Home/ }).click();
  await page.getByRole('group', { name: 'Add a transaction' }).getByRole('button', { name: 'Expense' }).click();
  await page.getByLabel('Amount').fill('600');
  await page.getByLabel('Merchant name').fill(merchant);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('navigation').getByRole('link', { name: /^Transactions/ }).click();
  await page.getByRole('button', { name: new RegExp(merchant) }).click();
  await page.getByRole('button', { name: 'Split with friends' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Other', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('Others owe you');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Only your share counts as spending')).toBeVisible();

  // Other: sees their share in their own transactions and in the activity with Owner.
  const other = await asUser(browser, 'other@example.test');
  await other.page.getByRole('navigation').getByRole('link', { name: /^Transactions/ }).click();
  const share = other.page.getByRole('button', { name: new RegExp(merchant) });
  await expect(share).toContainText('Your share');
  await expect(share).toContainText('300.00');
  await share.click();
  await expect(other.page.getByText('This transaction is your share')).toBeVisible();
  await expect(other.page.getByLabel(/^Amount/)).toBeDisabled();

  await other.page.getByRole('navigation').getByRole('link', { name: /^Friends/ }).click();
  await other.page.getByRole('button', { name: /owner@example\.test/ }).click();
  const item = other.page.getByRole('button', { name: new RegExp(merchant) });
  await expect(item).toContainText('you borrowed');
  // Any participant can delete it; it disappears for both.
  await item.click();
  await other.page.getByRole('dialog').getByRole('button', { name: 'Delete expense' }).click();
  await expect(other.page.getByRole('button', { name: new RegExp(merchant) })).toHaveCount(0);
  await other.close();

  await page.reload();
  await expect(page.getByText('Only your share counts as spending')).toHaveCount(0);
});

test('groups: shared with every member, with suggested payments', async ({ page, browser }) => {
  await login(page);
  await addFriend(page, 'other@example.test');
  await addFriend(page, 'third@example.test');
  const g = `Trip ${Date.now().toString(36)}`;

  await page.getByRole('tab', { name: 'Groups' }).click();
  await page.getByRole('button', { name: 'Start a new group' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Group name').fill(g);
  const members = form.getByRole('group', { name: 'Members' });
  await members.getByRole('button', { name: 'Other', exact: true }).click();
  await members.getByRole('button', { name: 'Third', exact: true }).click();
  await form.getByRole('button', { name: 'Create group' }).click();
  await expect(page.getByText(g, { exact: true })).toBeVisible();

  // You paid ₹900, split equally between all three.
  await page.getByRole('button', { name: 'Expense', exact: true }).click();
  let d = page.getByRole('dialog');
  await d.getByLabel('Description').fill('Hotel');
  await d.getByLabel(/^Amount/).fill('900');
  await expect(d.getByRole('button', { name: 'Third', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(d.getByRole('status')).toContainText('Others owe you');
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('you lent')).toBeVisible();

  // Third paid ₹200 for Other only: doesn't involve you.
  await page.getByRole('button', { name: 'Expense', exact: true }).click();
  d = page.getByRole('dialog');
  await d.getByLabel('Description').fill('Snacks');
  await d.getByLabel(/^Amount/).fill('200');
  await d.getByLabel('Paid by').selectOption({ label: 'Third' });
  await d.getByRole('button', { name: 'You', exact: true }).click();   // deselect you
  await d.getByRole('button', { name: 'Third', exact: true }).click(); // deselect Third: Other owes it all
  await expect(d.getByRole('status')).toContainText('doesn’t involve you');
  await d.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('not involved')).toBeVisible();

  // Nets: you +600, Other −500, Third −100 → 2 suggested payments to you.
  await expect(page.getByText('You get back', { exact: true })).toBeVisible();
  // Balances and suggested payments live behind their own buttons.
  await page.getByRole('button', { name: /^Balances/ }).click();
  await expect(page.getByRole('dialog', { name: 'Balances' })).toContainText('owes');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: /^Settle up/ }).click();
  const recordButtons = page.getByRole('dialog').getByRole('button', { name: 'Record', exact: true });
  await expect(recordButtons).toHaveCount(2);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  // Third sees the same group in their own login.
  const third = await asUser(browser, 'third@example.test');
  await third.page.getByRole('navigation').getByRole('link', { name: /^Friends/ }).click();
  await third.page.getByRole('tab', { name: 'Groups' }).click();
  await third.page.getByRole('button', { name: new RegExp(g) }).click();
  await expect(third.page.getByText('Hotel')).toBeVisible();
  await expect(third.page.getByText('Snacks')).toBeVisible();
  await third.page.getByRole('button', { name: /^Settle up/ }).click();
  await expect(third.page.getByRole('dialog').getByRole('button', { name: 'Record', exact: true })).toHaveCount(2);
  await third.close();

  await page.getByRole('button', { name: /^Settle up/ }).click();
  await recordButtons.first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('button', { name: /^Settle up/ })).toContainText('1 suggested payment');
});
