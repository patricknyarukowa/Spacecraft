import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { twoRoomPlanPng } from './support/test-files';
import { scan } from './support/trace';

/** Phase 16 (PLAN section 22): Find rooms in the tracer, against the real API and its recognizer. */

async function uploadedPlan(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Trace a floor plan/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'New house from a floor plan' });
  await dialog.getByLabel('Name').fill('Found house');
  await dialog.getByRole('button', { name: 'Next: upload the plan' }).click();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: twoRoomPlanPng() });
  await page
    .getByRole('dialog', { name: 'Before you add a floor plan' })
    .getByRole('button', { name: 'I agree, add the plan' })
    .click();
  await expect(page).toHaveURL(/\/plans\/[0-9a-f-]{36}$/, { timeout: 15_000 });
}

/** "3.83 m × 3.27 m, 4 walls" as millimetres. */
function sizeOf(text: string): [number, number] {
  const m = /(\d+\.\d+) m × (\d+\.\d+) m/.exec(text);
  if (!m) throw new Error(`No size in "${text}"`);
  return [Math.round(Number(m[1]) * 1000), Math.round(Number(m[2]) * 1000)];
}

test.describe('Phase 16 Find rooms', () => {
  test.describe.configure({ timeout: 90_000 });

  test('finds the rooms and the door of a drawn plan, which are checked and made into rooms', async ({
    page,
  }) => {
    await uploadedPlan(page);
    await expect(
      page.getByText('Once the scale is set you can trace rooms, or let Find rooms suggest them'),
    ).toBeVisible();

    // The scale line starts 480 px long across the middle; say it is 4.8 m, so one pixel is 1 cm.
    const scaleLength = page.getByLabel('Length of the line');
    await scaleLength.fill('4.8 m');
    await scaleLength.press('Enter');
    await page.getByRole('button', { name: 'Scale is right: trace rooms' }).click();
    await page.getByRole('button', { name: 'Stop tracing' }).click();

    await expect(page.getByText("Our own server reads the plan. It isn't sent anywhere else.")).toBeVisible();
    await page.getByRole('button', { name: 'Find rooms', exact: true }).click();
    await expect(page.getByText(/^Found 2 rooms, 1 door and 0 windows\./)).toBeVisible({ timeout: 30_000 });

    // Both rooms, dashed and marked, at their inside sizes within 50 mm.
    const rooms = page.locator('sc-plan-trace-editor ol.rooms > li');
    await expect(rooms).toHaveCount(2);
    await expect(page.locator('sc-plan-tracer polygon.room.suggested')).toHaveCount(2);
    await expect(rooms.getByText('Suggested', { exact: true })).toHaveCount(2);
    const sizes = (await rooms.allTextContents()).map(sizeOf).sort((a, b) => a[0] - b[0]);
    expect(Math.abs(sizes[0][0] - 2830)).toBeLessThanOrEqual(50);
    expect(Math.abs(sizes[1][0] - 3830)).toBeLessThanOrEqual(50);
    for (const [, depth] of sizes) expect(Math.abs(depth - 3270)).toBeLessThanOrEqual(50);

    // The door is on the wall between them: the wider room lists it.
    const wide = rooms.filter({ hasText: /3\.8\d m × / });
    await wide.getByRole('button', { name: 'Edit' }).click();
    await expect(wide.getByRole('combobox', { name: 'Type of opening 1' })).toHaveValue('door');

    // Create waits for the check.
    await expect(page.getByText('Check the 2 suggested rooms first: keep or delete them.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create 2 rooms' })).toBeDisabled();
    await scan(page);
    // Kept with the run's results, to look at (PLAN 22.6).
    await page.screenshot({ path: test.info().outputPath('suggestions.png'), fullPage: true });

    // Undo the run, find again, then keep them all.
    await page.getByRole('button', { name: 'Undo Find rooms' }).click();
    await expect(rooms).toHaveCount(0);
    await page.getByRole('button', { name: 'Find rooms', exact: true }).click();
    await expect(rooms).toHaveCount(2, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Keep all 2' }).click();
    await expect(rooms.getByText('Suggested', { exact: true })).toHaveCount(0);
    await expect(
      page
        .locator('sc-plan-trace-editor')
        .getByRole('status')
        .filter({ hasText: 'Your tracing is saved as you go.' }),
    ).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Create 2 rooms' }).click();
    await expect(page.getByText('2 rooms were created from the plan.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: 'Room 1', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Room 2', exact: true })).toBeVisible();
  });
});
