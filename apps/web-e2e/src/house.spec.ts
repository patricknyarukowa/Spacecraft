import { readFile } from 'node:fs/promises';
import { expect, test } from './support/fixtures';
import {
  buildGroups,
  deselect,
  drag,
  closePanel,
  floor,
  generatedHouse,
  openHouse,
  openMenu,
  openRoomBySize,
  plan,
  PNG_SIGNATURE,
  press,
  saveState,
  signedInUser,
  view,
} from './support/house';
import { openPanel } from './support/planner';
import { scan, traceTwoRoomHouse } from './support/trace';

/** Phase 14 (PLAN section 20): the house editor, against the real API. */

test.describe('Phase 14 house editor', () => {
  // Tracing, then a software-rendered house: one at a time per project (ADR-102), with room to spare.
  test.describe.configure({ mode: 'default', timeout: 120_000 });

  test('a traced house opens joined; a door goes through the shared wall; a chair moves rooms and stays', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Joined house');
    await openHouse(page);
    await scan(page);

    // One wall between the two rooms, drawn once.
    await view(page, 'Plan');
    await expect(plan(page).locator('polygon.floor')).toHaveCount(2);
    const shared = plan(page).locator('polygon.wall--shared');
    await expect(shared).toHaveCount(1);
    await scan(page);

    // A door through it, from the wall's ring.
    await press(page, shared);
    await page.getByRole('button', { name: 'Add a door' }).click();
    await expect(plan(page).locator('polygon.opening')).toHaveCount(1);
    await expect(page.getByRole('complementary', { name: 'Selected door or window' })).toBeVisible();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await deselect(page);

    // A chair in the lounge, dragged into the kitchen: one item, now the kitchen's.
    await plan(page)
      .getByRole('button', { name: /^Lounge, / })
      .focus();
    await page.keyboard.press('Enter');
    await deselect(page);
    await openPanel(page, 'Search');
    await page.getByLabel('Search furniture and building parts').fill('chair');
    await page
      .getByRole('button', { name: /^Add .*chair/i })
      .first()
      .click();
    const inLounge = plan(page).getByRole('button', { name: /chair in Lounge/i });
    await expect(inLounge).toHaveCount(1);
    await deselect(page);
    await closePanel(page);
    await drag(page, inLounge, plan(page).getByRole('button', { name: /^Kitchen, / }));
    await expect(plan(page).getByRole('button', { name: /chair in Kitchen/i })).toHaveCount(1);
    await expect(plan(page).getByRole('button', { name: /chair in Lounge/i })).toHaveCount(0);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await expect(plan(page).getByRole('button', { name: /chair in Kitchen/i })).toHaveCount(1);
    await expect(plan(page).locator('polygon.opening')).toHaveCount(1);
    await expect(saveState(page)).toHaveText('All changes saved');

    // The door again, by pressing it on the plan: removed, and gone after a reload.
    await press(page, plan(page).getByRole('button', { name: /^Door of / }));
    const door = page.getByRole('complementary', { name: 'Selected door or window' });
    await scan(page);
    await door.getByRole('button', { name: 'Remove door' }).click();
    await expect(plan(page).locator('polygon.opening')).toHaveCount(0);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await page.reload();
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await expect(plan(page).locator('polygon.floor')).toHaveCount(2);
    await expect(plan(page).locator('polygon.opening')).toHaveCount(0);
  });

  test('a room added in 3D and sized; a floor, a straight stair and a gable roof survive a reload', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Two storeys');
    await openHouse(page);

    // In 3D: a new room next to the others, then its exact width typed in the side bar.
    await openPanel(page, 'Build');
    await openRoomBySize(page);
    await page.getByTestId('new-room-name').fill('Study');
    await page.getByTestId('add-room').click();
    const bar = page.getByRole('complementary', { name: 'Selected room' });
    await expect(bar.getByRole('heading', { name: 'Study' })).toBeVisible();
    await bar.getByLabel('Width (west to east)').fill('2.5');
    await bar.getByLabel('Width (west to east)').press('Enter');
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await deselect(page);

    // A floor above, with one room over the whole house for the stair to arrive in.
    await openMenu(page, 'floors');
    await page.getByRole('button', { name: 'Floor above', exact: true }).click();
    await page.keyboard.press('Escape');
    await openPanel(page, 'Build');
    await openRoomBySize(page);
    await page.getByTestId('new-room-name').fill('Upstairs');
    // Wide enough to be over the lounge, wherever the house's middle is.
    await page.getByLabel('Width (west to east)').fill('12');
    await page.getByLabel('Width (west to east)').press('Enter');
    await page.getByTestId('add-room').click();
    await expect(page.getByRole('complementary', { name: 'Selected room' }).getByRole('heading')).toHaveText(
      'Upstairs',
    );
    await deselect(page);
    // A gable roof over the top floor.
    await openPanel(page, 'Build');
    await buildGroups(page);
    await page.getByRole('button', { name: 'Gable (two slopes)' }).click();

    // A straight stair up to it: in the lounge, the first room where it fits (turned east to west).
    await floor(page, 'Ground floor');
    await view(page, 'Plan');
    await openPanel(page, 'Build');
    await buildGroups(page);
    await page.getByRole('button', { name: 'Straight', exact: true }).click();
    const stairBar = page.getByRole('complementary', { name: 'Selected stair' });
    await expect(stairBar.getByRole('heading', { name: 'Stair up to First floor' })).toBeVisible();
    await expect(stairBar.getByTestId('stair-facts')).toContainText('steps of');
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await scan(page);

    const reloaded = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/projects\/[^/]+\/house$/.test(r.url()),
    );
    await page.reload();
    const house = (await (await reloaded).json()) as {
      layout: { floors: unknown[]; stairs: { type: string }[]; roofs: { type: string }[] };
      rooms: { name: string }[];
    };
    expect(house.layout.floors).toHaveLength(2);
    expect(house.layout.stairs.map((s) => s.type)).toEqual(['straight']);
    expect(house.layout.roofs.length).toBeGreaterThan(0);
    expect(house.layout.roofs.every((r) => r.type === 'gable')).toBe(true);
    expect(house.rooms.map((r) => r.name).sort()).toEqual(['Kitchen', 'Lounge', 'Study', 'Upstairs']);
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await expect(plan(page).getByRole('button', { name: 'Stair up to First floor' })).toBeVisible();
    await plan(page)
      .getByRole('button', { name: /^Study, / })
      .focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('complementary', { name: 'Selected room' }).getByLabel('Width (west to east)'),
    ).toHaveValue(/^2\.5/);
  });

  test('a stair pressed on a new, empty top floor brings its landing, turns, moves to another room, and stays', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Stairs from the top');
    await openHouse(page);
    await openMenu(page, 'floors');
    await page.getByRole('button', { name: 'Floor above', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#sc-menu-floors')).toContainText('First floor');

    // The new floor has no room: the stair comes with a landing on it, and the message says so, in view.
    await openPanel(page, 'Build');
    await page.getByRole('button', { name: 'Spiral', exact: true }).click();
    const message = page.locator('.canvas .notice');
    await expect(message).toContainText('Landing was added on First floor');
    await expect(message).toBeInViewport({ ratio: 1 });
    await scan(page);

    // The stair stands on the floor below, which is shown, selected.
    const stairBar = page.getByRole('complementary', { name: 'Selected stair' });
    await expect(stairBar.getByRole('heading', { name: 'Stair up to First floor' })).toBeVisible();
    await expect(page.locator('#sc-menu-floors')).toContainText('Ground floor');
    // Turned from the side bar, or stood the other way round, but never refused.
    await stairBar.getByLabel('Type').selectOption('u');
    await stairBar.getByRole('button', { name: 'Turn 90°' }).click();
    await expect(message).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await deselect(page);

    // One step: undo takes the room and the stair away together, redo brings both back.
    await view(page, 'Plan');
    const stair = plan(page).getByRole('button', { name: /^Stair up to First floor/ });
    await expect(stair).toHaveCount(1);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(stair).toHaveCount(0);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(stair).toHaveCount(1);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await stair.focus();
    await page.keyboard.press('Enter');
    await stairBar.getByRole('button', { name: 'Delete stair' }).click();
    await expect(stair).toHaveCount(0);

    // From the top floor with a room, a press goes straight in, up from the floor below.
    await floor(page, 'First floor');
    await expect(plan(page).getByRole('button', { name: /^Landing, / })).toHaveCount(1);
    await openPanel(page, 'Build');
    await page.getByRole('button', { name: 'Spiral', exact: true }).click();
    await expect(page.locator('#sc-menu-floors')).toContainText('Ground floor');
    await expect(stair).toHaveCount(1);
  });

  test('walls are drawn inside a room, survive a reload, and can be removed (ADR-158)', async ({ page }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Inside walls');
    await openHouse(page);
    await openPanel(page, 'Build');
    await page.getByRole('button', { name: 'Draw walls' }).click();
    const lounge = plan(page).getByRole('button', { name: /^Lounge, / });
    await lounge.scrollIntoViewIfNeeded();
    const box = await lounge.boundingBox();
    if (!box) throw new Error('No lounge');
    const click = (fx: number, fy: number) =>
      page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await click(0.3, 0.3);
    await click(0.3, 0.7);
    await click(0.7, 0.7);
    const walls = plan(page).getByRole('button', { name: /^Inside wall \d of Lounge/ });
    await expect(walls).toHaveCount(2);
    await page.locator('sc-house-editor').getByRole('button', { name: 'Done', exact: true }).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await page.reload();
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await expect(walls).toHaveCount(2);
    await walls.first().focus();
    await page.keyboard.press('Enter');
    const bar = page.getByRole('complementary', { name: 'Selected wall' });
    await expect(bar.getByLabel('Length')).toBeVisible();
    await scan(page);
    await bar.getByRole('button', { name: 'Remove wall' }).click();
    await expect(walls).toHaveCount(1);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
  });

  test('removing the wall between two rooms makes them one, saved and undone; an outside wall is put back', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Open plan');
    await openHouse(page);
    await closePanel(page);
    await view(page, 'Plan');
    const shared = plan(page).getByRole('button', { name: /^Wall \d of .+, shared with / });
    const floors = plan(page).locator('polygon.floor');
    const saved = () => expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    const reload = async () => {
      await page.reload();
      await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
        timeout: 20_000,
      });
      await closePanel(page);
      await view(page, 'Plan');
    };
    const removeShared = async () => {
      await shared.focus();
      await page.keyboard.press('Enter');
      const wall = page.getByRole('complementary', { name: 'Selected wall' });
      await expect(wall.getByRole('button', { name: 'Remove wall' })).toBeVisible();
      await page.keyboard.press('Delete');
      await expect(page.getByText(/are now one room, .+\. Undo splits them again\./)).toBeVisible();
      await expect(floors).toHaveCount(1);
      await expect(shared).toHaveCount(0);
      await saved();
    };
    await expect(shared).toHaveCount(1);
    await removeShared();
    await scan(page);

    // Undone after its save: the room that had gone is saved again.
    await page.keyboard.press('Control+z');
    await expect(floors).toHaveCount(2);
    await expect(saveState(page)).not.toHaveText('Saved');
    await saved();
    await reload();
    await expect(floors).toHaveCount(2);
    await expect(shared).toHaveCount(1);

    await removeShared();
    await reload();
    await expect(floors).toHaveCount(1);

    const outside = plan(page).getByRole('button', { name: /^Wall \d of / });
    const gap = plan(page).getByRole('button', { name: /^Removed wall \d of / });
    const walls = await outside.count();
    await outside.first().focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Delete');
    await expect(page.getByText(/^Wall \d of .+ is removed\./)).toBeVisible();
    await saved();
    await gap.focus();
    await page.keyboard.press('Enter');
    await page
      .getByRole('complementary', { name: 'Selected door or window' })
      .getByRole('button', { name: 'Put the wall back' })
      .click();
    await expect(gap).toHaveCount(0);
    await expect(outside).toHaveCount(walls);
    await saved();
  });

  test('a room is deleted with the Delete key, after its question', async ({ page }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'One less');
    await openHouse(page);
    await closePanel(page);
    await view(page, 'Plan');
    await plan(page)
      .getByRole('button', { name: /^Lounge, / })
      .focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog', { name: /Delete/ });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await dialog.getByRole('button', { name: /^Delete/ }).click();
    await expect(plan(page).locator('polygon.floor')).toHaveCount(1);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
  });

  test('Proposal A covers the whole house, and compares with the current state', async ({ page }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Proposals');
    await openHouse(page);

    await openMenu(page, 'version');
    await page.getByRole('button', { name: 'New version' }).click();
    const dialog = page.getByRole('dialog', { name: 'New version of the house' });
    await expect(dialog.getByTestId('version-name')).toHaveValue('Proposal A');
    await dialog.getByRole('button', { name: 'Make version' }).click();
    await expect(page.getByTestId('house-version')).toHaveValue(/[0-9a-f-]{36}/);
    await expect(page.getByTestId('house-version').locator('option:checked')).toHaveText('Proposal A');

    // Sage outside walls in the proposal only.
    await openPanel(page, 'Finishes');
    await page.getByRole('tab', { name: 'Outside' }).click();
    await page.getByLabel('Outside walls').fill('#7a8f7b');
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await openMenu(page, 'version');
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page).toHaveURL(/\/house\/compare\?a=[0-9a-f-]{36}&b=[0-9a-f-]{36}$/, { timeout: 20_000 });
    await expect(page.locator('sc-house-view-3d .stage').first()).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    const outside = page.getByRole('region', { name: 'Outside' });
    await expect(outside.getByRole('row', { name: /Outside walls/ })).toContainText('#7A8F7B');
    await expect(page.getByRole('region', { name: 'Lounge' })).toContainText('The same in both.');
    await scan(page);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export image' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^proposals-current-state-vs-proposal-a-ground-floor.*\.png$/i);
    const bytes = await readFile(await file.path());
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    await test.info().attach(file.suggestedFilename(), { body: bytes, contentType: 'image/png' });
  });

  test('a two-floor house of 8 rooms and 150 items opens within the budget @desktop-only', async ({
    page,
  }) => {
    const email = await signedInUser(page);
    const projectId = await generatedHouse(page, email);

    // The app marks when the house is on screen and when every model has arrived, relative to navigation start.
    await page.goto(`/app/projects/${projectId}/house`);
    const stage = page.locator('sc-house-view-3d .stage');
    await expect(stage).toHaveAttribute('data-models', 'loaded', { timeout: 60_000 });
    const [shown, loaded] = await page.evaluate(() =>
      ['sc:house-shown', 'sc:planner-models'].map((m) =>
        Math.round(performance.getEntriesByName(m)[0]?.startTime ?? Number.NaN),
      ),
    );
    test.info().annotations.push({
      type: 'house load (2 floors, 8 rooms, 150 items)',
      description: `house shown ${shown} ms, every model loaded ${loaded} ms after navigation`,
    });
    await view(page, 'Plan');
    await expect(plan(page).locator('polygon.floor')).toHaveCount(4);
    await expect(plan(page).locator('g.item')).toHaveCount(76);
    // PLAN section 20.8: a typical house opens in under 5 seconds on a mid-range phone. Software WebGL here is far
    // slower than a phone's GPU at drawing, so this guards loading (data, code, building the house), not frame rate.
    expect(shown).toBeLessThan(5_000);
    expect(loaded).toBeLessThan(15_000);
  });
});
