import type { Locator, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expect, test } from './support/fixtures';
import {
  closePanel,
  deselect,
  drag,
  generatedHouse,
  openHouse,
  openMenu,
  phone,
  plan,
  PNG_SIGNATURE,
  press,
  saveState,
  signedInUser,
  view,
} from './support/house';
import { openPanel } from './support/planner';
import { scan, traceTwoRoomHouse } from './support/trace';

/** Phase 15 (PLAN section 21): the plot, the ground and the garden in the house editor, against the real API. */

/** A rectangle of the plan in plan millimetres (from the traced plan's corner, y down) and the shape drawn over it. */
interface Frame {
  readonly shape: Locator;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/**
 * Clicks (taps on a phone) the plan point given in plan millimetres, by where the frame's shape is on screen. The page
 * is scrolled first when the point is off screen (a phone's plan reaches below the fold).
 */
async function clickAt(page: Page, frame: Frame, x: number, y: number): Promise<void> {
  const at = async () => {
    const box = await frame.shape.boundingBox();
    if (!box) throw new Error('The frame is not on screen');
    return {
      sx: box.x + ((x - frame.x0) / (frame.x1 - frame.x0)) * box.width,
      sy: box.y + ((y - frame.y0) / (frame.y1 - frame.y0)) * box.height,
    };
  };
  let { sx, sy } = await at();
  const screen = page.viewportSize();
  if (screen && (sy < 80 || sy > screen.height - 40)) {
    await page.evaluate((by) => window.scrollBy(0, by), sy - screen.height / 2);
    ({ sx, sy } = await at());
  }
  if (phone()) await page.touchscreen.tap(sx, sy);
  else await page.mouse.click(sx, sy);
}

const outdoorPanel = (page: Page) => page.locator('sc-house-outdoor-panel');

/** Opens Outdoor and one of its pages by the tile's name, going back to the tiles first; returns the page's body. */
async function outdoorGroup(page: Page, name: RegExp): Promise<Locator> {
  await openPanel(page, 'Outdoor');
  const panel = outdoorPanel(page);
  const back = panel.getByRole('button', { name: 'Outdoor', exact: true });
  if (await back.isVisible()) await back.click();
  await panel.locator('button.tile').filter({ hasText: name }).click();
  return panel.locator('.body');
}

const drawingBar = (page: Page) => page.getByTestId('drawing-bar');

/**
 * Presses a drawing tool and waits for its bar: the bar and the closing side panel move the plan, so a point worked out
 * before they are on screen would land somewhere else.
 */
async function startDrawing(page: Page, tool: Locator): Promise<void> {
  await tool.click();
  await expect(drawingBar(page)).toBeVisible();
}

async function done(page: Page): Promise<void> {
  await page.getByTestId('drawing-done').click();
  await expect(drawingBar(page)).toHaveCount(0);
}

test.describe('Phase 15 outdoors', () => {
  // Tracing, then a software-rendered house and garden: one at a time per project (ADR-102), with room to spare.
  test.describe.configure({ mode: 'default', timeout: 180_000 });

  test('a sloped house: the plot traced over the plan, a tilt and a hill, a garden, and a chair moved outside', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Garden house', 'sloped');
    await openHouse(page);

    // The plot traced on the floor plan the house came from (the plan is 10 m x 8 m).
    const plot = await outdoorGroup(page, /^\s*Plot\s*$/);
    await plot.getByTestId('trace-plot').click();
    await expect(drawingBar(page)).toContainText("Click the plot's corners on the floor plan");
    const image: Frame = {
      shape: plan(page).getByTestId('plan-backdrop'),
      x0: 0,
      y0: 0,
      x1: 10_000,
      y1: 8000,
    };
    await expect(image.shape).toBeVisible();
    await image.shape.scrollIntoViewIfNeeded();
    for (const [x, y] of [
      [-3000, -3000],
      [12_000, -3000],
      [12_000, 8800],
      [-3000, 8800],
    ])
      await clickAt(page, image, x, y);
    await expect(drawingBar(page)).toContainText('(4 points)');
    await done(page);
    await expect(image.shape).toHaveCount(0);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await scan(page);

    // From here on, points are placed by where the plot is drawn.
    const site: Frame = {
      shape: plan(page).locator('polygon.plot').first(),
      x0: -3000,
      y0: -3000,
      x1: 12_000,
      y1: 8800,
    };

    // The ground: tilted down to the south, then a hill in the south-west corner.
    const ground = await outdoorGroup(page, /^\s*Ground\s*$/);
    await ground.getByLabel('Falls towards the').selectOption({ label: 'south' });
    await ground.getByRole('button', { name: 'Tilt the plot' }).click();
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await startDrawing(
      page,
      (await outdoorGroup(page, /^\s*Ground\s*$/)).getByRole('button', { name: 'Hill', exact: true }),
    );
    await expect(drawingBar(page)).toContainText('Click the middle of the hill');
    await clickAt(page, site, -1500, 7300);
    await expect(drawingBar(page)).toHaveCount(0);
    await expect(plan(page).locator('[data-height]').first()).toBeAttached();

    // A lawn to the south-east, a gravel path between it and the pond, a picket fence along the north with a gate.
    await startDrawing(
      page,
      (await outdoorGroup(page, /^\s*Surfaces\s*$/)).getByRole('button', { name: 'Lawn', exact: true }),
    );
    await clickAt(page, site, 9500, 6500);
    await expect(plan(page).getByRole('button', { name: 'Lawn', exact: true })).toBeVisible();

    await startDrawing(
      page,
      (await outdoorGroup(page, /Paths and driveways/)).getByRole('button', { name: 'Gravel', exact: true }),
    );
    await clickAt(page, site, 5000, 5000);
    await clickAt(page, site, 5000, 8300);
    await done(page);
    // A straight line has no area, so lines are counted rather than checked for visibility.
    await expect(plan(page).getByRole('button', { name: /^Gravel path, 3\.30 m long/ })).toHaveCount(1);

    await startDrawing(
      page,
      (await outdoorGroup(page, /Fences, walls and hedges/)).getByTestId('draw-fence'),
    );
    await clickAt(page, site, -2500, -2500);
    await clickAt(page, site, 11_500, -2500);
    await done(page);
    const fence = plan(page).getByRole('button', { name: /fence, 14\.00 m long/i });
    await expect(fence).toHaveCount(1);
    await closePanel(page);
    await press(page, fence);
    const bar = page.getByRole('complementary', { name: 'Selected garden feature' });
    await bar.getByTestId('add-gate').click();
    await expect(fence).toHaveAccessibleName(/14\.00 m long, 1 gate/);
    await deselect(page);

    // A pond south-west of the house, and an oak tree wherever there is room.
    await startDrawing(
      page,
      (await outdoorGroup(page, /Pools and water/)).getByRole('button', { name: 'Pond', exact: true }),
    );
    await clickAt(page, site, 2500, 6500);
    await expect(plan(page).getByRole('button', { name: 'Pond', exact: true })).toBeVisible();
    const trees = await outdoorGroup(page, /^\s*Trees\s*$/);
    await trees
      .getByRole('button', { name: /^Add .*Oak tree/i })
      .first()
      .click();
    await expect(plan(page).getByRole('button', { name: /Oak tree in the garden/i })).toHaveCount(1);
    await deselect(page);

    // A chair from the lounge, dragged out onto the lawn.
    await openPanel(page, 'Search');
    await page.getByLabel('Search furniture and building parts').fill('chair');
    await page
      .getByRole('button', { name: /^Add .*chair/i })
      .first()
      .click();
    await deselect(page);
    await closePanel(page);
    const indoors = plan(page).getByRole('button', { name: /chair in (Lounge|Kitchen)/i });
    await expect(indoors).toHaveCount(1);
    await drag(page, indoors, plan(page).getByRole('button', { name: 'Lawn', exact: true }));
    await expect(plan(page).getByRole('button', { name: /chair in the garden/i })).toHaveCount(1);
    await expect(page.getByText(/needs? attention: outlined in red/)).toHaveCount(0);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await scan(page);

    // In 3D and in the walkthrough the garden draws (software WebGL: this checks it builds, not how it looks).
    await view(page, '3D');
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready');
    await view(page, 'Walk');
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready');

    // Everything is the house's after a reload: the plot and ground for every version, the garden for this one.
    const houseRead = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/projects\/[^/]+\/house$/.test(r.url()),
    );
    const versionRead = page.waitForResponse(
      (r) => r.request().method() === 'GET' && /\/api\/v1\/house-versions\/[0-9a-f-]{36}$/.test(r.url()),
    );
    await page.reload();
    const house = (await (await houseRead).json()) as {
      layout: {
        schemaVersion: number;
        plot: { outline: { x: number; y: number }[]; ground: { mode: string; points: unknown[] } };
      };
    };
    const version = (await (await versionRead).json()) as {
      garden: {
        surfaces: { material: string }[];
        paths: { material: string }[];
        fences: { style: string; gates: unknown[] }[];
        pools: { kind: string }[];
        items: unknown[];
      };
    };
    expect(house.layout.schemaVersion).toBe(2);
    // House millimetres are y up: the plan's (x, y) is (x, -y).
    expect(house.layout.plot.outline).toHaveLength(4);
    expect(house.layout.plot.outline).toEqual(
      expect.arrayContaining([
        { x: -3000, y: 3000 },
        { x: 12_000, y: 3000 },
        { x: 12_000, y: -8800 },
        { x: -3000, y: -8800 },
      ]),
    );
    expect(house.layout.plot.ground.mode).toBe('sloped');
    expect(house.layout.plot.ground.points.length).toBeGreaterThan(0);
    expect(version.garden.surfaces.map((s) => s.material)).toEqual(['lawn']);
    expect(version.garden.paths.map((p) => p.material)).toEqual(['gravel']);
    expect(version.garden.fences.map((f) => [f.style, f.gates.length])).toEqual([['picket', 1]]);
    expect(version.garden.pools.map((p) => p.kind)).toEqual(['pond']);
    expect(version.garden.items).toHaveLength(2);
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    await view(page, 'Plan');
    await expect(plan(page).getByRole('button', { name: /chair in the garden/i })).toHaveCount(1);
    await expect(saveState(page)).toHaveText('All changes saved');
  });

  test('Proposal A with a pool on a larger plot, compared with the current state and exported', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Pool proposal');
    await openHouse(page);

    // The plot, typed 30 m x 30 m round the house: shared by every version.
    const plot = await outdoorGroup(page, /^\s*Plot\s*$/);
    for (const label of ['Width (west to east)', 'Depth (south to north)']) {
      await plot.getByLabel(label).fill('30');
      await plot.getByLabel(label).press('Enter');
    }
    await expect(plot.getByTestId('plot-area')).toContainText('900');
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await openMenu(page, 'version');
    await page.getByRole('button', { name: 'New version' }).click();
    const dialog = page.getByRole('dialog', { name: 'New version of the house' });
    await dialog.getByRole('button', { name: 'Make version' }).click();
    await expect(page.getByTestId('house-version').locator('option:checked')).toHaveText('Proposal A');

    // A pool (4 m x 8 m with a 1 m surround) in the south-west of the plot, in the proposal only.
    await view(page, 'Plan');
    const site: Frame = {
      shape: plan(page).locator('polygon.plot').first(),
      x0: 0,
      y0: 0,
      x1: 30_000,
      y1: 30_000,
    };
    await startDrawing(page, (await outdoorGroup(page, /Pools and water/)).getByTestId('add-pool'));
    await clickAt(page, site, 6000, 22_500);
    await expect(plan(page).getByRole('button', { name: 'Pool', exact: true })).toBeVisible();
    await expect(page.getByText(/needs? attention: outlined in red/)).toHaveCount(0);
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });

    await openMenu(page, 'version');
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page).toHaveURL(/\/house\/compare\?a=[0-9a-f-]{36}&b=[0-9a-f-]{36}$/, { timeout: 20_000 });
    await expect(page.locator('sc-house-view-3d .stage').first()).toHaveAttribute('data-state', 'ready', {
      timeout: 20_000,
    });
    const outside = page.getByRole('region', { name: 'Outside' });
    await expect(outside.getByRole('row', { name: /^Pool/ })).toContainText('None');
    await expect(outside.getByRole('row', { name: /^Pool/ })).toContainText('Added');
    await scan(page);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export image' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^pool-proposal-current-state-vs-proposal-a-ground-floor.*\.png$/i,
    );
    const bytes = await readFile(await file.path());
    expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    await test.info().attach(file.suggestedFilename(), { body: bytes, contentType: 'image/png' });
  });

  test('a sloped 30 m x 40 m plot with 150 outdoor items opens within the house budget @desktop-only', async ({
    page,
  }) => {
    const email = await signedInUser(page);
    const projectId = await generatedHouse(page, email, true);

    await page.goto(`/app/projects/${projectId}/house`);
    const stage = page.locator('sc-house-view-3d .stage');
    await expect(stage).toHaveAttribute('data-models', 'loaded', { timeout: 60_000 });
    const [shown, loaded] = await page.evaluate(() =>
      ['sc:house-shown', 'sc:planner-models'].map((m) =>
        Math.round(performance.getEntriesByName(m)[0]?.startTime ?? Number.NaN),
      ),
    );
    test.info().annotations.push({
      type: 'house and garden load (8 rooms, 150 items; sloped plot, 150 outdoor items, 60 m fence, a pool)',
      description: `house shown ${shown} ms, every model loaded ${loaded} ms after navigation`,
    });
    await view(page, 'Plan');
    // 76 items in the ground-floor rooms and 150 in the garden.
    await expect(plan(page).locator('g.item')).toHaveCount(226);
    await expect(plan(page).getByRole('button', { name: /^Picket fence, 30\.00 m long/ })).toHaveCount(2);
    // The same budget as the house alone (PLAN sections 20.8 and 21.9): loading, not frame rate, under software WebGL.
    expect(shown).toBeLessThan(5_000);
    expect(loaded).toBeLessThan(15_000);
  });
});
