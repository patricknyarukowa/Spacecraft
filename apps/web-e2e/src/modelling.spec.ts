import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, open, test } from './support/fixtures';
import { png } from './support/test-files';

/** A signed-in user with a house, one room ("Lounge", the default 3 m x 4 m) and the room page open. */
async function roomPage(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const create = page.getByRole('dialog', { name: 'New project' });
  await create.getByLabel('Name').fill('Modelling house');
  await create.getByLabel('A house').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();
  await page
    .getByRole('dialog', { name: 'Add room' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const add = page.getByRole('dialog', { name: 'Add room' });
  await add.getByLabel('Name').fill('Lounge');
  await add.getByRole('button', { name: 'Add room' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Lounge' })).toBeVisible();
}

/** Adds a photo on the room's Photos page, then comes back to the room page. */
async function uploadPhoto(page: Page): Promise<void> {
  const room = new URL(page.url()).pathname;
  await open(page, `${room}/photos`);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'lounge.png', mimeType: 'image/png', buffer: png(640, 480) });
  await page
    .getByRole('dialog', { name: 'Before you add photos' })
    .getByRole('button', { name: 'I agree, add photos' })
    .click();
  await expect(page.locator('.upload')).toContainText('Uploaded');
  await open(page, room);
}

async function openPlan(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Model the room' }).click();
  await expect(page).toHaveURL(/\/app\/rooms\/[^/]+\/plan$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Lounge: floor plan' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Wall 1, / })).toBeVisible();
}

async function save(page: Page): Promise<void> {
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && /\/api\/v1\/rooms\/[^/]+\/geometry$/.test(r.url()),
  );
  await page.getByRole('button', { name: 'Save plan' }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.locator('.save-state')).toHaveText('Saved');
}

test.describe('Phase 5 room modelling', () => {
  test('edit the plan with typed sizes, add a door, save, and reload the same plan', async ({ page }) => {
    await roomPage(page);
    await openPlan(page);
    await expect(page.getByRole('button', { name: 'Save plan' })).toBeDisabled();

    // Wall 1 runs along the south side, 3 m long; type a new length in the user's units.
    await page.getByRole('button', { name: 'Wall 1, 3.00 m' }).click();
    const length = page.getByLabel('Length');
    await length.fill('360 cm');
    await length.press('Enter');
    await expect(page.getByRole('button', { name: 'Wall 1, 3.60 m' })).toBeVisible();
    await expect(page.locator('.save-state')).toHaveText('Unsaved changes');

    // The wall is still selected: its drag handle and the door and window gallery are on screen (ADR-121, ADR-122).
    const gallery = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(gallery.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await page.getByRole('button', { name: 'Door', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Door, 0\.82 m wide/ })).toBeVisible();

    // A keyboard nudge of a corner (setting wall 1's length moved only corner 2), then undo it.
    const corner = page.getByRole('button', { name: /^Corner 3,/ });
    await corner.focus();
    await corner.press('Shift+ArrowUp');
    await expect(page.getByRole('button', { name: /^Corner 3, 3\.00 m east, 4\.10 m north/ })).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('button', { name: /^Corner 3, 3\.00 m east, 4\.00 m north/ })).toBeVisible();

    // Clicking empty floor clears the selection and shows the room's own properties.
    await page.locator('svg.plan').click({ position: { x: 12, y: 12 } });
    const ceiling = page.getByLabel('Ceiling height');
    await ceiling.fill('2.7');
    await ceiling.press('Enter');

    await save(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Wall 1, 3.60 m' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Door, 0\.82 m wide/ })).toBeVisible();
    await expect(page.getByLabel('Ceiling height')).toHaveValue('2.7');
    await expect(page.locator('.save-state')).toHaveText('All changes saved');

    const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(a11y.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test('draw a new outline from scratch', async ({ page }) => {
    await roomPage(page);
    await openPlan(page);
    await page.getByRole('button', { name: 'Draw outline' }).click();
    const plan = page.locator('svg.plan');
    const sized = await plan.boundingBox();
    expect(sized, 'the plan has a size').not.toBeNull();
    const box = sized as NonNullable<typeof sized>;
    const at = (fx: number, fy: number) => ({ x: box.width * fx, y: box.height * fy });
    await plan.click({ position: at(0.3, 0.3) });
    await plan.click({ position: at(0.7, 0.3) });
    await plan.click({ position: at(0.7, 0.7) });
    await plan.click({ position: at(0.3, 0.3) });

    await expect(page.getByRole('button', { name: /^Wall \d+, / })).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Draw outline' })).toBeVisible();
    await save(page);
    await page.reload();
    await expect(page.getByRole('button', { name: /^Wall \d+, / })).toHaveCount(3);
  });

  test('tag a photo by clicking a wall, make a wall texture, and see the room in 3D', async ({ page }) => {
    await roomPage(page);
    await uploadPhoto(page);
    await openPlan(page);

    await page.getByRole('tab', { name: /Photos \(1\)/ }).click();
    await expect(page.getByRole('img', { name: 'Photo lounge.png' })).toBeVisible();

    const tagged = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().includes('/api/v1/photos/'),
    );
    await page.getByRole('button', { name: 'Tag by clicking a wall' }).click();
    await expect(page.getByText('Select the wall this photo shows on the plan.')).toBeVisible();
    await page.getByRole('button', { name: /^Wall 2, / }).click();
    expect((await tagged).status()).toBe(200);
    await expect(page.getByLabel('Wall shown in this photo')).toHaveValue('w2');

    await page.getByRole('button', { name: 'Use as wall texture' }).click();
    const picker = page.getByRole('dialog', { name: 'Use photo as wall texture' });
    await expect(picker.getByLabel('Wall', { exact: true })).toHaveValue('w2');
    // Nudge one handle with the keyboard; the corners stay valid.
    await picker.getByRole('slider', { name: 'Wall corner top-left' }).press('ArrowRight');
    const made = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/wall-textures'),
    );
    await picker.getByRole('button', { name: 'Make texture' }).click();
    expect((await made).status()).toBe(201);
    await expect(page.getByText('Texture on Wall 2.')).toBeVisible();

    // The 3D view loads Three.js lazily and shows the textured room without console or CSP errors.
    const texture = page.waitForResponse((r) => r.url().includes('/walls/') && r.url().includes('.webp'));
    await page.getByRole('radio', { name: '3D' }).click();
    const stage = page.getByRole('img', { name: /3D view of the room/ });
    await expect(stage).toHaveAttribute('data-state', 'ready');
    await expect(stage.locator('canvas')).toBeVisible();
    expect((await texture).status()).toBe(200);
  });
});
