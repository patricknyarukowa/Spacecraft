import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { PASSWORD, newAccount, passphrase, signIn, signInAsAdmin } from './support/accounts';
import { expect, open, test } from './support/fixtures';
import { emailLink, pathOf } from './support/mailpit';
import { glb, png } from './support/test-files';

/** The row for one account in the admin users table, found through the search box. */
async function findUser(page: Page, email: string) {
  await open(page, '/admin/users');
  await page.getByLabel('Search by name or email').fill(email);
  const row = page.locator(`tr[data-user="${email}"]`);
  await expect(row).toBeVisible();
  return row;
}

async function confirmDialog(page: Page, button: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Data tables mark themselves aria-busy while a request is in flight; wait until none is. */
async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const failures = results.violations.flatMap((v) =>
    v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? ''}`),
  );
  expect(failures).toEqual([]);
}

test.describe('Phase 3 admin console', () => {
  test('ordinary users never see the admin console', async ({ page }) => {
    const email = await newAccount(page);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/app\/projects$/);
    const banner = page.getByRole('banner');
    await expect(banner.getByRole('link', { name: 'Admin' })).toHaveCount(0);

    await open(page, '/admin/users');
    await expect(page).not.toHaveURL(/\/admin/);
  });

  test('deactivate and activate an account @desktop-only', async ({ browser, page }) => {
    // Two accounts and several sign-ins, each a deliberately slow password hash: allow for a busy machine.
    test.slow();
    const email = await newAccount(page, 'Grace Hopper');
    await signInAsAdmin(page);
    await expect(page.getByRole('banner').getByRole('link', { name: 'Admin' })).toBeVisible();

    const row = await findUser(page, email);
    await row.getByRole('button', { name: 'Deactivate' }).click();
    await confirmDialog(page, 'Deactivate');
    await expect(page.getByText(`${email} has been deactivated`)).toBeVisible();
    await expect(row.getByText('Deactivated')).toBeVisible();

    const userContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const userPage = await userContext.newPage();
    await signIn(userPage, email);
    await expect(userPage.getByRole('alert')).toHaveText(/deactivated/i);
    await expect(userPage).toHaveURL(/\/auth\/login/);

    await row.getByRole('button', { name: 'Activate' }).click();
    await confirmDialog(page, 'Activate');
    await expect(row.getByText('Active', { exact: true })).toBeVisible();

    await signIn(userPage, email);
    await expect(userPage).toHaveURL(/\/app\/projects$/);
    await userContext.close();

    // Both actions are in the audit trail for that account.
    await row.getByRole('link', { name: 'Activity' }).click();
    await expect(page).toHaveURL(/\/admin\/audit-log\?targetId=/);
    await expect(page.getByRole('cell', { name: /Admin\.User\.Deactivate/ })).toBeVisible();
    await expect(page.getByRole('cell', { name: /Admin\.User\.Activate$/ })).toBeVisible();
  });

  test('a temporary password forces a change at next sign-in @desktop-only', async ({ browser, page }) => {
    // Two accounts and several sign-ins, each a deliberately slow password hash: allow for a busy machine.
    test.slow();
    const email = await newAccount(page, 'Katherine Johnson');
    await signInAsAdmin(page);

    const row = await findUser(page, email);
    await row.getByRole('button', { name: 'Set temporary password' }).click();
    const dialog = page.getByRole('dialog', { name: 'Set a temporary password' });
    const temporary = await dialog.getByLabel('Temporary password').inputValue();
    expect(temporary).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){4}$/);
    await dialog.getByRole('button', { name: 'Set password' }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByText('Must change password')).toBeVisible();
    await expect(page.getByText(temporary)).toHaveCount(0);

    const userContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const userPage = await userContext.newPage();
    await signIn(userPage, email, PASSWORD);
    await expect(userPage.getByRole('alert')).toHaveText(/The email or password is incorrect/);

    await signIn(userPage, email, temporary);
    await expect(userPage.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
    const fresh = passphrase();
    await userPage.getByLabel('New password', { exact: true }).fill(fresh);
    await userPage.getByLabel('Confirm new password').fill(fresh);
    await userPage.getByRole('button', { name: 'Save new password' }).click();
    await expect(userPage).toHaveURL(/\/app\/projects$/);
    await userContext.close();
  });

  test('a reset email lets the user choose a new password @desktop-only', async ({ browser, page }) => {
    // Two accounts and several sign-ins, each a deliberately slow password hash: allow for a busy machine.
    test.slow();
    const email = await newAccount(page, 'Hedy Lamarr');
    await signInAsAdmin(page);

    const row = await findUser(page, email);
    await row.getByRole('button', { name: 'Send reset email' }).click();
    await confirmDialog(page, 'Send email');
    await expect(page.getByText(`A password reset email is on its way to ${email}.`)).toBeVisible();

    const userContext = await browser.newContext({ ignoreHTTPSErrors: true });
    const userPage = await userContext.newPage();
    await open(userPage, pathOf(await emailLink(email, 'Reset')));
    const fresh = passphrase();
    await userPage.getByLabel('New password', { exact: true }).fill(fresh);
    await userPage.getByLabel('Confirm new password').fill(fresh);
    await userPage.getByRole('button', { name: 'Set new password' }).click();
    // Wait for the reset to land before navigating, or the in-flight request is aborted.
    await expect(userPage.getByText('Your password has been changed.')).toBeVisible();
    await signIn(userPage, email, fresh);
    await expect(userPage).toHaveURL(/\/app\/projects$/);
    await userContext.close();
  });

  test('catalogue items take a model and a thumbnail, and can be retired @desktop-only', async ({ page }) => {
    await signInAsAdmin(page);
    await open(page, '/admin/catalogue');
    await page.getByRole('link', { name: 'New item' }).click();
    await expect(page.getByRole('heading', { name: 'New catalogue item', level: 1 })).toBeVisible();

    const name = `E2E armchair ${Date.now()}`;
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Width', { exact: true }).fill('800');
    await page.getByLabel('Depth', { exact: true }).fill('850');
    await page.getByLabel('Height', { exact: true }).fill('900');
    await page.getByRole('button', { name: 'Create item' }).click();
    await expect(page.getByText('Item created. Now upload its model and thumbnail.')).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/catalogue\/[0-9a-f-]{36}$/);

    await page
      .getByLabel('Upload a model')
      .setInputFiles({ name: 'armchair.glb', mimeType: 'model/gltf-binary', buffer: glb() });
    await expect(page.getByText('Model uploaded.')).toBeVisible();

    // Not a model: rejected by the server's inspector, with its reason shown.
    await page
      .getByLabel('Upload a model')
      .setInputFiles({ name: 'fake.glb', mimeType: 'model/gltf-binary', buffer: png() });
    await expect(page.locator('.sc-field__error')).toBeVisible();

    await page
      .getByLabel('Upload a thumbnail')
      .setInputFiles({ name: 'thumb.png', mimeType: 'image/png', buffer: png() });
    await expect(page.getByText('Thumbnail updated.')).toBeVisible();
    const thumbnail = page.getByRole('img', { name: `Thumbnail of ${name}` });
    await expect(thumbnail).toHaveAttribute('src', /^\/media\/catalogue\/.+\/thumb-[0-9a-f]{32}\.webp$/);
    await expect
      .poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Retire item…' }).click();
    await confirmDialog(page, 'Retire');
    await expect(page.getByText('Item retired.')).toBeVisible();

    await open(page, '/admin/catalogue');
    await page.getByLabel('Search by name').fill(name);
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row.getByText('Retired')).toBeVisible();
  });

  test('room templates: built-ins are read-only, new ones are drawn from parameters @desktop-only', async ({
    page,
  }) => {
    await signInAsAdmin(page);
    await open(page, '/admin/templates');
    for (const builtIn of ['Rectangle', 'L-shape', 'Standard bedroom', 'Galley kitchen']) {
      await expect(page.getByRole('link', { name: builtIn, exact: true })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Standard bedroom', exact: true }).click();
    await expect(page.getByText('Built-in templates cannot be changed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);

    await open(page, '/admin/templates/new');
    await expect(page.getByRole('heading', { name: 'New room template', level: 1 })).toBeVisible();
    const name = `E2E studio ${Date.now()}`;
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('L-shape').check();
    await page.getByLabel('Width (mm)', { exact: true }).fill('6000');
    await page.getByLabel('Depth (mm)', { exact: true }).fill('5000');
    await page.getByRole('button', { name: 'Add door' }).click();
    await expect(page.getByRole('img', { name: /Plan of .*6\.00 m by 5\.00 m/ })).toBeVisible();
    await page.getByRole('button', { name: 'Create template' }).click();
    await expect(page.getByText('Template created.')).toBeVisible();

    await open(page, '/admin/templates');
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  });

  for (const path of ['/admin/users', '/admin/audit-log', '/admin/catalogue/new', '/admin/templates/new']) {
    test(`${path} has no detectable WCAG 2.2 AA violations @desktop-only`, async ({ page }) => {
      await signInAsAdmin(page);
      await open(page, path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await settled(page);
      await expectNoAxeViolations(page);
    });
  }

  test('the admin console works on a phone', async ({ page }) => {
    await signInAsAdmin(page);
    for (const [path, heading] of [
      ['/admin/users', 'Users'],
      ['/admin/audit-log', 'Audit log'],
      ['/admin/catalogue', 'Catalogue'],
    ]) {
      await open(page, path);
      await expect(page.getByRole('navigation', { name: 'Admin console' })).toBeVisible();
      await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
      await settled(page);
      // Wide tables scroll inside their own region; the page itself never scrolls sideways.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} overflows the viewport`).toBeLessThanOrEqual(1);
    }
  });
});
