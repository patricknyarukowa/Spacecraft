import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, open, test } from './support/fixtures';
import { png } from './support/test-files';

async function signedInUser(page: Page): Promise<string> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  return email;
}

async function createHouse(page: Page, name: string): Promise<string> {
  await page.getByRole('banner').waitFor();
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('A house').check();
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return page.url().split('/').pop() as string;
}

async function addRoom(page: Page, name: string): Promise<void> {
  await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();
  await page
    .getByRole('dialog', { name: 'Add room' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Add room' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByRole('button', { name: 'Add room' }).click();
  // The first room goes on to the step that asks how to start on it (ADR-159).
  await expect(page).toHaveURL(/\/app\/rooms\/[^/]+$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/** Back on the project page, a room's photos are behind its camera button. */
async function openPhotos(page: Page, project: string, room: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: project }).click();
  await page.getByRole('link', { name: `Photos of ${room}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Photos of ${room}` })).toBeVisible();
}

async function expectImageLoaded(page: Page, selector: string): Promise<void> {
  await expect
    .poll(() =>
      page
        .locator(selector)
        .first()
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth),
    )
    .toBeGreaterThan(0);
}

test.describe('Phase 4 projects, rooms and photos', () => {
  test('create a house, add a room, consent, upload, tag, delete, and restore the project', async ({
    page,
  }) => {
    await signedInUser(page);
    await expect(page.getByRole('heading', { name: 'Start your first project' })).toBeVisible();

    await createHouse(page, 'E2E house');
    await addRoom(page, 'Kitchen');
    await expect(page.getByRole('heading', { name: 'Designs' })).toHaveCount(0);
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await openPhotos(page, 'E2E house', 'Kitchen');

    // Choosing a photo first asks for consent; nothing is uploaded until it is given.
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'kitchen.png', mimeType: 'image/png', buffer: png(320, 240) });
    const consent = page.getByRole('dialog', { name: 'Before you add photos' });
    await expect(consent).toBeVisible();
    await expect(consent.getByRole('link', { name: /privacy notice/ })).toHaveAttribute(
      'href',
      '/privacy#photos',
    );
    await consent.getByRole('button', { name: 'I agree, add photos' }).click();

    await expect(page.getByRole('img', { name: 'Photo kitchen.png' })).toBeVisible();
    await expectImageLoaded(page, '.gallery img');
    await expect(page.locator('.upload')).toContainText('Uploaded');

    // The photo is served re-encoded through a short-lived signed link, never by its storage path.
    const src = await page.getByRole('img', { name: 'Photo kitchen.png' }).getAttribute('src');
    expect(src).toMatch(/^\/media\/users\/.+\/thumb\.webp\?/);

    const tagged = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().includes('/api/v1/photos/'),
    );
    await page.getByLabel('Wall shown in kitchen.png').selectOption({ label: 'Wall 2' });
    expect((await tagged).status()).toBe(200);
    await page.reload();
    await expect(page.getByLabel('Wall shown in kitchen.png')).toHaveValue('w2');

    await page.getByRole('button', { name: 'View kitchen.png' }).click();
    await expect(page.getByRole('dialog', { name: 'kitchen.png' })).toBeVisible();
    await expectImageLoaded(page, '.viewer img');
    await page.getByRole('dialog', { name: 'kitchen.png' }).getByRole('button', { name: 'Close' }).click();

    await page.getByRole('button', { name: 'Delete kitchen.png' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this photo?' })
      .getByRole('button', { name: 'Delete photo' })
      .click();
    await expect(page.getByText('No photos yet.')).toBeVisible();

    // Soft delete, then restore from "Recently deleted".
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'E2E house' })
      .click();
    // An existing room opens straight in the house editor.
    await expect(page.getByRole('link', { name: 'Kitchen', exact: true })).toHaveAttribute(
      'href',
      /\/app\/projects\/[^/]+\/house\?room=/,
    );
    await page.locator('.page__header').getByRole('button', { name: 'Delete' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this project?' })
      .getByRole('button', { name: 'Delete project' })
      .click();
    await expect(page).toHaveURL(/\/app\/projects$/);
    await expect(page.getByText('moved to recently deleted')).toBeVisible();
    await expect(page.getByRole('link', { name: 'E2E house' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Recently deleted projects' }).click();
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText('“E2E house” has been restored.')).toBeVisible();
    await page.getByRole('button', { name: 'Back to projects' }).click();
    await expect(page.getByRole('link', { name: 'E2E house' })).toBeVisible();
  });

  test('another user cannot open someone else’s project or room', async ({ page, browser }) => {
    await signedInUser(page);
    const projectId = await createHouse(page, 'Private house');
    await addRoom(page, 'Bedroom');
    const roomId = page.url().split('/').pop() as string;

    const other = await browser.newContext({ ignoreHTTPSErrors: true });
    const intruder = await other.newPage();
    await signedInUser(intruder);
    await open(intruder, `/app/projects/${projectId}`);
    await expect(intruder.getByRole('heading', { name: 'Project not found' })).toBeVisible();
    await expect(intruder.getByText('Private house')).toHaveCount(0);
    await open(intruder, `/app/rooms/${roomId}`);
    await expect(intruder.getByRole('heading', { name: 'Room not found' })).toBeVisible();
    await open(intruder, `/app/rooms/${roomId}/photos`);
    await expect(intruder.getByRole('heading', { name: 'Room not found' })).toBeVisible();
    await other.close();
  });

  test('refuses an unsupported file before uploading it', async ({ page }) => {
    await signedInUser(page);
    await createHouse(page, 'Files house');
    await addRoom(page, 'Hall');
    await openPhotos(page, 'Files house', 'Hall');
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'drawing.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await page
      .getByRole('dialog', { name: 'Before you add photos' })
      .getByRole('button', { name: 'I agree, add photos' })
      .click();
    await expect(page.locator('.upload--failed')).toContainText('Only JPEG, PNG, WebP and HEIC');
  });

  test('project pages have no detectable accessibility violations and fit small screens', async ({
    page,
  }) => {
    await signedInUser(page);
    const scan = async () => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual(
        [],
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    };

    await scan();
    await createHouse(page, 'A house with a really quite long name that keeps going on and on');
    await addRoom(page, 'Living room');
    await scan();
    await openPhotos(page, 'A house with', 'Living room');
    await scan();
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'A house' }).click();
    await expect(page.getByRole('link', { name: 'Living room', exact: true })).toBeVisible();
    await scan();
  });
});
