import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { newAccount, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { openBuildPage, openPanel, openTool } from './support/planner';

/** A signed-in user with a one-room project ("Bedroom", the default 3 m x 4 m), its planner open. */
async function plannerPage(page: Page): Promise<void> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Start from scratch/ })
    .click();
  const create = page.getByRole('dialog', { name: 'New project' });
  // A single room: a house room opens the house editor (Phase 14). The room takes the project's name.
  await create.getByLabel('Name').fill('Bedroom');
  await create.getByLabel('A single room').check();
  await create.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Furnish and decorate' }).click();
  // Drawing the first 3D frames in software can freeze the page for several seconds just after the planner shows,
  // longer than the default wait (seen in a trace: no frames painted for 4.7 s), and the address bar waits with it.
  await expect(page).toHaveURL(/\/app\/designs\/[^/]+$/, { timeout: 20_000 });
  await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible({ timeout: 20_000 });
}

const saveState = (page: Page) => page.getByTestId('save-state');

test.describe('Phase 6 planner', () => {
  // One test at a time per project: several software-rendered WebGL pages at once starve the browser so badly that
  // timers (autosave) stall. In CI there is no GPU, so this keeps the run honest rather than flaky. Drawing the first
  // frames in software blocks the page for seconds (clicks wait for it), so each journey here gets 60 s, not 30.
  test.describe.configure({ mode: 'default', timeout: 60_000 });

  test('place furniture, paint the walls, change the floor, and reload the same design', async ({ page }) => {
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

    // Build (ADR-121, ADR-127), with Measure on in the plan view.
    await openTool(page, 'Room');
    await page.getByRole('button', { name: 'Measure', exact: true }).click();
    await expect(page.locator('sc-design-plan-view svg.measuring')).toBeVisible();
    const room = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .exclude('sc-design-view-3d canvas')
      .analyze();
    expect(room.violations).toEqual([]);
  });

  test('resize the room from the planner, draw a dimension line, and reload the same room @desktop-only', async ({
    page,
  }) => {
    await plannerPage(page);
    await openTool(page, 'Room');
    const width = page.getByLabel('Width, west to east');
    const before = Number(await width.inputValue());
    const roomSaved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && /\/api\/v1\/designs\/[^/]+\/room$/.test(r.url()),
    );
    await width.fill(String(before + 0.5));
    await width.press('Enter');
    expect((await roomSaved).status()).toBe(200);
    await expect(saveState(page)).toHaveText('Saved');

    // A dimension line across the plan, snapped to the room's south-west and south-east corners.
    await page.getByRole('button', { name: 'Measure', exact: true }).click();
    const floor = page.locator('sc-design-plan-view polygon.floor');
    const area = await floor.boundingBox();
    expect(area, 'floor drawn in the plan').not.toBeNull();
    const box = area as NonNullable<typeof area>;
    const sceneSaved = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && /\/api\/v1\/designs\/[^/]+\/scene$/.test(r.url()),
    );
    await page.mouse.move(box.x + 3, box.y + box.height - 3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 3, { steps: 4 });
    await page.mouse.move(box.x + box.width - 3, box.y + box.height - 3, { steps: 4 });
    await page.mouse.up();
    const line = page.locator('sc-design-plan-view g.measure');
    await expect(line).toHaveCount(1);
    const expected = `${(before + 0.5).toFixed(2)} m`;
    await expect(line.locator('.measure__text')).toHaveText(expected);
    expect((await sceneSaved).status()).toBe(200);

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible();
    await openTool(page, 'Room');
    await expect(page.getByLabel('Width, west to east')).toHaveValue(String(before + 0.5));
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await expect(page.locator('sc-design-plan-view .measure__text')).toHaveText(expected);

    // Dragging the east wall outwards widens the room, with an item selected and its panel open: the plan holds
    // its framing and the selection during the drag, so nothing shifts under the pointer.
    await openTool(page, 'Furniture');
    await page.getByRole('button', { name: /^Add Floor lamp / }).click();
    await expect(page.getByRole('complementary', { name: 'Selected item' })).toBeVisible();
    await openPanel(page, 'Build');
    const plan = page.locator('sc-design-plan-view polygon.floor');
    const room = (await plan.boundingBox()) as NonNullable<Awaited<ReturnType<typeof plan.boundingBox>>>;
    await page.mouse.move(room.x + room.width + 2, room.y + room.height / 2);
    await page.mouse.down();
    await page.mouse.move(room.x + room.width + 60, room.y + room.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => Number(await page.getByLabel('Width, west to east').inputValue()))
      .toBeGreaterThan(before + 0.6);
    await expect(page.getByRole('complementary', { name: 'Selected item' })).toBeVisible();
  });

  test('move, turn and delete with the plan view and keyboard, then undo @desktop-only', async ({ page }) => {
    await plannerPage(page);
    await openTool(page, 'Furniture');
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
    await page
      .getByRole('complementary', { name: 'Selected item' })
      .getByRole('button', { name: 'Unlock' })
      .click();
    await page.keyboard.press('Delete');
    await expect(lamp).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect(lamp).toBeVisible();

    // The action ring (ADR-133): round buttons pop out round the selected lamp; Turn 90° turns it, Esc closes it.
    await lamp.click();
    // The toolbar itself takes no room (only its buttons take clicks), so its buttons are what show.
    const ring = page.getByRole('toolbar', { name: 'Actions for Floor lamp' });
    await expect(ring.getByRole('button', { name: 'Turn 90°' })).toBeVisible();
    const angle = Number(await page.getByLabel('Angle in degrees').inputValue());
    await ring.getByRole('button', { name: 'Turn 90°' }).click();
    await expect(page.getByLabel('Angle in degrees')).toHaveValue(String((angle + 90) % 360));
    await expect(ring.getByRole('button', { name: 'Turn 90°' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(ring.getByRole('button', { name: 'Add to favourites' })).toBeFocused();
    // Close shuts the ring and keeps the lamp selected; clicking the lamp brings it back.
    const selected = page.getByRole('complementary', { name: 'Selected item' });
    await ring.getByRole('button', { name: 'Close' }).click();
    await expect(ring).toHaveCount(0);
    await expect(selected).toBeVisible();
    await lamp.click();
    await expect(ring.getByRole('button', { name: 'Close' })).toBeVisible();
    // So does a click anywhere outside the view, here on the side bar.
    await selected.getByRole('heading', { level: 2 }).click();
    await expect(ring).toHaveCount(0);
    await expect(selected).toBeVisible();
    await lamp.click();
    await ring.getByRole('button', { name: 'Turn 90°' }).focus();
    await page.keyboard.press('Escape');
    await expect(ring).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Selected item' })).toHaveCount(0);
  });

  test('a design saved in another tab is a conflict the user resolves @desktop-only', async ({
    page,
    context,
  }) => {
    await plannerPage(page);
    await openTool(page, 'Furniture');
    await page.getByRole('button', { name: /^Add Floor lamp / }).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    // Same account in a second tab: its save makes the first tab's version stale.
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(other.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible();
    await openTool(other, 'Furniture');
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
    await openTool(page, 'Furniture');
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

test.describe('Phase 12 planner tools', () => {
  test.describe.configure({ mode: 'default', timeout: 90_000 });

  const roomSaved = (page: Page) =>
    page.waitForResponse(
      (r) => r.request().method() === 'PUT' && /\/api\/v1\/designs\/[^/]+\/room$/.test(r.url()),
    );

  test('draw an inside wall and size it, add an entry door and a column, and reload the same room @desktop-only', async ({
    page,
  }) => {
    await plannerPage(page);
    await openPanel(page, 'Build');
    await page.getByRole('button', { name: 'Draw walls' }).click();
    await expect(page.locator('sc-design-plan-view svg.measuring')).toBeVisible();

    // From the south wall's face to the middle of the room, then a double-click stops.
    const floor = page.locator('sc-design-plan-view polygon.floor');
    const box = (await floor.boundingBox()) as NonNullable<Awaited<ReturnType<typeof floor.boundingBox>>>;
    const drawn = roomSaved(page);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await expect(page.locator('sc-design-plan-view .wall-draft .measure__text')).toHaveText('2.00 m');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    expect((await drawn).status()).toBe(200);
    await expect(page.getByRole('button', { name: 'Draw walls' })).toHaveAttribute('aria-pressed', 'false');

    // Select it and give it an exact length.
    const inside = page.locator('sc-design-plan-view .interior-hit');
    await expect(inside).toHaveCount(1);
    await inside.focus();
    await page.keyboard.press('Enter');
    const bar = page.getByRole('complementary', { name: 'Selected wall' });
    await expect(bar.getByRole('heading', { level: 2 })).toHaveText('Inside wall 1');
    const sized = roomSaved(page);
    await bar.getByLabel('Length').fill('1.5');
    await bar.getByLabel('Length').press('Enter');
    expect((await sized).status()).toBe(200);

    await openBuildPage(page, 'Doors');
    await page.getByRole('button', { name: /^Entry door/ }).click();
    await openBuildPage(page, 'Columns');
    await page.getByRole('button', { name: /^Add Round column / }).click();
    await expect(page.getByRole('complementary', { name: 'Selected item' })).toBeVisible();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await expect(page.locator('sc-design-plan-view .interior-hit')).toHaveAttribute(
      'aria-label',
      /^Inside wall 1, 1\.50 m\./,
    );
    await expect(page.locator('sc-design-plan-view .opening')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Round column', exact: true })).toBeVisible();
  });

  test('favourite an item, find it and recent items in My items after a reload', async ({ page }) => {
    await plannerPage(page);
    await openTool(page, 'Furniture');
    await page.getByLabel('Search furniture').fill('armchair');
    const favourite = page.getByRole('button', { name: /^Favourite Armchair/ }).first();
    const name = ((await favourite.getAttribute('aria-label')) ?? '').replace(/^Favourite /, '');
    const listed = page.waitForResponse(
      (r) =>
        r.request().method() === 'PUT' && /\/api\/v1\/account\/catalogue-lists\/favourites\//.test(r.url()),
    );
    await favourite.click();
    expect((await listed).status()).toBe(204);
    await expect(favourite).toHaveAttribute('aria-pressed', 'true');
    await page
      .getByRole('button', { name: `Add ${name}`, exact: false })
      .first()
      .click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible({ timeout: 20_000 });
    const close = page.getByRole('button', { name: 'Close item properties' });
    if (await close.isVisible()) await close.click();
    await openPanel(page, 'My items');
    await expect(
      page.getByRole('list', { name: 'Favourites' }).getByRole('button', { name: `Favourite ${name}` }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      page.getByRole('list', { name: 'Recent' }).getByRole('button', { name: new RegExp(`^Add ${name}`) }),
    ).toBeVisible();
  });

  test('set the ceiling from the room bar and keep it after a reload @desktop-only', async ({ page }) => {
    await plannerPage(page);
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    const floor = page.locator('sc-design-plan-view polygon.floor');
    await floor.click({ position: { x: 40, y: 40 } });
    const bar = page.getByRole('complementary', { name: 'Room' });
    await expect(bar.getByRole('heading', { level: 2 })).toHaveText('Bedroom');
    const saved = roomSaved(page);
    await bar.getByLabel('Ceiling height').fill('2.7');
    await bar.getByLabel('Ceiling height').press('Enter');
    expect((await saved).status()).toBe(200);

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    await page.locator('sc-design-plan-view polygon.floor').click({ position: { x: 40, y: 40 } });
    await expect(page.getByRole('complementary', { name: 'Room' }).getByLabel('Ceiling height')).toHaveValue(
      '2.7',
    );
  });

  test('a window and a wall of the room are removed, stay removed after a reload, and the wall goes back', async ({
    page,
  }) => {
    await plannerPage(page);
    const plan = page.locator('sc-design-plan-view');
    const close = page.getByRole('button', { name: 'Close the panel' });
    const wall = page.getByRole('complementary', { name: 'Selected wall' });
    const opening = page.getByRole('complementary', { name: 'Selected opening' });
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    if (await close.isVisible()) await close.click();
    const select = async (index: number) => {
      await plan.locator('.wall-hit').nth(index).focus();
      await page.keyboard.press('Enter');
    };

    // Added from the ring, removed with the key.
    await select(0);
    await page.locator('sc-action-ring').getByRole('button', { name: 'Add a window' }).click();
    await expect(opening).toContainText('Window in wall 1');
    await page.keyboard.press('Delete');
    await expect(opening).toHaveCount(0);

    await select(0);
    await wall.getByRole('button', { name: 'Remove wall' }).click();
    await expect(page.getByText('Wall 1 is removed.')).toBeVisible();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Planner tools' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    if (await close.isVisible()) await close.click();
    await select(0);
    await expect(opening.getByRole('heading')).toHaveText('Removed wall 1');
    const back = roomSaved(page);
    await opening.getByRole('button', { name: 'Put the wall back' }).click();
    expect((await back).status()).toBe(200);
    await select(0);
    await expect(wall.getByRole('button', { name: 'Remove wall' })).toBeVisible();
  });

  test('every panel, the wall bar and the room bar have no accessibility violations, down to 360 px', async ({
    page,
  }) => {
    // Panels fade their rail buttons for 150 ms; axe must not sample a colour halfway (reduced motion turns it off).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await plannerPage(page);
    const check = async (where: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .exclude('sc-design-view-3d canvas')
        .analyze();
      expect(results.violations, where).toEqual([]);
    };
    await openPanel(page, 'Search');
    await page
      .getByRole('searchbox')
      .or(page.getByLabel('Search furniture and building parts'))
      .first()
      .fill('door');
    await check('Search');
    await openPanel(page, 'Build');
    await check('Build');
    await openBuildPage(page, 'Doors');
    await check('Build, Doors');
    await openBuildPage(page, 'Size and shape');
    await check('Build, Size and shape');
    await page.locator('sc-build-panel').getByRole('button', { name: 'Build', exact: true }).click();
    await openPanel(page, 'Furnish');
    await check('Furnish rooms');
    await page
      .getByRole('button', { name: /Living room/ })
      .first()
      .click();
    await check('Furnish, a room');
    await openPanel(page, 'Finishes');
    await check('Finishes');
    await openPanel(page, 'My items');
    await check('My items');

    await page.getByRole('radio', { name: 'Plan', exact: true }).click();
    const close = page.getByRole('button', { name: 'Close the panel' });
    if (await close.isVisible()) await close.click();
    await page.locator('sc-design-plan-view .wall-hit').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('complementary', { name: 'Selected wall' })).toBeVisible();
    await check('wall bar');
    await page.keyboard.press('Escape');
    await page.locator('sc-design-plan-view polygon.floor').click({ position: { x: 40, y: 40 } });
    await expect(page.getByRole('complementary', { name: 'Room' })).toBeVisible();
    await check('room bar');

    // The smallest phone the brief names: nothing wider than the screen.
    await page.setViewportSize({ width: 360, height: 740 });
    await openPanel(page, 'Build');
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(360);
    await check('Build at 360 px');
  });
});
