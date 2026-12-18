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
    listWholeCatalogue: vi.fn(async () => [LAMP]),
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
