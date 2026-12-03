import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';

/** A signed-in user with a one-room project ("Bedroom", the default 3 m x 4 m), its planner open. */
async function plannerPage(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  const create = page.getByRole('dialog', { name: 'New project' });
  await create.getByLabel('Name').fill('Planner flat');
  await create.getByLabel('A house').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.locator('.page__header').getByRole('button', { name: 'Add room' }).click();
  const add = page.getByRole('dialog', { name: 'Add room' });
  await add.getByLabel('Name').fill('Bedroom');
  await add.getByRole('button', { name: 'Add room' }).click();
  await page.getByRole('link', { name: 'Bedroom' }).click();
  await page.getByRole('link', { name: 'Furnish and decorate' }).click();
  await expect(page).toHaveURL(/\/app\/designs\/[^/]+$/);
  await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible();
}

/** On narrow screens the tools are a bottom sheet: opening a tab opens it. */
async function openTool(page: Page, name: 'Furniture' | 'Paint' | 'Floor' | 'Ceiling'): Promise<void> {
  const close = page.getByRole('button', { name: 'Close item properties' });
  if (await close.isVisible()) await close.click();
  await page.getByRole('tab', { name }).click();
}

const saveState = (page: Page) => page.getByTestId('save-state');

test.describe('Phase 6 planner', () => {
  // One test at a time per project: several software-rendered WebGL pages at once starve the browser so badly that
  // timers (autosave) stall. In CI there is no GPU, so this keeps the run honest rather than flaky.
  test.describe.configure({ mode: 'default' });

  test('place furniture, paint the walls, change the floor, and reload the same design', async ({ page }) => {
    // The whole journey (sign-up to reload) takes about 30 s when the phone project's software WebGL shares the CPU
    // with the desktop project's; no single step is slow.
    test.setTimeout(60_000);
    await plannerPage(page);
    await expect(page.locator('sc-design-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });

    await openTool(page, 'Furniture');
    await page.getByLabel('Search furniture').fill('double bed');
    const saved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && /\/api\/v1\/designs\/[^/]+\/scene$/.test(r.url()),
    );
    await page.getByRole('button', { name: /^Add Double bed / }).click();
    await expect(
      page.getByRole('complementary', { name: 'Selected item' }).getByRole('heading', { level: 2 }),
    ).toHaveText('Double bed');
    expect((await saved).status()).toBe(200);
    await expect(saveState(page)).toHaveText('Saved');

    // A colour variant on the selected bed.
    await page.getByRole('button', { name: 'Navy' }).click();

    await openTool(page, 'Paint');
    await page.getByRole('button', { name: '#8A9E8B' }).first().click();
    await page.getByRole('radio', { name: 'Satin' }).click();
    await openTool(page, 'Floor');
    await page.getByRole('button', { name: 'Dark walnut' }).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible();
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    const bed = page.getByRole('button', { name: 'Double bed', exact: true });
    await expect(bed).toBeVisible();
    await bed.click();
    await expect(page.getByRole('button', { name: 'Navy' })).toHaveAttribute('aria-pressed', 'true');
    await openTool(page, 'Paint');
    await expect(page.getByRole('button', { name: '#8A9E8B' }).first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByRole('radio', { name: 'Satin' })).toHaveAttribute('aria-checked', 'true');
    await openTool(page, 'Floor');
    await expect(page.getByRole('button', { name: 'Dark walnut' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the planner UI has no accessibility violations', async ({ page }) => {
    await plannerPage(page);
    await openTool(page, 'Furniture');
    await page
      .getByRole('button', { name: /^Add Sofa / })
      .first()
      .click();
    await expect(page.getByRole('complementary', { name: 'Selected item' })).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      // The WebGL canvas itself is not part of the non-3D UI (CLAUDE.md section 8).
      .exclude('sc-design-view-3d canvas')
      .analyze();
    expect(results.violations).toEqual([]);
  });

  test('move, turn and delete with the plan view and keyboard, then undo @desktop-only', async ({ page }) => {
    await plannerPage(page);
    await page.getByRole('button', { name: /^Add Floor lamp / }).click();
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    const lamp = page.getByRole('button', { name: /^Floor lamp(, locked)?$/ });
    await expect(lamp).toBeVisible();

    // Drag in the plan: the item follows and the move is one undo step.
    const before = await lamp.getAttribute('transform');
    const drawn = await lamp.boundingBox();
    expect(drawn, 'lamp drawn in the plan').not.toBeNull();
    const box = drawn as NonNullable<typeof drawn>;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    await expect(lamp).not.toHaveAttribute('transform', before ?? '');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(lamp).toHaveAttribute('transform', before ?? '');

    // Keyboard: turn, lock (delete is refused), unlock, delete, undo.
    await lamp.click();
    await page.keyboard.press('q');
    await expect(page.getByLabel('Angle in degrees')).toHaveValue('15');
    await page.keyboard.press('l');
    await page.keyboard.press('Delete');
    await expect(lamp).toBeVisible();
    await page.getByRole('button', { name: 'Unlock' }).click();
    await page.keyboard.press('Delete');
    await expect(lamp).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(lamp).toBeVisible();
  });

  test('a design saved in another tab is a conflict the user resolves @desktop-only', async ({
    page,
    context,
  }) => {
    await plannerPage(page);
    await page.getByRole('button', { name: /^Add Floor lamp / }).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    // Same account in a second tab: its save makes the first tab's version stale.
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(other.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible();
    await other
      .getByRole('button', { name: /^Add Sofa / })
      .first()
      .click();
    await expect(saveState(other)).toHaveText('Saved', { timeout: 15_000 });
    await other.close();

    await page
      .getByRole('button', { name: 'Evening' })
      .or(page.getByRole('button', { name: 'Day' }))
      .click();
    await expect(page.getByText('This design was saved on another device since you opened it.')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('button', { name: 'Load their version' }).click();
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Sofa', exact: true })).toBeVisible();
    await expect(saveState(page)).toHaveText('All changes saved');
  });

  test('a room with 30 items loads within the budget @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await plannerPage(page);
    await page.getByLabel('Search furniture').fill('lamp');
    const lamps = page.getByRole('button', { name: /^Add .*lamp /i });
    const kinds = await lamps.count();
    for (let i = 0; i < 30; i++) await lamps.nth(i % kinds).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 20_000 });

    // The app marks when the design is on screen and when every model has arrived, relative to navigation start, so
    // neither tearing down the previous page nor a busy test browser counts.
    await page.reload();
    const stage = page.locator('sc-design-view-3d .stage');
    await expect(stage).toHaveAttribute('data-models', 'loaded', { timeout: 30_000 });
    const [shown, loaded] = await page.evaluate(() =>
      ['sc:planner-design', 'sc:planner-models'].map((m) =>
        Math.round(performance.getEntriesByName(m)[0]?.startTime ?? Number.NaN),
      ),
    );
    test.info().annotations.push({
      type: 'planner load (30 items)',
      description: `design shown ${shown} ms, every model loaded ${loaded} ms after navigation`,
    });
    // CLAUDE.md section 5: a typical room (up to 30 items) loads in under 3 seconds. Drawing on software WebGL in CI
    // is far slower than a phone's GPU, so this checks loading (data, code, models), not frame rate.
    expect(shown).toBeLessThan(2_000);
    // Models arrive within about a second; on software WebGL drawing the first frames delays placing them. This is a
    // regression guard; the device target is checked on a phone in the Phase 8 performance pass, with the same marks.
    expect(loaded).toBeLessThan(8_000);
  });
});
