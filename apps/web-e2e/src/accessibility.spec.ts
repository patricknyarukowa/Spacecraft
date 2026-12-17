import type { Locator, Page } from '@playwright/test';
import { PASSWORD, newAccount, signIn, signInAsAdmin } from './support/accounts';
import { expectNoAxeViolations } from './support/axe';
import { expect, open, test } from './support/fixtures';

/**
 * Phase 8 accessibility pass (WCAG 2.2 AA, CLAUDE.md section 8). Every non-3D page and the main dialogs, at both
 * viewports (the desktop and mobile projects), with the axe rules that can be checked automatically. The 3D pages
 * (planner, compare, room plan) have their own axe checks in the serial WebGL specs; manual checks are listed in
 * docs/ACCESSIBILITY.md.
 */

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

async function expectPageAccessible(page: Page, path: string): Promise<void> {
  await open(page, path);
  await settled(page);
  await expectNoAxeViolations(page);
}

/** The focused element shows a focus indicator: an outline or the design system's focus ring (a box shadow). */
async function expectVisibleFocus(locator: Locator): Promise<void> {
  await expect(locator).toBeFocused();
  const indicator = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      outline: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
      shadow: style.boxShadow !== 'none',
    };
  });
  expect(indicator.outline || indicator.shadow, 'focused element has a visible focus indicator').toBe(true);
}

/** Presses Tab until the target has focus, as a keyboard user would, then checks the focus is visible. */
async function tabTo(page: Page, target: Locator, maxPresses = 30): Promise<void> {
  for (let i = 0; i < maxPresses; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expectVisibleFocus(target);
}

test.describe('Phase 8 accessibility sweep', () => {
  // Several pages, each with a full axe run, in one test.
  test.beforeEach(() => test.slow());

  test('public and sign-in pages', async ({ page }) => {
    for (const path of [
      '/',
      '/privacy',
      '/auth/login',
      '/auth/register',
      '/auth/forgot',
      '/auth/check-email',
      '/auth/reset',
      '/auth/confirm',
      '/no-such-page',
    ]) {
      await test.step(path, () => expectPageAccessible(page, path));
    }
  });

  test('a signed-in user’s pages and dialogs', async ({ page }) => {
    const email = await newAccount(page);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/app\/projects$/);
    await settled(page);
    await expectNoAxeViolations(page);

    await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();

    await page
      .getByRole('dialog', { name: 'New project' })
      .getByRole('button', { name: /Start from scratch/ })
      .click();
    const create = page.getByRole('dialog', { name: 'New project' });
    await expectNoAxeViolations(page);
    await create.getByLabel('Name').fill('Accessible house');
    await create.getByLabel('A house').check();
    await create.getByRole('button', { name: 'Create project' }).click();
    await settled(page);
    await expectNoAxeViolations(page);

    await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();

    await page
      .getByRole('dialog', { name: 'Add room' })
      .getByRole('button', { name: /Start from scratch/ })
      .click();
    const addRoom = page.getByRole('dialog', { name: 'Add room' });
    await addRoom.getByLabel('Name').fill('Study');
    await addRoom.getByRole('button', { name: 'Add room' }).click();
    await page.getByRole('link', { name: 'Study' }).click();
    await settled(page);
    await expectNoAxeViolations(page);

    await expectPageAccessible(page, '/app/account');
    await page.getByRole('button', { name: 'Delete my account…' }).click();
    await expect(page.getByRole('dialog', { name: 'Delete your account?' })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Delete your account?' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Delete my account…' })).toBeFocused();

    await expectPageAccessible(page, '/auth/change-password');
  });

  test('the admin console', async ({ page }) => {
    await signInAsAdmin(page);
    for (const path of [
      '/app/account',
      '/admin/users',
      '/admin/audit-log',
      '/admin/catalogue',
      '/admin/catalogue/new',
      '/admin/templates',
      '/admin/templates/new',
    ]) {
      await test.step(path, () => expectPageAccessible(page, path));
    }
  });
});

test.describe('Phase 8 keyboard-only use', () => {
  test('skip link, sign-in and creating a project without a pointer', async ({ page }) => {
    const email = await newAccount(page);
    await open(page, '/auth/login');
    await settled(page);

    // The first Tab reaches the skip link, which moves focus past the header and stays on this page.
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expectVisibleFocus(skip);
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
    await expect(page).toHaveURL(/\/auth\/login$/);

    // Sign in by keyboard: the next Tab from the main content lands on the form, and Enter submits.
    const emailField = page.getByLabel('Email');
    await tabTo(page, emailField, 10);
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Password', { exact: true })).toBeFocused();
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/projects$/);
    await settled(page);

    // Reach "New project" with Tab, open it with Enter, and create a project with the keyboard alone.
    const newProject = page.locator('.page__header').getByRole('button', { name: 'New project' });
    await tabTo(page, newProject);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await expect(dialog).toBeVisible();
    // The dialog opens on the three ways to start, with the first one focused.
    const scratch = dialog.getByRole('button', { name: /Start from scratch/ });
    await expect(scratch).toBeFocused();

    // Escape closes the dialog and returns focus to the button that opened it.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(newProject).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(scratch).toBeFocused();
    // Choosing moves focus on to the form, not back to the page.
    await page.keyboard.press('Enter');
    await expect(dialog.getByLabel('Name')).toBeFocused();
    await page.keyboard.type('Keyboard flat');
    await page.keyboard.press('Enter');
    // Writes take a few seconds while every worker runs axe in parallel; the default 5 s is too tight here.
    await expect(page.getByRole('heading', { level: 1, name: 'Keyboard flat' })).toBeVisible({
      timeout: 15_000,
    });
  });
});
