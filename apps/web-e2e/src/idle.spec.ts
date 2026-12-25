import type { Page } from '@playwright/test';
import { newAccount, PASSWORD, signIn } from './support/accounts';
import { expectNoAxeViolations } from './support/axe';
import { expect, open, test } from './support/fixtures';

/** The clock is the browser's own, moved by Playwright: the app has no test switch. */
async function signedIn(page: Page): Promise<string> {
  const email = await newAccount(page);
  await page.clock.install();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  return email;
}

const warning = (page: Page) => page.getByRole('alertdialog', { name: 'Are you still there?' });

test.describe('Idle sign-out', () => {
  test('warns, can be put off, then signs out for good and returns to the same page', async ({ page }) => {
    const email = await signedIn(page);
    await open(page, '/app/account');
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();

    await page.clock.fastForward('09:05');
    await expect(warning(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
    await expectNoAxeViolations(page);
    await page.mouse.move(40, 40);
    await page.mouse.move(80, 90);
    await expect(warning(page)).toBeVisible();
    await page.getByRole('button', { name: 'Stay signed in' }).click();
    await expect(warning(page)).toBeHidden();

    const revoked = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/logout'));
    await page.clock.fastForward('10:01');
    expect((await revoked).status()).toBe(204);
    await expect(page.getByText('You were signed out after 10 minutes without activity.')).toBeVisible();
    await expect(page).toHaveURL(/\/auth\/login\?reason=idle&returnUrl=%2Fapp%2Faccount$/);

    // The session is gone on the server too: a protected page asks for sign-in again.
    await open(page, '/app/account');
    await expect(page).toHaveURL(/\/auth\/login\?returnUrl=%2Fapp%2Faccount/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  });

  test('two tabs sign out together', async ({ page, context }) => {
    await signedIn(page);
    const second = await context.newPage();
    await second.clock.install();
    await open(second, '/app/projects');
    await expect(second.getByRole('heading', { name: 'Hello, Ada' })).toBeVisible();

    await page.clock.fastForward('09:05');
    await expect(warning(page)).toBeVisible();
    await page.getByRole('button', { name: 'Sign out now' }).click();

    await expect(page.getByText('You have been signed out.')).toBeVisible();
    await expect(second.getByText('You have been signed out.')).toBeVisible();
  });
});
