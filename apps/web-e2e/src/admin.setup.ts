import { signIn } from './support/accounts';
import { E2E_ADMIN } from './support/e2e-admin';
import { expect, open, test as setup } from './support/fixtures';

/**
 * Runs once per run, before the desktop and mobile projects (playwright.config.mts). The seeded admin must replace
 * the configured password at first sign-in; afterwards every spec signs in with E2E_ADMIN.newPassword. Doing this
 * in one place keeps parallel workers from racing to change the same password.
 */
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
