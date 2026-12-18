import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expectNoAxeViolations } from './support/axe';
import { expect, test } from './support/fixtures';
import { png } from './support/test-files';

/** Phase 13 (PLAN §19): the room wizard and tracing a floor plan, against the real API. */

async function signedInUser(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.getByRole('banner').waitFor();
}

async function startWith(page: Page, choice: RegExp): Promise<void> {
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('dialog', { name: 'New project' })).toBeVisible();
  await scan(page);
  await page.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: choice }).click();
}

/** Axe on the page as it stands, and on the phone project a 360 px wide screen with nothing sideways. */
async function scan(page: Page): Promise<void> {
  await expectNoAxeViolations(page);
  if (test.info().project.name.startsWith('mobile')) {
    const before = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 780 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    if (before) await page.setViewportSize(before);
  }
}

/**
 * Clicks a point of the plan given in image pixels (the plan is shown whole and unturned). On the phone project it
 * taps instead, which goes through the magnifier: the corner is placed where the finger lifts.
 */
async function clickPlan(page: Page, x: number, y: number, size: { w: number; h: number }): Promise<void> {
  const box = await page.locator('sc-plan-tracer svg').boundingBox();
  if (!box) throw new Error('No plan on screen');
  const s = Math.min(box.width / size.w, box.height / size.h);
  const left = box.x + (box.width - size.w * s) / 2;
  const top = box.y + (box.height - size.h * s) / 2;
  if (test.info().project.name.startsWith('mobile')) {
    await page.touchscreen.tap(left + x * s, top + y * s);
  } else {
    await page.mouse.click(left + x * s, top + y * s);
  }
}

test.describe('Phase 13 ways to start', () => {
  // Each test signs up, renders 3D on software WebGL twice or more and runs axe several times; a trace showed every
  // step finishing, but together they pass the 30 s default when the desktop and phone projects run side by side.
  test.describe.configure({ timeout: 90_000 });

  test('the room wizard makes a furnished single-room project that opens in the planner', async ({
    page,
  }) => {
    await signedInUser(page);
    await startWith(page, /Room wizard/);
    await expect(page).toHaveURL(/\/app\/new\/wizard$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Make a room with the wizard' })).toBeVisible();
    await scan(page);

    await page.getByRole('radio', { name: 'Bedroom' }).check();
    for (const title of ['Shape and size', 'Door and windows', 'Look', 'Furniture']) {
      await page.getByRole('button', { name: /^Next/ }).click();
      await expect(page.getByRole('heading', { level: 2, name: title })).toBeFocused();
    }
    await scan(page);
    await page.getByLabel('Project name').fill('Wizard bedroom');
    await page.getByRole('button', { name: 'Create project' }).click();

    await expect(page).toHaveURL(/\/app\/designs\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await expect(page.getByText('Wizard bedroom').first()).toBeVisible({ timeout: 20_000 });
    // The first design was saved furnished: its pieces are drawn on the 2D plan, and survive a reload.
    await page.reload();
    await page.getByRole('radio', { name: 'Plan' }).click();
    await expect
      .poll(() => page.locator('sc-design-plan-view .item').count(), { timeout: 15_000 })
      .toBeGreaterThan(2);
  });

  test('tracing an uploaded plan makes a house whose room keeps its size from the scale', async ({
    page,
  }) => {
    await signedInUser(page);
    await startWith(page, /Trace a floor plan/);
    // The dialog is named by its heading, which now says what is being made.
    const dialog = page.getByRole('dialog', { name: 'New house from a floor plan' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await dialog.getByLabel('Name').fill('Traced house');
    await dialog.getByRole('button', { name: 'Next: upload the plan' }).click();
    await expect(page).toHaveURL(/\/plans\/new$/);
    await scan(page);

    // PDFs are explained, not sent.
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
    await expect(page.getByText('PDFs can’t be traced yet').first()).toBeVisible();

    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: png(1000, 800) });
    await page
      .getByRole('dialog', { name: 'Before you add a floor plan' })
      .getByRole('button', {
        name: 'I agree, add the plan',
      })
      .click();
    await expect(page).toHaveURL(/\/plans\/[0-9a-f-]{36}$/, { timeout: 15_000 });

    // The scale line starts 400 px long across the middle; say it is 4 m, so one pixel is 1 cm.
    const scaleLength = page.getByLabel('Length of the line');
    await scaleLength.fill('4 m');
    await scaleLength.press('Enter');
    await expect(page.getByRole('button', { name: 'Scale is right: trace rooms' })).toBeEnabled();
    await page.getByRole('button', { name: 'Scale is right: trace rooms' }).click();

    const size = { w: 1000, h: 800 };
    await clickPlan(page, 100, 100, size);
    await clickPlan(page, 500, 102, size); // Snapped level.
    await clickPlan(page, 500, 400, size);
    await clickPlan(page, 100, 400, size);
    await clickPlan(page, 101, 101, size); // Back on the first corner: the room is closed.
    await expect(page.getByText(/4\.00 m × 3\.00 m, 4 walls/)).toBeVisible();

    // A second room against the first: its corners snap onto the shared wall's ends.
    await page.getByRole('button', { name: 'Trace a room' }).click();
    await clickPlan(page, 503, 98, size);
    await clickPlan(page, 800, 100, size);
    await clickPlan(page, 800, 400, size);
    await clickPlan(page, 497, 403, size);
    await clickPlan(page, 501, 101, size);
    await expect(page.getByText(/3\.00 m × 3\.00 m, 4 walls/)).toBeVisible();

    // A door on the shared wall.
    await page.getByRole('button', { name: 'Doors and windows' }).click();
    await clickPlan(page, 500, 250, size);
    await expect(page.getByRole('combobox', { name: 'Type of opening 1' })).toHaveValue('door');

    const names = page.getByRole('combobox', { name: 'Name' });
    await expect(names).toHaveCount(2);
    await names.nth(0).fill('Lounge');
    await names.nth(0).press('Tab');
    await names.nth(1).fill('Kitchen');
    await names.nth(1).press('Tab');
    // The editor's own save status (the page intro says the same words, so look inside the editor).
    await expect(
      page
        .locator('sc-plan-trace-editor')
        .getByRole('status')
        .filter({ hasText: 'Your tracing is saved as you go.' }),
    ).toBeVisible({ timeout: 10_000 });
    await scan(page);

    // A reload keeps the draft.
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Name' }).nth(0)).toHaveValue('Lounge');
    await expect(page.getByRole('combobox', { name: 'Name' }).nth(1)).toHaveValue('Kitchen');

    await page.getByRole('button', { name: 'Create 2 rooms' }).click();
    await expect(page.getByText('2 rooms were created from the plan.')).toBeVisible({ timeout: 15_000 });
    const lounge = page.locator('li', { has: page.getByRole('link', { name: 'Lounge' }) });
    const kitchen = page.locator('li', { has: page.getByRole('link', { name: 'Kitchen' }) });
    await expect(lounge.getByText('4 × 3 m')).toBeVisible();
    await expect(kitchen.getByText('3 × 3 m')).toBeVisible();
  });
});
