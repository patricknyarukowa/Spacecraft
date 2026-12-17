import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { roomPhoto } from './support/test-files';

/**
 * A signed-in user with a house and one room ("Bedroom", the default rectangle) and its photos: a bed wall and a sofa
 * wall, and with `suitcase` a yellow photo where the fake vision finds a suitcase, which has no catalogue model (ADR-119).
 */
async function roomWithPhotos(page: Page, suitcase = false): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const create = page.getByRole('dialog', { name: 'New project' });
  await create.getByLabel('Name').fill('Photo house');
  await create.getByLabel('A house').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();
  await page
    .getByRole('dialog', { name: 'Add room' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const add = page.getByRole('dialog', { name: 'Add room' });
  await add.getByLabel('Name').fill('Bedroom');
  await add.getByRole('button', { name: 'Add room' }).click();
  await page.getByRole('link', { name: 'Bedroom' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bedroom' })).toBeVisible();

  const files = [
    { name: 'bed-wall.png', mimeType: 'image/png', buffer: roomPhoto(200, 40, 40) },
    { name: 'sofa-wall.png', mimeType: 'image/png', buffer: roomPhoto(40, 180, 60) },
    ...(suitcase
      ? [{ name: 'suitcase-wall.png', mimeType: 'image/png', buffer: roomPhoto(220, 200, 60) }]
      : []),
  ];
  await page.locator('input[type="file"]').setInputFiles(files);
  await page
    .getByRole('dialog', { name: 'Before you add photos' })
    .getByRole('button', { name: 'I agree, add photos' })
    .click();
  await expect(page.locator('.upload')).toHaveCount(files.length);
  await expect(page.locator('.upload').filter({ hasText: 'Uploaded' })).toHaveCount(files.length, {
    timeout: 30_000,
  });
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

    // The room's rectangle fills in the walls; each photo gets a wall.
    await expect(page.getByRole('heading', { level: 2, name: '1. Room shape and size' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check photos' })).toBeDisabled();
    // Uploads can finish in either order, so pick the photos by file name.
    const photos = page.getByRole('list', { name: 'Photos to use' });
    for (const [file, wall] of [
      ['bed-wall.png', 'Wall 1'],
      ['sofa-wall.png', 'Wall 3'],
    ]) {
      const row = photos.getByRole('listitem').filter({ hasText: file });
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
    // Tapping the wardrobe on the plan picks its row; Remove there unticks it (ADR-125).
    await page.getByRole('button', { name: '2. Wardrobe', exact: true }).click();
    await expect(found.getByRole('listitem').nth(1)).toHaveClass(/found__item--picked/);
    await found.getByRole('button', { name: 'Remove 2. Wardrobe' }).click();
    await expect(found.getByRole('checkbox', { name: '2. Wardrobe' })).not.toBeChecked();
    await expect(page.getByRole('heading', { level: 3, name: 'Furniture (2 of 4 kept)' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Model for item 2' })).toBeDisabled();
    const openings = page.getByRole('list', { name: 'Doors and windows found' });
    await expect(openings.getByRole('listitem').first()).toContainText('Door');
    await expect(openings.getByRole('listitem').first()).toContainText('Wall 3');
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
    await expect(page.getByRole('heading', { level: 2, name: '1. Room shape and size' })).toBeVisible();
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('a room with a box-out is typed wall by wall and saved with all its walls (ADR-120)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await roomWithPhotos(page, true);
    await page.getByRole('link', { name: 'Create 3D room from photos' }).click();
    const tutorial = page.getByRole('dialog');
    await tutorial.getByRole('button', { name: /^Step 4:/ }).click();
    await tutorial.getByRole('button', { name: 'Done' }).click();

    // A 60 x 40 cm boxed-in column, 1 m along wall 1: the four walls become eight, and two are worked out.
    const walls = page.getByRole('list', { name: 'Wall lengths' });
    await expect(walls.getByRole('listitem')).toHaveCount(4);
    await page.getByText('Add a recess or box-out').click();
    await page.getByRole('combobox', { name: 'Wall', exact: true }).selectOption({ index: 0 });
    await page.getByRole('radio', { name: /Box-out/ }).check();
    for (const [label, value] of [
      ['From the start of the wall', '1'],
      ['Width', '0.6'],
      ['Depth', '0.4'],
    ]) {
      const field = page.getByRole('textbox', { name: label, exact: true });
      await field.fill(value);
      await field.press('Enter');
    }
    await page.getByRole('button', { name: 'Add to the wall' }).click();
    await expect(walls.getByRole('listitem')).toHaveCount(8);
    await expect(page.getByRole('radio', { name: /Your shape/ })).toBeChecked();
    await expectAccessible(page);

    // A box-out side deeper than the room leaves no length for the worked-out wall: the step explains which walls
    // to check, and Undo puts it back.
    const side = page.getByRole('textbox', { name: 'Wall 4', exact: true });
    await side.fill('20');
    await side.press('Enter');
    await expect(page.getByText(/so the walls don't meet/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Check photos' })).toBeDisabled();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText(/so the walls don't meet/)).toBeHidden();

    // Photos on wall 1 (before the box-out) and wall 7, then the job is started with all eight walls.
    const photos = page.getByRole('list', { name: 'Photos to use' });
    for (const [file, wall] of [
      ['bed-wall.png', 'Wall 1'],
      ['suitcase-wall.png', 'Wall 7'],
    ]) {
      const row = photos.getByRole('listitem').filter({ hasText: file });
      await row.getByRole('combobox').selectOption({ label: wall });
    }
    // A photo added by mistake is deleted from the list, here and from the room.
    await photos
      .getByRole('listitem')
      .filter({ hasText: 'sofa-wall.png' })
      .getByRole('button', { name: /^Delete photo/ })
      .click();
    await page
      .getByRole('dialog', { name: 'Delete this photo?' })
      .getByRole('button', { name: 'Delete photo' })
      .click();
    await expect(photos.getByRole('listitem')).toHaveCount(2);
    await expect(photos.getByRole('listitem').filter({ hasText: 'sofa-wall.png' })).toHaveCount(0);
    const started = page.waitForRequest((r) => r.method() === 'POST' && /\/reconstructions$/.test(r.url()));
    await page.getByRole('button', { name: 'Check photos' }).click();
    const request = (await started).postDataJSON() as { shape: { kind: string; walls: unknown[] } };
    expect(request.shape.kind).toBe('walls');
    expect(request.shape.walls).toHaveLength(8);

    await page.getByRole('button', { name: 'Build anyway' }).click({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'Check what was found' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.getByText("Saving replaces the room's floor plan with the 8-wall shape you entered."),
    ).toBeVisible();

    // The suitcase has no model, so it is a labelled box, ticked like any confident find (ADR-119).
    const found = page.getByRole('list', { name: 'Furniture found' });
    const suitcase = found.getByRole('listitem').filter({ hasText: 'Suitcase (box)' });
    await expect(suitcase).toContainText('rename it or replace it with a model');
    await expect(suitcase.getByRole('checkbox')).toBeChecked();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Save and open in 3D' }).click();
    await expect(page).toHaveURL(/\/app\/designs\/[^/?]+$/, { timeout: 30_000 });

    // In the planner the box carries its label; rename it, then swap it for a catalogue model.
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await page.getByRole('button', { name: 'Suitcase', exact: true }).click();
    const inspector = page.getByRole('complementary', { name: 'Selected item' });
    await expect(inspector.getByRole('heading', { level: 2 })).toHaveText('Suitcase');
    await expect(inspector).toContainText('Box');
    const name = inspector.getByRole('textbox', { name: 'Name' });
    await name.fill('Blue suitcase');
    await name.press('Enter');
    await name.blur();
    await expect(page.getByRole('button', { name: 'Blue suitcase', exact: true })).toBeVisible();
    await expectAccessible(page);
    await inspector
      .getByRole('combobox', { name: 'Replace with another model' })
      .selectOption({ label: 'Floor lamp' });
    await inspector.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(inspector.getByRole('heading', { level: 2 })).toHaveText('Floor lamp');
    await expect(page.getByRole('button', { name: 'Floor lamp', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Blue suitcase', exact: true })).toHaveCount(0);
  });
});
