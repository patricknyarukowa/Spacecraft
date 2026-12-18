import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { buildGeometry, DEFAULT_HOUSE_FINISHES, emptyScene, placedPolygon } from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import type {
  CatalogueItemResponse,
  HouseResponse,
  HouseRoomResponse,
  HouseVersionResponse,
  HouseVersionSummary,
  SaveHouseRequest,
  SaveHouseResponse,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HouseEditor } from './house-editor';
import { HouseEditorStore } from './house-editor.store';
import { houseRingActions, houseRingName, houseRingPoints, houseRingShape } from './house-ring';

// jsdom has no WebGL: the 3D view must fall back without taking the page down.
vi.mock('@spacecraft/planner/three', () => ({
  HouseView: class {
    constructor() {
      throw new Error('WebGL is not available');
    }
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const LAMP = {
  id: 'c-lamp',
  name: 'Floor lamp',
  category: 'decor',
  widthMm: 400,
  depthMm: 400,
  heightMm: 1600,
  elevationMm: 0,
  minScale: 0.5,
  maxScale: 1.5,
  variants: [],
  licence: 'CC0-1.0',
  attribution: null,
  sourceUrl: null,
  modelUrl: null,
  modelBytes: 0,
  thumbnailUrl: null,
  isActive: true,
  createdAt: '2026-12-18T10:00:00Z',
  updatedAt: '2026-12-18T10:00:00Z',
  version: 'c1',
} as unknown as CatalogueItemResponse;

const TREE = {
  ...LAMP,
  id: '0193a4f0-0000-7000-8000-c00000000191',
  name: 'Oak tree',
  category: 'outdoor',
  widthMm: 3000,
  depthMm: 3000,
  heightMm: 6000,
} as unknown as CatalogueItemResponse;

const summary = (id: string, name: string, current: boolean): HouseVersionSummary =>
  ({
    id,
    name,
    isCurrentState: current,
    itemCount: 0,
    duplicatedFromId: null,
    thumbnailUrl: null,
    createdAt: '2026-12-18T10:00:00Z',
    updatedAt: '2026-12-18T10:00:00Z',
    version: `${id}-f1`,
  }) as HouseVersionSummary;

function houseRoom(id: string, name: string, x: number): HouseRoomResponse {
  return {
    id,
    name,
    floorLevel: 0,
    planXMm: x,
    planYMm: 0,
    planRotationDeg: 0,
    placed: true,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
    floorPlanId: null,
    version: `${id}-v1`,
  } as HouseRoomResponse;
}

function versionOf(id: string, name: string): HouseVersionResponse {
  return {
    id,
    projectId: 'p1',
    name,
    isCurrentState: id === 'v1',
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: { schemaVersion: 1, surfaces: [], paths: [], fences: [], pools: [], items: [] },
    rooms: [
      { roomId: 'a', designId: `d-a-${id}`, scene: emptyScene(), version: 'dv1' },
      { roomId: 'b', designId: `d-b-${id}`, scene: emptyScene(), version: 'dv1' },
    ],
    catalogue: [],
    createdAt: '2026-12-18T10:00:00Z',
    updatedAt: '2026-12-18T10:00:00Z',
    version: `${id}-f1`,
  } as HouseVersionResponse;
}

function apiMock() {
  const house: HouseResponse = {
    projectId: 'p1',
    projectName: 'Home',
    layout: {
      schemaVersion: 1,
      floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
      stairs: [],
      roofs: [],
    },
    layoutVersion: 'l1',
    rooms: [houseRoom('a', 'Lounge', 0), houseRoom('b', 'Kitchen', 4100)],
    versions: [summary('v1', 'Current state', true), summary('v2', 'Proposal A', false)],
  } as HouseResponse;
  return {
    getHouse: vi.fn(async () => house),
    getHouseVersion: vi.fn(async (id: string) => versionOf(id, id === 'v1' ? 'Current state' : 'Proposal A')),
    getProject: vi.fn(async () => ({ name: 'Home', recentColours: [] as string[] })),
    listWholeCatalogue: vi.fn(async () => [LAMP, TREE]),
    listWallTextures: vi.fn(async () => []),
    saveRecentColours: vi.fn(async (_id: string, colours: readonly string[]) => [...colours]),
    saveHouse: vi.fn(
      async (_id: string, request: SaveHouseRequest): Promise<SaveHouseResponse> =>
        ({
          layoutVersion: 'l2',
          finishesVersion: 'f2',
          rooms: [],
          created: Object.fromEntries(request.created.map((c) => [c.key, `saved-${c.key}`])),
        }) as SaveHouseResponse,
    ),
    createHouseVersion: vi.fn(),
    renameHouseVersion: vi.fn(),
    deleteHouseVersion: vi.fn(),
    uploadHouseVersionThumbnail: vi.fn(),
    mediaUrl: vi.fn((path: string | null) => path),
    getCatalogueLists: vi.fn(async () => ({ favourites: [], recent: [] as CatalogueItemResponse[] })),
    addFavourite: vi.fn(async () => undefined),
    removeFavourite: vi.fn(async () => undefined),
    touchRecent: vi.fn(async () => undefined),
    listFloorPlans: vi.fn(async (): Promise<unknown[]> => []),
  };
}

let api: ReturnType<typeof apiMock>;
let fixture: ComponentFixture<HouseEditor>;
let store: InstanceType<typeof HouseEditorStore>;

beforeEach(async () => {
  api = apiMock();
  TestBed.configureTestingModule({
    imports: [HouseEditor],
    providers: [provideZonelessChangeDetection(), HouseEditorStore, { provide: ProjectsApi, useValue: api }],
  });
  fixture = TestBed.createComponent(HouseEditor);
  fixture.componentRef.setInput('projectId', 'p1');
  store = TestBed.inject(HouseEditorStore);
  await settle();
  await fixture.whenStable();
});

afterEach(() => {
  vi.useRealTimers();
});

const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
const button = (name: string | RegExp): HTMLButtonElement => {
  const found = [...el().querySelectorAll('button')].find((b) =>
    typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''),
  );
  if (!found) throw new Error(`no button ${name}`);
  return found;
};
const render = async () => {
  fixture.detectChanges();
  await fixture.whenStable();
};

describe('HouseEditor', () => {
  it('shows the floors bar with the ground floor, adds a floor above and switches to it', async () => {
    const tabs = () =>
      [...el().querySelectorAll('[role="tab"][id^="sc-floor-"]')].map((t) => t.textContent?.trim());
    expect(tabs()).toEqual(['Ground floor']);

    button(/Floor above/).click();
    await render();
    expect(tabs()).toEqual(['First floor', 'Ground floor']);
    expect(el().querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('First floor');
    // An empty floor other than the ground floor can be removed.
    button('Remove this floor').click();
    await render();
    expect(tabs()).toEqual(['Ground floor']);
  });

  it('opens the side bar when the pointer is let go, so the plan does not move under a drag', async () => {
    button(/Plan/).click();
    await render();
    const floor = el().querySelector('polygon[data-room="a"]');
    if (!floor) throw new Error('no room');
    floor.dispatchEvent(
      Object.assign(new MouseEvent('pointerdown', { bubbles: true, button: 0 }), { pointerId: 1 }),
    );
    await render();
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'a' });
    expect(el().querySelector('aside.inspector')).toBeNull();
    document.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true }), { pointerId: 1 }));
    await render();
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected room');
  });

  it('selects a room on the plan and renames it from the side bar', async () => {
    button(/Plan/).click();
    await render();
    const floor = el().querySelector<SVGPolygonElement>('polygon[data-room="a"]');
    floor?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await render();
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'a' });
    const aside = el().querySelector('aside.inspector');
    expect(aside?.getAttribute('aria-label')).toBe('Selected room');

    const name = el().querySelector<HTMLInputElement>('[data-testid="room-name"]');
    if (!name) throw new Error('no name field');
    name.value = 'Living room';
    name.dispatchEvent(new Event('change'));
    await render();
    expect(store.rooms().find((r) => r.id === 'a')?.name).toBe('Living room');
    expect(store.canUndo()).toBe(true);
  });

  it('adds a room from Build next to the others, and a stair only once there is a floor above', async () => {
    button(/Add room/).click();
    await render();
    expect(store.rooms()).toHaveLength(3);
    const added = store.rooms()[2];
    expect(added.x).toBeGreaterThan(8000);
    expect(store.selection()).toEqual({ kind: 'room', roomId: added.id });

    expect(el().textContent).toContain('Add a floor above (in the floors bar) to put in a stair.');
    store.addFloor('above');
    // A room upstairs over room a for the stair to arrive in.
    store.addRoom('Landing', buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }), {
      x: 2000,
      y: 1500,
    });
    store.setLevel(0);
    store.select({ kind: 'room', roomId: 'a' });
    await render();
    button('Spiral').click();
    await render();
    expect(store.doc()?.layout.stairs).toHaveLength(1);
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected stair');
    expect(el().querySelector('[data-testid="stair-facts"]')?.textContent).toMatch(/steps of \d+ mm/);

    // A straight flight is longer than the 3 m room: refused, with the reason.
    const type = el().querySelector<HTMLSelectElement>('aside.inspector select');
    if (!type) throw new Error('no type select');
    type.value = 'straight';
    type.dispatchEvent(new Event('change'));
    await render();
    expect(store.doc()?.layout.stairs[0].type).toBe('spiral');
    expect(store.notice()).toBe('The stair has to fit inside one room.');
  });

  it('puts a stair in the first room where it fits when none is selected', async () => {
    store.addFloor('above');
    // The only room upstairs is over the kitchen (b, x 4100 to 8100): a stair in the lounge has nowhere to arrive.
    store.addRoom('Landing', buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }), {
      x: 6100,
      y: 1500,
    });
    store.setLevel(0);
    store.select(null);
    await render();
    button('Spiral').click();
    await render();
    const stairs = store.doc()?.layout.stairs ?? [];
    expect(stairs).toHaveLength(1);
    expect(stairs[0].x).toBe(6100);
    expect(store.notice()).toBeNull();
  });

  it('puts the first room of a new floor over the floor below', async () => {
    button(/Floor above/).click();
    await render();
    button(/Add room/).click();
    await render();
    const upstairs = store.roomsOnLevel()[0];
    // Lounge and Kitchen span x 0 to 8100 (with their walls) and y -3000 to 0, or so: the new room is over their middle.
    const below = store
      .rooms()
      .filter((r) => r.floorLevel === 0)
      .flatMap(placedPolygon);
    const middle = (Math.min(...below.map((p) => p.x)) + Math.max(...below.map((p) => p.x))) / 2;
    const own = placedPolygon(upstairs);
    expect((Math.min(...own.map((p) => p.x)) + Math.max(...own.map((p) => p.x))) / 2).toBeCloseTo(middle, -1);
    expect(upstairs.floorLevel).toBe(1);
  });

  it('covers the floor with a roof and changes its pitch from the side bar', async () => {
    button('Gable (two slopes)').click();
    await render();
    const roofs = store.doc()?.layout.roofs ?? [];
    expect(roofs.length).toBeGreaterThan(0);
    expect(store.show().showRoofs).toBe(true);

    store.select({ kind: 'roof', roofId: roofs[0].id });
    await render();
    const pitch = el().querySelector<HTMLInputElement>('aside.inspector input[type="number"]');
    if (!pitch) throw new Error('no pitch field');
    pitch.value = '40';
    pitch.dispatchEvent(new Event('change'));
    await render();
    expect(store.doc()?.layout.roofs[0].pitchDeg).toBe(40);
  });

  it('opens another version from the version menu', async () => {
    const menu = el().querySelector<HTMLSelectElement>('[data-testid="house-version"]');
    if (!menu) throw new Error('no version menu');
    menu.value = 'v2';
    menu.dispatchEvent(new Event('change'));
    await settle();
    await render();
    expect(api.getHouseVersion).toHaveBeenLastCalledWith('v2');
    expect(store.versionName()).toBe('Proposal A');
    expect(button('Delete version')).toBeTruthy();
  });

  it('compares the current state with the open version, or with the first proposal', async () => {
    const pairs: unknown[] = [];
    fixture.componentInstance.compare.subscribe((pair) => pairs.push(pair));
    button('Compare').click();
    await settle();
    expect(pairs).toEqual([{ a: 'v1', b: 'v2' }]);
  });

  it('starts on a room when given one', async () => {
    fixture.componentRef.setInput('roomId', 'b');
    await render();
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'b' });
  });
});

describe('HouseEditor outdoors (PLAN section 21)', () => {
  /** jsdom has no layout: the plan's screen position is its house position, y flipped. */
  const flatScreen = () => {
    const svg = el().querySelector('sc-house-plan-view svg') as SVGSVGElement & {
      getScreenCTM: () => unknown;
    };
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
    svg.getScreenCTM = () => identity;
  };
  /** A press and a lift, as a click is (the side bar opens on the lift). */
  const click = (target: Element, x: number, y: number) => {
    for (const type of ['pointerdown', 'pointerup'])
      target.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: -y, button: 0 }), {
          pointerId: 1,
        }),
      );
  };
  const openOutdoor = async () => {
    el().querySelector<HTMLButtonElement>('#sc-rail-outdoor')?.click();
    await render();
  };

  it('sits between Furnish and Finishes in the rail', () => {
    const rail = [...el().querySelectorAll('.rail__button span')].map((s) => s.textContent?.trim());
    expect(rail).toEqual(['Search', 'Build', 'Furnish', 'Outdoor', 'Finishes', 'My items']);
  });

  it('draws a fence in the plan, adds a gate from the side bar, and deletes it with the key', async () => {
    await openOutdoor();
    button(/Fences, walls and hedges/).click();
    await render();
    el().querySelector<HTMLButtonElement>('[data-testid="draw-fence"]')?.click();
    await render();
    // The plan of the ground floor, with the drawing bar.
    expect(el().querySelector('sc-house-plan-view')).not.toBeNull();
    expect(el().querySelector('[data-testid="drawing-bar"]')?.textContent).toContain('fence line');
    flatScreen();
    const layer = el().querySelector('[data-testid="draw-layer"]');
    if (!layer) throw new Error('no drawing layer');
    click(layer, -3040, -2980);
    await render();
    click(layer, 9000, -3200);
    await render();
    expect(el().querySelector('[data-testid="drawing-bar"]')?.textContent).toContain('2 points');
    el().querySelector<HTMLButtonElement>('[data-testid="drawing-done"]')?.click();
    await render();

    const fence = store.garden()?.fences[0];
    // Snapped to 100 mm and squared up with the first point.
    expect(fence?.points).toEqual([
      { x: -3000, y: -3000 },
      { x: 9000, y: -3000 },
    ]);
    expect(store.selection()).toEqual({ kind: 'garden', gardenKind: 'fences', id: fence?.id });
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected garden feature');
    expect(el().querySelector('[data-testid="drawing-bar"]')).toBeNull();

    el().querySelector<HTMLButtonElement>('[data-testid="add-gate"]')?.click();
    await render();
    expect(store.garden()?.fences[0].gates).toEqual([
      { id: 'ga1', type: 'single', atMm: 6000, widthMm: 1000 },
    ]);

    // Duplicate: a copy 0.5 m to the south-east, with its own id, selected.
    button(/Duplicate/).click();
    await render();
    expect(store.garden()?.fences.map((f) => [f.id, f.points[0]])).toEqual([
      ['fe1', { x: -3000, y: -3000 }],
      ['fe2', { x: -2500, y: -3500 }],
    ]);
    expect(store.selection()).toEqual({ kind: 'garden', gardenKind: 'fences', id: 'fe2' });

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await render();
    expect(store.garden()?.fences.map((f) => f.id)).toEqual(['fe1']);
  });

  it('slopes the ground, then adds height points with clicks until Done', async () => {
    await openOutdoor();
    expect([...el().querySelectorAll('button.group')].some((b) => b.textContent?.trim() === 'Ground')).toBe(
      false,
    );
    const sloped = el().querySelector<HTMLInputElement>('[data-testid="ground-sloped"]');
    sloped?.dispatchEvent(new Event('change'));
    await render();
    expect(store.plot()?.ground.mode).toBe('sloped');
    button(/^\s*Ground\s*$/).click();
    await render();
    el().querySelector<HTMLButtonElement>('[data-testid="add-height-point"]')?.click();
    await render();
    flatScreen();
    const layer = el().querySelector('[data-testid="draw-layer"]');
    if (!layer) throw new Error('no drawing layer');
    click(layer, 10000, 6000);
    await render();
    click(layer, -4000, 6000);
    await render();
    const points = store.plot()?.ground.points ?? [];
    expect(points.filter((p) => p.heightMm === 1000).map((p) => ({ x: p.x, y: p.y }))).toEqual([
      { x: 10000, y: 6000 },
      { x: -4000, y: 6000 },
    ]);
    // Still drawing until Done.
    expect(el().querySelector('[data-testid="drawing-bar"]')).not.toBeNull();
    button('Done').click();
    await render();
    expect(el().querySelector('[data-testid="drawing-bar"]')).toBeNull();
    expect(el().querySelectorAll('[data-height]').length).toBe(points.length);
  });

  it('puts an outdoor item from its group into the garden, and edits the plot from the side bar', async () => {
    await openOutdoor();
    button(/^\s*Trees\s*$/).click();
    await render();
    button(/Add Oak tree/).click();
    await render();
    expect(store.garden()?.items.map((i) => i.catalogueItemId)).toEqual([TREE.id]);
    expect(store.selection()).toMatchObject({ kind: 'item', roomId: 'garden' });
    // The side bar's angle turns a garden item (it has no room to turn with).
    const degrees = el().querySelector<HTMLInputElement>('aside.inspector input.degrees');
    if (!degrees) throw new Error('no angle field');
    degrees.value = '30';
    degrees.dispatchEvent(new Event('change'));
    await render();
    expect(store.garden()?.items[0].rotationDeg).toBe(30);

    button('Edit corners and sides').click();
    await render();
    expect(store.selection()).toEqual({ kind: 'plot' });
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('The plot');
    expect(el().querySelectorAll('[data-plot-corner]')).toHaveLength(4);
    el().querySelector<HTMLButtonElement>('[aria-label="Remove corner 1"]')?.click();
    await render();
    expect(store.plot()?.outline).toHaveLength(3);
    // The + on a side puts a corner back.
    el()
      .querySelector('[data-plot-add="0"]')
      ?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await render();
    expect(store.plot()?.outline).toHaveLength(4);
  });

  it('traces the plot on the ground floor plan the house was traced from', async () => {
    api.listFloorPlans.mockResolvedValue([
      {
        id: 'fp1',
        floorLevel: 0,
        mmPerPixel: 10,
        width: 2000,
        height: 1500,
        rotation: 0,
        url: '/media/plans/fp1.png',
        updatedAt: '2026-12-18T10:00:00Z',
      },
      // Newer, but for the floor above, or without a scale: no use for the plot.
      {
        id: 'fp2',
        floorLevel: 1,
        mmPerPixel: 10,
        width: 10,
        height: 10,
        rotation: 0,
        url: '/media/plans/fp2.png',
        updatedAt: '2026-12-18T12:00:00Z',
      },
      {
        id: 'fp3',
        floorLevel: 0,
        mmPerPixel: null,
        width: 10,
        height: 10,
        rotation: 0,
        url: '/media/plans/fp3.png',
        updatedAt: '2026-12-18T12:00:00Z',
      },
    ]);
    await openOutdoor();
    await settle();
    await render();
    el().querySelector<HTMLButtonElement>('[data-testid="trace-plot"]')?.click();
    await render();
    const image = el().querySelector('[data-testid="plan-backdrop"]');
    expect(image?.getAttribute('href')).toBe('/media/plans/fp1.png');
    expect(image?.getAttribute('transform')).toBe('matrix(10 0 0 10 0 0)');
    flatScreen();
    const layer = el().querySelector('[data-testid="draw-layer"]');
    if (!layer) throw new Error('no drawing layer');
    for (const [x, y] of [
      [-6000, 6000],
      [14000, 6000],
      [14000, -12000],
      [-6000, -12000],
    ]) {
      click(layer, x, y);
      await render();
    }
    el().querySelector<HTMLButtonElement>('[data-testid="drawing-done"]')?.click();
    await render();
    expect(store.plot()?.outline).toEqual([
      { x: -6000, y: 6000 },
      { x: 14000, y: 6000 },
      { x: 14000, y: -12000 },
      { x: -6000, y: -12000 },
    ]);
    expect(el().querySelector('[data-testid="plan-backdrop"]')).toBeNull();
  });

  it('places a pool with a click, and Escape cancels a tool', async () => {
    await openOutdoor();
    // Without a floor plan there is nothing to trace the plot on.
    expect(el().querySelector('[data-testid="trace-plot"]')).toBeNull();
    button(/Pools and water/).click();
    await render();
    el().querySelector<HTMLButtonElement>('[data-testid="add-pool"]')?.click();
    await render();
    flatScreen();
    const layer = el().querySelector('[data-testid="draw-layer"]');
    if (!layer) throw new Error('no drawing layer');
    click(layer, 3000, -9000);
    await render();
    expect(store.garden()?.pools).toMatchObject([
      { kind: 'pool', shape: 'rectangle', x: 3000, y: -9000, rimMm: 0 },
    ]);

    button(/Draw a pool/).click();
    await render();
    expect(el().querySelector('[data-testid="drawing-bar"]')).not.toBeNull();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await render();
    expect(el().querySelector('[data-testid="drawing-bar"]')).toBeNull();
    expect(store.garden()?.pools).toHaveLength(1);
  });
});

describe('house ring', () => {
  it('offers what fits each selection, outlines it in the house and names it', async () => {
    const doc = store.doc();
    if (!doc) throw new Error('no house');
    const room = { kind: 'room' as const, roomId: 'b' };
    expect(houseRingActions(room, doc).map((a) => a.id)).toEqual([
      'rotate',
      'size',
      'paint',
      'delete',
      'close',
    ]);
    expect(houseRingShape(room)).toBe('ring');
    // Room b's outline is in house coordinates: it starts at x 4100.
    expect(Math.min(...(houseRingPoints(room, doc) ?? []).map((p) => p.x))).toBe(4100);
    expect(houseRingName(room, doc, new Map())).toBe('Kitchen');

    const wall = {
      kind: 'wall' as const,
      roomId: 'b',
      wallId: doc.rooms[1].geometry.walls[0].id,
      interior: false,
    };
    expect(houseRingActions(wall, doc).map((a) => a.id)).toEqual([
      'paint',
      'add-door',
      'add-window',
      'close',
    ]);
    expect(houseRingShape(wall)).toBe('arc');
    expect(houseRingName(wall, doc, new Map())).toBe('wall 1 of Kitchen');
    expect(houseRingPoints({ kind: 'room', roomId: 'gone' }, doc)).toBeNull();
  });
});
