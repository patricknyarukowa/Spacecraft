import type { Locator, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { newAccount, PASSWORD, signIn } from './support/accounts';
import { expect, test } from './support/fixtures';
import { openPanel } from './support/planner';
import { scan, traceTwoRoomHouse } from './support/trace';

/** Phase 14 (PLAN section 20): the house editor, against the real API. */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const saveState = (page: Page) => page.getByTestId('save-state');
const plan = (page: Page) => page.locator('sc-house-plan-view');
const phone = () => test.info().project.name.startsWith('mobile');

async function signedInUser(page: Page): Promise<string> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.getByRole('banner').waitFor();
  return email;
}

/** From the project page: Open house, then wait for the 3D view. */
async function openHouse(page: Page): Promise<void> {
  await page.getByTestId('open-house').click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}\/house$/, { timeout: 20_000 });
  await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
    timeout: 20_000,
  });
}

async function view(page: Page, name: '3D' | 'Walk' | 'Plan'): Promise<void> {
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name, exact: true }).click();
}

/** The floor tabs on a wide screen, the floor menu on a phone. */
async function floor(page: Page, name: string): Promise<void> {
  const menu = page.getByTestId('floor-menu');
  if (await menu.isVisible()) await menu.selectOption({ label: name });
  else await page.getByRole('tablist', { name: 'Floor' }).getByRole('tab', { name, exact: true }).click();
}

/** Presses the middle of an SVG shape, with a tap on the phone projects. */
async function press(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('Nothing to press');
  if (phone()) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Drags from the middle of one shape to the middle of another with the mouse (pointer events, in steps). */
async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  await to.scrollIntoViewIfNeeded();
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error('Nothing to drag');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

/** On a phone the toolbar's version, units and export controls, and the floor's options, are folded away. */
async function unfold(page: Page, name: 'Versions and more' | 'Floor options'): Promise<void> {
  const toggle = page.getByRole('button', { name, exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
}

/** Closes the side bar (a bottom sheet on the phone) so the panels and plan are reachable again. */
async function deselect(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close the side bar' });
  if (await close.isVisible()) await close.click();
}

/** Closes the open rail panel, if any, to give the plan the room. */
async function closePanel(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close the panel' });
  if (await close.isVisible()) await close.click();
}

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
  });

  test('a room added in 3D and sized; a floor, a straight stair and a gable roof survive a reload', async ({
    page,
  }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Two storeys');
    await openHouse(page);

    // In 3D: a new room next to the others, then its exact width typed in the side bar.
    await openPanel(page, 'Build');
    await page.getByTestId('new-room-name').fill('Study');
    await page.getByTestId('add-room').click();
    const bar = page.getByRole('complementary', { name: 'Selected room' });
    await expect(bar.getByRole('heading', { name: 'Study' })).toBeVisible();
    await bar.getByLabel('Width (west to east)').fill('2.5');
    await bar.getByLabel('Width (west to east)').press('Enter');
    await expect(saveState(page)).toHaveText('Saved', { timeout: 15_000 });
    await deselect(page);

    // A floor above, with one room over the whole house for the stair to arrive in.
    await unfold(page, 'Floor options');
    await page.getByRole('button', { name: 'Floor above' }).click();
    await openPanel(page, 'Build');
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
    await page.getByRole('button', { name: 'Gable (two slopes)' }).click();

    // A straight stair up to it: in the lounge, the first room where it fits (turned east to west).
    await floor(page, 'Ground floor');
    await view(page, 'Plan');
    await openPanel(page, 'Build');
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

  test('Proposal A covers the whole house, and compares with the current state', async ({ page }) => {
    await signedInUser(page);
    await traceTwoRoomHouse(page, 'Proposals');
    await openHouse(page);

    await unfold(page, 'Versions and more');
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

/**
 * Makes the budget house through the API, as the app would (signed in with fetch from the page, so same-origin rules
 * apply): two floors of four 4 m x 3 m rooms, 150 small catalogue items between them. Returns the project id.
 */
async function generatedHouse(page: Page, email: string): Promise<string> {
  // RoomGeometry v1 and SceneDocument v2 as the planner writes them (the E2E project imports no libraries).
  const corners = [
    [0, 0],
    [4000, 0],
    [4000, 3000],
    [0, 3000],
  ].map(([x, y], i) => ({ id: `c${i + 1}`, x, y }));
  const room = {
    schemaVersion: 1,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm: 2500,
    corners,
    walls: corners.map((c, i) => ({
      id: `w${i + 1}`,
      from: c.id,
      to: corners[(i + 1) % 4].id,
      thicknessMm: 100,
    })),
    openings: [],
  };
  const scene = {
    schemaVersion: 2,
    finishes: {
      wallDefault: { kind: 'photo', colour: '#F2EEE8', sheen: 'matte' },
      walls: {},
      floor: { materialId: 'oak', rotationDeg: 0 },
      ceiling: { colour: '#FFFFFF' },
    },
    items: [],
    lighting: { mode: 'day' },
  };
  return page.evaluate(
    async ({ email, password, room, scene }) => {
      const json = async (path: string, init: RequestInit = {}, token?: string) => {
        const response = await fetch(path, {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });
        if (!response.ok)
          throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${await response.text()}`);
        return response.json();
      };
      const login = await json('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, client: 'web' }),
      });
      const token: string = login.session.accessToken;
      const project = await json(
        '/api/v1/projects',
        {
          method: 'POST',
          body: JSON.stringify({ name: 'Budget house', type: 'house', description: null, templateId: null }),
        },
        token,
      );
      const house = await json(`/api/v1/projects/${project.id}/house`, {}, token);
      const catalogue = (await json('/api/v1/catalogue/items?page=1&pageSize=100', {}, token)).items.filter(
        (c: { category: string; widthMm: number; depthMm: number }) =>
          c.category !== 'construction' && c.widthMm <= 600 && c.depthMm <= 600,
      );
      let n = 0;
      const created = [];
      for (let level = 0; level < 2; level++) {
        for (let i = 0; i < 4; i++) {
          const count = n < 140 ? 19 : 150 - n;
          const items = [];
          for (let k = 0; k < count && n < 150; k++, n++) {
            const c = catalogue[n % catalogue.length];
            items.push({
              id: `i${k + 1}`,
              catalogueItemId: c.id,
              variant: null,
              position: {
                x: 500 + (k % 5) * 700,
                y: 500 + Math.floor(k / 5) * 650,
                elevationMm: c.elevationMm ?? 0,
              },
              rotationDeg: 0,
              dimensionsMm: { w: c.widthMm, d: c.depthMm, h: c.heightMm },
              locked: false,
            });
          }
          created.push({
            key: `r${level}${i}`,
            name: `Room ${level}-${i + 1}`,
            floorLevel: level,
            planXMm: i * 4100,
            planYMm: 0,
            planRotationDeg: 0,
            geometry: room,
            scene: { ...scene, items },
          });
        }
      }
      const current = house.versions.find((v: { isCurrentState: boolean }) => v.isCurrentState);
      await json(
        `/api/v1/projects/${project.id}/house`,
        {
          method: 'PUT',
          body: JSON.stringify({
            versionId: current.id,
            layout: {
              ...house.layout,
              floors: [
                { level: 0, name: 'Ground floor', heightMm: 2800 },
                { level: 1, name: 'First floor', heightMm: 2800 },
              ],
            },
            layoutVersion: house.layoutVersion,
            finishes: null,
            finishesVersion: null,
            created,
            rooms: [],
            scenes: [],
            deleted: [],
          }),
        },
        token,
      );
      return project.id as string;
    },
    { email, password: PASSWORD, room, scene },
  );
}
