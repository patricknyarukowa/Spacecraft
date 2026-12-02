import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { E2E_ADMIN } from './support/e2e-admin';
import { expect, open, test } from './support/fixtures';
import { emailLink, pathOf } from './support/mailpit';

/** Random per run: well-known phrases are rejected by the real breached-password check. */
function passphrase(): string {
  return `quiet maple ${Math.random().toString(36).slice(2, 10)} lantern`;
}

const PASSWORD = passphrase();

function uniqueEmail(): string {
  return `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

async function register(page: Page, email: string, password = PASSWORD): Promise<void> {
  await open(page, '/auth/register');
  await page.getByLabel('Your name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('I have read the privacy notice').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
}

async function confirm(page: Page, email: string): Promise<void> {
  const link = await emailLink(email, 'Confirm');
  expect(link).toContain('/auth/confirm#');
  await open(page, pathOf(link));
  await expect(page.getByText('Your email address is confirmed.')).toBeVisible();
  // The token left the address bar as soon as the page read it.
  await expect.poll(() => new URL(page.url()).hash, { message: 'token removed from the URL' }).toBe('');
}

async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await open(page, '/auth/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function newAccount(page: Page): Promise<string> {
  const email = uniqueEmail();
  await register(page, email);
  await confirm(page, email);
  return email;
}

test.describe('Phase 2 auth', () => {
  test('register, confirm, sign in, survive a reload, sign out', async ({ page, context }) => {
    const email = uniqueEmail();
    await register(page, email);
    await expect(page.getByText(email)).toBeVisible();

    await signIn(page, email);
    await expect(page.getByText('Please confirm your email address first.')).toBeVisible();

    await confirm(page, email);
    await page.getByRole('link', { name: 'Sign in' }).last().click();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/app\/projects$/);
    await expect(page.getByRole('heading', { name: 'Hello, Ada' })).toBeVisible();

    // The refresh token is an HttpOnly, Secure, SameSite=Strict cookie scoped to the auth endpoints.
    const cookies = await context.cookies();
    const refresh = cookies.find((c) => c.name === '__Secure-sc_rt');
    expect(refresh).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/api/v1/auth' });
    // Nothing auth-related is kept in web storage (asserting emptiness, not using it).
    const stored = await page.evaluate(
      // eslint-disable-next-line no-restricted-globals
      () => Object.keys(localStorage).length + Object.keys(sessionStorage).length,
    );
    expect(stored).toBe(0);

    // A reload loses the in-memory access token; the silent refresh restores the session.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Hello, Ada' })).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('You have been signed out.')).toBeVisible();
    await open(page, '/app/projects');
    await expect(page).toHaveURL(/\/auth\/login\?returnUrl=%2Fapp%2Fprojects/);
  });

  test('wrong credentials get one generic message', async ({ page }) => {
    const email = await newAccount(page);

    await signIn(page, email, 'not the right password');
    await expect(page.getByRole('alert')).toHaveText(/The email or password is incorrect/);
    await signIn(page, uniqueEmail(), 'not the right password');
    await expect(page.getByRole('alert')).toHaveText(/The email or password is incorrect/);
  });

  test('a protected deep link returns there after sign-in', async ({ page }) => {
    const email = await newAccount(page);

    await open(page, '/app/account');
    await expect(page).toHaveURL(/returnUrl=%2Fapp%2Faccount/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  });

  test('forgot and reset password', async ({ page }) => {
    const email = await newAccount(page);
    const newPassword = passphrase();

    await open(page, '/auth/forgot');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'we have sent a link' })).toBeVisible();

    const link = await emailLink(email, 'Reset');
    await open(page, pathOf(link));
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash, { message: 'token removed from the URL' }).toBe('');
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Set new password' }).click();
    await expect(page.getByText('Your password has been changed.')).toBeVisible();

    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/app\/projects$/);
  });

  test('delete account erases access', async ({ page }) => {
    const email = await newAccount(page);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/app\/projects$/);

    await open(page, '/app/account');
    await page.getByRole('button', { name: 'Delete my account…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
    await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();
    await expect(page.getByText('Your account and all its data have been deleted.')).toBeVisible();

    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText(/The email or password is incorrect/);
  });

  test('the seeded admin must choose a new password at first sign-in @desktop-only', async ({ page }) => {
    await signIn(page, E2E_ADMIN.email, E2E_ADMIN.password);
    await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
    await expect(page.getByLabel('Current password')).toHaveCount(0);

    // The scoped token is good for nothing else.
    await open(page, '/app/projects');
    await expect(page).toHaveURL(/\/auth\/login/);

    await signIn(page, E2E_ADMIN.email, E2E_ADMIN.password);
    const fresh = passphrase();
    await page.getByLabel('New password', { exact: true }).fill(fresh);
    await page.getByLabel('Confirm new password').fill(fresh);
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page).toHaveURL(/\/app\/projects$/);
    await expect(page.getByText('Your password has been changed.')).toBeVisible();
  });

  for (const path of ['/auth/login', '/auth/register', '/auth/forgot']) {
    test(`${path} has no detectable WCAG 2.2 AA violations`, async ({ page }) => {
      await open(page, path);
      await page.getByRole('button', { name: /Sign in|Create account|Send reset link/ }).click();
      await expect(page.locator('.sc-field__error').first()).toBeVisible();

      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const failures = results.violations.flatMap((v) =>
        v.nodes.map(
          (n) => `${v.id} @ ${n.target.join(' ')}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? ''}`,
        ),
      );
      expect(failures).toEqual([]);
    });
  }
});
