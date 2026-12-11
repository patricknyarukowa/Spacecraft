import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { roomPhoto } from './support/test-files';

/** A signed-in user with a house and one room ("Bedroom", the default rectangle) and two photos on its page. */
async function roomWithPhotos(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  const create = page.getByRole('dialog', { name: 'New project' });
  await create.getByLabel('Name').fill('Photo house');
  await create.getByLabel('A house').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();
  const add = page.getByRole('dialog', { name: 'Add room' });
  await add.getByLabel('Name').fill('Bedroom');
  await add.getByRole('button', { name: 'Add room' }).click();
  await page.getByRole('link', { name: 'Bedroom' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bedroom' })).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles([
    { name: 'bed-wall.png', mimeType: 'image/png', buffer: roomPhoto(200, 40, 40) },
    { name: 'sofa-wall.png', mimeType: 'image/png', buffer: roomPhoto(40, 180, 60) },
  ]);
  await page
    .getByRole('dialog', { name: 'Before you add photos' })
    .getByRole('button', { name: 'I agree, add photos' })
    .click();
  await expect(page.locator('.upload')).toHaveCount(2);
  await expect(page.locator('.upload').filter({ hasText: 'Uploaded' })).toHaveCount(2, { timeout: 30_000 });
}

/** No axe violations, and the page never scrolls sideways (the phone run is 360 px wide, CLAUDE.md section 8). */
async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations).toEqual([]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe('Phase 9 rooms from photos', () => {
  // The phone run uses the smallest width the web app supports (CLAUDE.md section 8).
  test.beforeEach(async ({ page }, testInfo) => {
    if (testInfo.project.name.startsWith('mobile')) await page.setViewportSize({ width: 360, height: 780 });
  });

  test('tutorial, walls, photo check, review and accept into the planner', async ({ page }) => {
    test.setTimeout(120_000);
    await roomWithPhotos(page);
    await page.getByRole('link', { name: 'Create 3D room from photos' }).click();
    await expect(page).toHaveURL(/\/app\/rooms\/[^/]+\/from-photos$/);

    // The tutorial opens by itself the first time; arrow keys and buttons move through it.
    const tutorial = page.getByRole('dialog');
    await expect(tutorial.getByText('How to take photos · step 1 of 4')).toBeVisible();
    await expectAccessible(page);
    await tutorial.getByRole('button', { name: 'Next' }).click();
    await page.keyboard.press('ArrowRight');
    await expect(tutorial.getByText('step 3 of 4')).toBeVisible();
    await tutorial.getByRole('button', { name: /^Step 4:/ }).click();
    await tutorial.getByRole('button', { name: 'Done' }).click();
    await expect(tutorial).toBeHidden();

    // Room size comes from the room's rectangle; each photo gets a wall.
    await expect(page.getByRole('heading', { level: 2, name: '1. Room size' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check photos' })).toBeDisabled();
    // Uploads can finish in either order, so pick the photos by file name.
    const photos = page.getByRole('list', { name: 'Photos to use' });
    for (const [file, wall] of [
      ['bed-wall.png', 'Wall 1'],
      ['sofa-wall.png', 'Wall 3'],
    ]) {
      const row = photos.getByRole('listitem').filter({ hasText: file });
      await row.getByRole('checkbox').check();
      await row.getByRole('combobox').selectOption({ label: wall });
    }
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Check photos' }).click();

    // Two walls have no photo: advice, but building is still allowed.
    await expect(page.getByRole('heading', { level: 2, name: 'Some photos could be better' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('.advice li').first()).toContainText('Wall');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Build anyway' }).click();

    // Review: what the fake vision found, matched to catalogue models; untick one item.
    await expect(page.getByRole('heading', { level: 2, name: 'Check what was found' })).toBeVisible({
      timeout: 30_000,
    });
    // Red photo on wall 1: bed and wardrobe. Green photo on wall 3: sofa, a door, and a plant inside the door's box,
    // which is "probably in another room" and starts unticked.
    const found = page.getByRole('list', { name: 'Furniture found' });
    await expect(found.getByRole('listitem')).toHaveCount(4);
    await expect(page.getByRole('heading', { level: 3, name: 'Furniture (3 of 4 kept)' })).toBeVisible();
    await expect(found.getByRole('checkbox', { name: '4. Plant' })).not.toBeChecked();
    await expect(found.getByRole('listitem').nth(3)).toContainText('Probably in another room');
    await found.getByRole('checkbox', { name: '2. Wardrobe' }).uncheck();
    await expect(page.getByRole('heading', { level: 3, name: 'Furniture (2 of 4 kept)' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Model for item 2' })).toBeDisabled();
    await expect(page.getByRole('list', { name: 'Doors and windows found' })).toContainText('Door on Wall 3');
    await expectAccessible(page);

    // Accepting opens the planner in 3D with only the kept furniture: the bed and the sofa.
    const design = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/designs\/[^/]+$/.test(r.url()),
    );
    await page.getByRole('button', { name: 'Save and open in 3D' }).click();
    await expect(page).toHaveURL(/\/app\/designs\/[^/?]+$/, { timeout: 30_000 });
    const body = (await (await design).json()) as { scene: { items: unknown[] } };
    expect(body.scene.items).toHaveLength(2);
    const stage = page.locator('sc-design-view-3d .stage');
    await expect(stage).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
    await expect(stage).toHaveAttribute('data-models', 'loaded', { timeout: 30_000 });

    // Back on the photo page the tutorial no longer opens by itself, and a new run can start.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 2, name: '1. Room size' })).toBeVisible();
    await expect(page.getByRole('dialog')).toBeHidden();
  });
});
