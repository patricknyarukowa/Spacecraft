import AxeBuilder from '@axe-core/playwright';
import type { Download, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { openTool } from './support/planner';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A signed-in user with a one-room project ("Lounge", the default 3 m x 4 m), on the room page. */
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
  // A single room: a house room's designs are the house's versions (Phase 14), tested in house.spec.ts. The room takes
  // the project's name.
  await create.getByLabel('Name').fill('Lounge');
  await create.getByLabel('A single room').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Lounge' }).click();
  await expect(page.getByRole('heading', { name: 'Designs' })).toBeVisible();
}

const saveState = (page: Page) => page.getByTestId('save-state');
const designs = (page: Page) => page.getByRole('list', { name: 'Designs' });
const isThumbnailUpload = (url: string, method: string) =>
  method === 'PUT' && /\/api\/v1\/designs\/[^/]+\/thumbnail$/.test(url);

/** The download is a PNG with the expected name; it is attached to the report for a look at what users get. */
async function expectPng(download: Download, name: RegExp): Promise<void> {
  expect(download.suggestedFilename()).toMatch(name);
  const bytes = await readFile(await download.path());
  expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  await test.info().attach(download.suggestedFilename(), { body: bytes, contentType: 'image/png' });
}

/**
 * Opening the planner or compare starts 3D views, and drawing the first frames in software rendering (CI and these runs,
 * four workers at once) can freeze the page for seconds, and the address the test sees with it (seen twice on the phone
 * project: the planner had already fetched the new design, yet the address was still the room's 5 s later).
 */
const PLANNER_OPENS = 20_000;

test.describe('Phase 7 designs', () => {
  // One WebGL page at a time per project, as in the planner journeys (software rendering in CI).
  test.describe.configure({ mode: 'default', timeout: 90_000 });

  test('copy a design, change it, compare it with the current state and export images', async ({ page }) => {
    await roomPage(page);
    await page.getByRole('link', { name: 'Furnish and decorate' }).click();
    await expect(page.locator('sc-design-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });

    // Furnish the current state; after the save the planner uploads a render for the room page.
    await openTool(page, 'Furniture');
    await page.getByLabel('Search furniture').fill('sofa');
    const thumbnail = page.waitForResponse((r) => isThumbnailUpload(r.url(), r.request().method()), {
      timeout: 30_000,
    });
    await page
      .getByRole('button', { name: /^Add Sofa / })
      .first()
      .click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    expect((await thumbnail).status()).toBe(200);

    // Export the 3D view, then the plan.
    const shot = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export image' }).click();
    await expectPng(await shot, /^lounge-current-state\.png$/);
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    const plan = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export image' }).click();
    await expectPng(await plan, /^lounge-current-state-plan\.png$/);

    // The room page shows the render, and a copy opens in the planner.
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Lounge' })
      .last()
      .click(); // The room, after its project
    await expect(designs(page).locator('img')).toHaveAttribute('src', /\/media\//);
    await page.locator('.designs__actions').getByRole('button', { name: 'New design' }).click();
    const dialog = page.getByRole('dialog', { name: 'New design' });
    await expect(dialog.getByLabel('Name')).toHaveValue('Proposal A');
    await expect(dialog.getByLabel('Start from')).toHaveValue(/.+/); // a copy of the current state
    await dialog.getByRole('button', { name: 'Create design' }).click();
    await expect(page).toHaveURL(/\/app\/designs\/[^/]+$/, { timeout: PLANNER_OPENS });

    // The copy has the sofa; repaint it.
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await expect(page.getByRole('button', { name: /Sofa/ }).first()).toBeVisible();
    await openTool(page, 'Paint');
    await page.getByRole('button', { name: '#8A9E8B' }).first().click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    // Compare: walls differ, the furniture does not.
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Lounge' })
      .last()
      .click(); // The room, after its project
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveText([
      'Current state',
      'Proposal A',
    ]);
    await page.getByRole('link', { name: 'Compare Proposal A with Current state' }).click();
    await expect(page).toHaveURL(/\/app\/compare\?a=[^&]+&b=[^&]+$/, { timeout: PLANNER_OPENS });
    // Software WebGL can hold the page for seconds while the two scenes first draw.
    const differs = page.getByRole('region', { name: 'What differs' });
    await expect(differs.getByRole('rowheader', { name: /\(different\)/ })).toHaveText(
      ['Walls (different)'],
      {
        timeout: 20_000,
      },
    );
    await expect(page.locator('sc-design-compare-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    const both = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export image' }).click();
    await expectPng(await both, /^lounge-current-state-vs-proposal-a\.png$/);

    // Plan comparison, then one at a time.
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Plan of Current state' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Plan of Proposal A' })).toBeVisible();
    await page.getByRole('radio', { name: 'One at a time' }).click();
    await expect(page.getByRole('img', { name: 'Plan of Proposal A' })).toBeHidden();
    await page.getByRole('button', { name: 'Show Proposal A' }).click();
    await expect(page.getByRole('img', { name: 'Plan of Proposal A' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Plan of Current state' })).toBeHidden();
  });

  test('rename and delete a proposal; the current state cannot be deleted', async ({ page }) => {
    await roomPage(page);
    await page.locator('.designs__actions').getByRole('button', { name: 'New design' }).click();
    const dialog = page.getByRole('dialog', { name: 'New design' });
    await dialog
      .getByLabel('Start from')
      .selectOption({ label: 'The empty room (no furniture, default finishes)' });
    await dialog.getByRole('button', { name: 'Create design' }).click();
    await expect(page).toHaveURL(/\/app\/designs\/[^/]+$/, { timeout: PLANNER_OPENS });
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Lounge' })
      .last()
      .click(); // The room, after its project

    await expect(page.getByRole('button', { name: 'Delete Current state' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Rename Proposal A' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename design' });
    await rename.getByLabel('Name').fill('Sage walls');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveText([
      'Current state',
      'Sage walls',
    ]);

    await page.reload();
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveText([
      'Current state',
      'Sage walls',
    ]);
    await page.getByRole('button', { name: 'Delete Sage walls' }).click();
    await page
      .getByRole('dialog', { name: 'Delete this design?' })
      .getByRole('button', { name: 'Delete design' })
      .click();
    await expect(page.getByRole('status').filter({ hasText: 'has been deleted' })).toBeAttached();
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveText(['Current state']);
    await page.reload();
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveText(['Current state']);
  });

  test('the room designs and compare pages have no accessibility violations', async ({ page }) => {
    await roomPage(page);
    await page.locator('.designs__actions').getByRole('button', { name: 'New design' }).click();
    await page
      .getByRole('dialog', { name: 'New design' })
      .getByRole('button', { name: 'Create design' })
      .click();
    await expect(page).toHaveURL(/\/app\/designs\/[^/]+$/, { timeout: PLANNER_OPENS });
    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Lounge' })
      .last()
      .click(); // The room, after its project
    await expect(designs(page).getByRole('heading', { level: 3 })).toHaveCount(2);
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);

    await page.locator('.designs__actions').getByRole('link', { name: 'Compare' }).click();
    await expect(page.getByRole('region', { name: 'What differs' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('sc-design-compare-3d .stage')).not.toHaveAttribute('data-state', 'loading', {
      timeout: 20_000,
    });
    const results = await new AxeBuilder({ page })
      .withTags(tags)
      // The WebGL canvas itself is not part of the non-3D UI (CLAUDE.md section 8).
      .exclude('sc-design-compare-3d canvas')
      .analyze();
    expect(results.violations).toEqual([]);
  });
});
