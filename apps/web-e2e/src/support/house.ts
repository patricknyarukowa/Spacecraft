import type { Locator, Page } from '@playwright/test';
import { newAccount, PASSWORD, signIn } from './accounts';
import { expect, test } from './fixtures';

/** The house editor's E2E helpers (Phase 14 and 15), against the real API. */

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const saveState = (page: Page) => page.getByTestId('save-state');
export const plan = (page: Page) => page.locator('sc-house-plan-view');
export const phone = () => test.info().project.name.startsWith('mobile');

export async function signedInUser(page: Page): Promise<string> {
  const email = await newAccount(page);
  await signIn(page, email);
  await expect(page).toHaveURL(/\/app\/projects$/);
  await page.getByRole('banner').waitFor();
  return email;
}

/** From the project page: Open house, then wait for the 3D view. */
export async function openHouse(page: Page): Promise<void> {
  await page.getByTestId('open-house').click();
  await expect(page).toHaveURL(/\/app\/projects\/[0-9a-f-]{36}\/house$/, { timeout: 20_000 });
  await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-state', 'ready', {
    timeout: 20_000,
  });
}

export async function view(page: Page, name: '3D' | 'Walk' | 'Plan'): Promise<void> {
  await page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name, exact: true }).click();
}

/** Picks a floor in the toolbar's Floors menu, which closes on it. */
export async function floor(page: Page, name: string): Promise<void> {
  await openMenu(page, 'floors');
  await page.getByRole('tablist', { name: 'Floor' }).getByRole('tab', { name, exact: true }).click();
}

/** Presses the middle of an SVG shape, with a tap on the phone projects. */
export async function press(page: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('Nothing to press');
  if (phone()) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Drags from the middle of one shape to the middle of another with the mouse (pointer events, in steps). */
export async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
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

/** Opens one of the house editor's toolbar menus (ADR-157), leaving it open if it already is. */
export async function openMenu(page: Page, menu: 'floors' | 'view' | 'version' | 'more'): Promise<void> {
  const button = page.locator(`#sc-menu-${menu}`);
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

/** Build's "Exact size" page: its name, shape and lengths (ADR-157). */
export async function openRoomBySize(page: Page): Promise<void> {
  if ((await page.getByTestId('new-room-name').count()) === 0)
    await page.locator('sc-house-build-panel').getByRole('button', { name: 'Exact size' }).click();
}

/** Back to Build's groups from a page. */
export async function buildGroups(page: Page): Promise<void> {
  const back = page.locator('sc-house-build-panel').getByRole('button', { name: 'Build', exact: true });
  if (await back.isVisible()) await back.click();
}

/** Closes the side bar (a bottom sheet on the phone) so the panels and plan are reachable again. */
export async function deselect(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close the side bar' });
  if (await close.isVisible()) await close.click();
}

/** Closes the open rail panel, if any, to give the plan the room. */
export async function closePanel(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close the panel' });
  if (await close.isVisible()) await close.click();
}

/**
 * Makes the budget house through the API, as the app would (signed in with fetch from the page, so same-origin rules
 * apply): two floors of four 4 m x 3 m rooms, 150 small catalogue items between them. With `outdoor`, the plot and
 * garden of PLAN section 21.9 as well: a sloped 30 m x 40 m plot, 150 outdoor items (60 of them trees), 60 m of fence,
 * a pool and two paths. Returns the project id.
 */
export async function generatedHouse(page: Page, email: string, outdoor = false): Promise<string> {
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
    async ({ email, password, room, scene, outdoor }) => {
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
      // The rooms run east from 0,0 and 3 m south (the plan's y is down); the plot reaches well past them.
      let plot = null;
      let garden = null;
      let finishesVersion = null;
      if (outdoor) {
        plot = {
          outline: [
            { x: -7000, y: -20000 },
            { x: 23000, y: -20000 },
            { x: 23000, y: 20000 },
            { x: -7000, y: 20000 },
          ],
          ground: {
            mode: 'sloped',
            cover: 'grass',
            areas: [],
            points: [
              [-7000, -20000, -2000],
              [23000, -20000, -1000],
              [23000, 20000, 3000],
              [-7000, 20000, 2000],
              [8000, 14000, 4000],
            ].map(([x, y, heightMm], i) => ({ id: `h${i + 1}`, x, y, heightMm })),
          },
        };
        const outdoorItems = (
          await json('/api/v1/catalogue/items?category=outdoor&page=1&pageSize=100', {}, token)
        ).items as { id: string; name: string; widthMm: number; depthMm: number; heightMm: number }[];
        const trees = outdoorItems.filter((c) => /tree/i.test(c.name));
        const others = outdoorItems.filter((c) => !/tree|pool|pond/i.test(c.name));
        // 15 columns, 2 m apart, in five rows north of the house and five south of it: 150 places.
        const places: [number, number][] = [];
        for (const y of [7000, 9500, 12000, 15000, 17500, -7000, -9500, -12000, -15000, -17500])
          for (let col = 0; col < 15; col++) places.push([-6000 + col * 2000, y]);
        const items = places.map(([x, y], k) => {
          const c = k < 60 ? trees[k % trees.length] : others[k % others.length];
          return {
            id: `g${k + 1}`,
            catalogueItemId: c.id,
            variant: null,
            position: { x, y, elevationMm: 0 },
            rotationDeg: 0,
            dimensionsMm: { w: c.widthMm, d: c.depthMm, h: c.heightMm },
            locked: false,
          };
        });
        garden = {
          schemaVersion: 1,
          surfaces: [],
          paths: [
            {
              id: 'pa1',
              material: 'gravel',
              points: [
                { x: 0, y: 5000 },
                { x: 22000, y: 5000 },
              ],
              widthMm: 1200,
            },
            {
              id: 'pa2',
              material: 'paving-sandstone',
              points: [
                { x: 0, y: -5000 },
                { x: 22000, y: -5000 },
              ],
              widthMm: 1200,
            },
          ],
          fences: [19500, -19500].map((y, i) => ({
            id: `fe${i + 1}`,
            style: 'picket',
            points: [
              { x: -7000, y },
              { x: 23000, y },
            ],
            heightMm: 1200,
            colour: '#FFFFFF',
            gates: [],
          })),
          pools: [
            {
              id: 'po1',
              kind: 'pool',
              shape: 'rectangle',
              x: -3500,
              y: 0,
              widthMm: 4000,
              lengthMm: 8000,
              rotationDeg: 0,
              outline: [],
              depthMm: 1500,
              deepEndMm: null,
              surroundMm: 1000,
              surround: 'paving-sandstone',
              rimMm: 0,
            },
          ],
          items,
        };
        finishesVersion = (await json(`/api/v1/house-versions/${current.id}`, {}, token)).version;
      }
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
              ...(plot ? { schemaVersion: 2, plot } : {}),
            },
            layoutVersion: house.layoutVersion,
            finishes: null,
            finishesVersion,
            created,
            rooms: [],
            scenes: [],
            deleted: [],
            garden,
          }),
        },
        token,
      );
      return project.id as string;
    },
    { email, password: PASSWORD, room, scene, outdoor },
  );
}
