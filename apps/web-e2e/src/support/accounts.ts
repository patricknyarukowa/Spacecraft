import type { Page } from '@playwright/test';
import { E2E_ADMIN } from './e2e-admin';
import { expect, open } from './fixtures';
import { emailLink, pathOf } from './mailpit';

/** Random per run: well-known phrases are rejected by the real breached-password check. */
export function passphrase(): string {
  return `quiet maple ${Math.random().toString(36).slice(2, 10)} lantern`;
}

export const PASSWORD = passphrase();

export function uniqueEmail(): string {
  return `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

export async function register(
  page: Page,
  email: string,
  password = PASSWORD,
  name = 'Ada Lovelace',
): Promise<void> {
  await open(page, '/auth/register');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('I have read the privacy notice').check();
  await page.getByRole('button', { name: 'Create account' }).click();
  // Registration checks the password against Have I Been Pwned over the network, which can take a few seconds
  // when many workers register at once.
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
}

export async function confirm(page: Page, email: string): Promise<void> {
  const link = await emailLink(email, 'Confirm');
  expect(link).toContain('/auth/confirm#');
  await open(page, pathOf(link));
  await expect(page.getByText('Your email address is confirmed.')).toBeVisible();
  // The token left the address bar as soon as the page read it.
  await expect.poll(() => new URL(page.url()).hash, { message: 'token removed from the URL' }).toBe('');
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await open(page, '/auth/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function newAccount(page: Page, name?: string): Promise<string> {
  const email = uniqueEmail();
  await register(page, email, PASSWORD, name);
  await confirm(page, email);
  return email;
}

/** Signs in as the seeded admin, whose first-sign-in password change ran in the setup project. */
export async function signInAsAdmin(page: Page): Promise<void> {
  await signIn(page, E2E_ADMIN.email, E2E_ADMIN.newPassword);
  await expect(page).toHaveURL(/\/app\/projects$/);
}
