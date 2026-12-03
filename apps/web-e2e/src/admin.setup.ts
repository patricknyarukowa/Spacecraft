import type { Page } from '@playwright/test';
import { signIn } from './support/accounts';
import { expectNoAxeViolations } from './support/axe';
import { E2E_ADMIN } from './support/e2e-admin';
import { expect, open, test as setup } from './support/fixtures';
import { totp } from './support/totp';

/**
 * Runs once per run, before the desktop and mobile projects (playwright.config.mts). The seeded admin must replace
 * the configured password at first sign-in; afterwards every spec signs in with E2E_ADMIN.newPassword. Doing this
 * in one place keeps parallel workers from racing to change the same password.
 */
// The Nx preset runs tests fully parallel; these depend on each other (the second needs the new password).
setup.describe.configure({ mode: 'serial' });

setup('the seeded admin must choose a new password at first sign-in', async ({ page }) => {
  await signIn(page, E2E_ADMIN.email, E2E_ADMIN.password);
  await expect(page.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
  await expect(page.getByLabel('Current password')).toHaveCount(0);

  // The scoped token is good for nothing else.
  await open(page, '/app/projects');
  await expect(page).toHaveURL(/\/auth\/login/);

  await signIn(page, E2E_ADMIN.email, E2E_ADMIN.password);
  await page.getByLabel('New password', { exact: true }).fill(E2E_ADMIN.newPassword);
  await page.getByLabel('Confirm new password').fill(E2E_ADMIN.newPassword);
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page).toHaveURL(/\/app\/projects$/);
  await expect(page.getByText('Your password has been changed.')).toBeVisible();

  // The seeded admin predates privacy notice version 2, like any account from before it changed: asked once.
  const update = page.getByRole('region', { name: "We've updated our privacy notice" });
  await expect(update).toBeVisible();
  await expect(update.getByRole('link', { name: 'Read the notice' })).toHaveAttribute('href', '/privacy');
  await update.getByRole('button', { name: "I've read it" }).click();
  await expect(update).toBeHidden();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(update).toHaveCount(0);
});

/**
 * Two-step verification (ADR-105) on the same admin, here rather than in a spec: turning it on ends every
 * session, which would sign parallel admin specs out. This step turns it off again before they start.
 */
setup(
  'the admin can turn on two-step verification, sign in with codes, and turn it off',
  async ({ page }) => {
    await signIn(page, E2E_ADMIN.email, E2E_ADMIN.newPassword);
    await expect(page).toHaveURL(/\/app\/projects$/);
    await open(page, '/app/account');
    const section = page.getByRole('region', { name: 'Two-step verification' });
    await section.getByRole('button', { name: 'Set up two-step verification' }).click();

    await expect(section.getByRole('img', { name: /QR code/ })).toBeVisible();
    const key = (await section.getByTestId('two-factor-key').textContent()) ?? '';
    expect(key).toMatch(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/);
    await expectNoAxeViolations(page);
    await section.getByLabel('Six-digit code').fill(totp(key));
    await section.getByRole('button', { name: 'Turn on' }).click();

    const items = section.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
    await expect(items).toHaveCount(10); // allTextContents() doesn't wait
    const codes = await items.allTextContents();
    await section.getByRole('button', { name: "I've saved them" }).click();
    await expect(section.getByText('You have 10 recovery codes left.')).toBeVisible();

    // Sign-in now asks for a code. The next step's code is inside the allowed drift and newer than the one used.
    await signOut(page);
    await signIn(page, E2E_ADMIN.email, E2E_ADMIN.newPassword);
    await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByLabel('Six-digit code').fill('000000');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText("That code didn't work.")).toBeVisible();
    await page.getByLabel('Six-digit code').fill(totp(key, 1));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/app\/projects$/);

    // A recovery code works once.
    await signOut(page);
    await signIn(page, E2E_ADMIN.email, E2E_ADMIN.newPassword);
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('Recovery code').fill(codes[0].toLowerCase());
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/app\/projects$/);

    // Turned off with the password and a second recovery code, so the other specs sign in with the password alone.
    await open(page, '/app/account');
    await section.getByRole('button', { name: 'Turn off…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Turn off two-step verification?' });
    await dialog.getByLabel('Password', { exact: true }).fill(E2E_ADMIN.newPassword);
    await dialog.getByLabel('Code or recovery code').fill(codes[1]);
    await dialog.getByRole('button', { name: 'Turn off' }).click();
    await expect(section.getByText('Two-step verification is off.')).toBeVisible();
  },
);

/** Waits for the sign-out to finish: navigating away mid-request would keep the session. */
async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('You have been signed out.')).toBeVisible();
}
