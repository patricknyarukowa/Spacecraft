import type { Page } from '@playwright/test';
import { PASSWORD } from './accounts';

type Opening = Record<string, unknown>;

/**
 * A finished two-floor house made through the API for the export tests: eight furnished rooms joined by shared walls,
 * doors, windows, a stair, a gable roof, and a plot with a lawn, a path, a pool and a hedge. Returns the project's id.
 */
export async function showHouse(page: Page, email: string): Promise<string> {
  const opening = (id: string, wallId: string, type: string, offsetMm: number, widthMm: number): Opening => ({
    id,
    wallId,
    type,
    offsetMm,
    widthMm,
    heightMm: type === 'window' ? 1200 : 2040,
    sillMm: type === 'window' ? 900 : 0,
    door: type === 'door' ? { hinge: 'left', swing: 'in' } : null,
    style: type === 'window' ? 'casement' : 'single',
  });
  // Walls run anticlockwise: w1 south, w2 east, w3 north, w4 west.
  const room = (
    key: string,
    name: string,
    level: number,
    x: number,
    y: number,
    w: number,
    d: number,
    openings: Opening[],
    wants: string[],
  ) => {
    const corners = [
      [0, 0],
      [w, 0],
      [w, d],
      [0, d],
    ].map(([cx, cy], i) => ({ id: `c${i + 1}`, x: cx, y: cy }));
    return {
      key,
      name,
      floorLevel: level,
      planXMm: x,
      planYMm: -y,
      planRotationDeg: 0,
      geometry: {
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
        openings,
      },
      wants,
    };
  };
  const rooms = [
    room(
      'r1',
      'Living room',
      0,
      0,
      0,
      5500,
      4500,
      [
        opening('o1', 'w1', 'window', 600, 1800),
        opening('o2', 'w1', 'door', 3800, 900),
        opening('o3', 'w3', 'door', 700, 800),
      ],
      ['Sofa', 'Coffee table', 'Floor lamp', 'Rectangular rug', 'Television'],
    ),
    room(
      'r2',
      'Kitchen',
      0,
      5600,
      0,
      4000,
      4500,
      [opening('o1', 'w1', 'window', 1200, 1500), opening('o2', 'w4', 'door', 1500, 800)],
      ['Fridge', 'Dining table', 'Dining chair', 'Kitchen counter'],
    ),
    room('r3', 'Hall', 0, 0, 4600, 5500, 3400, [opening('o1', 'w3', 'window', 3600, 1200)], []),
    room(
      'r4',
      'Bathroom',
      0,
      5600,
      4600,
      4000,
      3400,
      [opening('o1', 'w4', 'door', 400, 800), opening('o2', 'w2', 'window', 1200, 900)],
      ['Bath', 'Toilet', 'Basin'],
    ),
    room(
      'r5',
      'Main bedroom',
      1,
      0,
      0,
      5500,
      4500,
      [opening('o1', 'w1', 'window', 1800, 1800), opening('o2', 'w3', 'door', 700, 800)],
      ['Double bed', 'Wardrobe', 'Bedside table'],
    ),
    room(
      'r6',
      'Kids’ room',
      1,
      5600,
      0,
      4000,
      4500,
      [opening('o1', 'w1', 'window', 1200, 1500), opening('o2', 'w3', 'door', 2800, 800)],
      ['Single bed', 'Desk'],
    ),
    room('r7', 'Landing', 1, 0, 4600, 5500, 3400, [], []),
    room(
      'r8',
      'Study',
      1,
      5600,
      4600,
      4000,
      3400,
      [opening('o1', 'w4', 'door', 400, 800), opening('o2', 'w2', 'window', 1200, 900)],
      ['Desk', 'Bookcase'],
    ),
  ];
  return page.evaluate(
    async ({ email, password, rooms }) => {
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
          body: JSON.stringify({ name: 'Rose Cottage', type: 'house', description: null, templateId: null }),
        },
        token,
      );
      const house = await json(`/api/v1/projects/${project.id}/house`, {}, token);
      const page1 = await json('/api/v1/catalogue/items?page=1&pageSize=100', {}, token);
      const page2 = await json('/api/v1/catalogue/items?page=2&pageSize=100', {}, token);
      const catalogue = [...page1.items, ...page2.items] as {
        id: string;
        name: string;
        widthMm: number;
        depthMm: number;
        heightMm: number;
      }[];
      const created = rooms.map(({ wants, ...r }) => {
        const w = r.geometry.corners[2].x;
        const d = r.geometry.corners[2].y;
        // Along the back wall, then the side wall: apart, inside, and clear of the doors.
        let x = 300;
        const items = wants.flatMap((name, i) => {
          const c =
            catalogue.find((k) => k.name === name) ??
            catalogue.find((k) => k.name.toLowerCase().includes(name.toLowerCase().split(' ')[0]));
          if (!c) return [];
          const at =
            i < 2
              ? { x: w - 300 - c.widthMm / 2, y: i === 0 ? d - 100 - c.depthMm / 2 : 1200 }
              : { x: x + c.widthMm / 2, y: d / 2 - 300 };
          if (i >= 2) x += c.widthMm + 200;
          return [
            {
              id: `i${i + 1}`,
              catalogueItemId: c.id,
              variant: null,
              position: { ...at, elevationMm: 0 },
              rotationDeg: 0,
              dimensionsMm: { w: c.widthMm, d: c.depthMm, h: c.heightMm },
              locked: false,
            },
          ];
        });
        return {
          ...r,
          scene: {
            schemaVersion: 2,
            finishes: {
              wallDefault: { kind: 'paint', colour: '#F2EEE8', sheen: 'matte' },
              walls: {},
              floor: { materialId: 'oak', rotationDeg: 0 },
              ceiling: { colour: '#FFFFFF' },
            },
            items,
            lighting: { mode: 'day' },
          },
        };
      });
      const current = house.versions.find((v: { isCurrentState: boolean }) => v.isCurrentState);
      const { version } = await json(`/api/v1/house-versions/${current.id}`, {}, token);
      const rect = (x0: number, y0: number, x1: number, y1: number) => [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ];
      await json(
        `/api/v1/projects/${project.id}/house`,
        {
          method: 'PUT',
          body: JSON.stringify({
            versionId: current.id,
            layout: {
              ...house.layout,
              schemaVersion: 2,
              floors: [
                { level: 0, name: 'Ground floor', heightMm: 2800 },
                { level: 1, name: 'First floor', heightMm: 2800 },
              ],
              stairs: [
                {
                  id: 's1',
                  level: 0,
                  type: 'straight',
                  x: 2900,
                  y: 7350,
                  rotationDeg: 270,
                  widthMm: 900,
                  turn: 'left',
                  handrails: 'both',
                  colour: '#B08D62',
                },
              ],
              roofs: [
                {
                  id: 'f1',
                  level: 1,
                  type: 'gable',
                  x: 4800,
                  y: 4000,
                  widthMm: 9800,
                  depthMm: 8200,
                  rotationDeg: 0,
                  pitchDeg: 30,
                  overhangMm: 300,
                },
              ],
              plot: {
                outline: rect(-5000, -8000, 17000, 13000),
                ground: { mode: 'flat', cover: 'grass', areas: [], points: [] },
              },
            },
            layoutVersion: house.layoutVersion,
            finishes: null,
            finishesVersion: version,
            created,
            rooms: [],
            scenes: [],
            deleted: [],
            garden: {
              schemaVersion: 1,
              surfaces: [
                {
                  id: 'su1',
                  material: 'paving-sandstone',
                  outline: rect(0, 8300, 6000, 11500),
                  raisedMm: 0,
                  edging: false,
                },
              ],
              paths: [
                {
                  id: 'pa1',
                  material: 'gravel',
                  points: [
                    { x: 4250, y: -300 },
                    { x: 4250, y: -7800 },
                  ],
                  widthMm: 1200,
                },
              ],
              fences: [
                {
                  id: 'fe1',
                  style: 'hedge',
                  points: [
                    { x: -4800, y: 12700 },
                    { x: 16800, y: 12700 },
                  ],
                  heightMm: 1200,
                  colour: '#6F8F62',
                  gates: [],
                },
              ],
              pools: [
                {
                  id: 'po1',
                  kind: 'pool',
                  shape: 'rectangle',
                  x: 13500,
                  y: 3000,
                  widthMm: 3500,
                  lengthMm: 7000,
                  rotationDeg: 0,
                  outline: [],
                  depthMm: 1500,
                  deepEndMm: null,
                  surroundMm: 800,
                  surround: 'paving-sandstone',
                  rimMm: 0,
                },
              ],
              items: [],
            },
          }),
        },
        token,
      );
      return project.id as string;
    },
    { email, password: PASSWORD, rooms },
  );
}
