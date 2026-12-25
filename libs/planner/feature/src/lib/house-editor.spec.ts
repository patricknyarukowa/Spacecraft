import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  emptyScene,
  placedPolygon,
  wallFrames,
  toHouse,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  HouseResponse,
  HouseRoomResponse,
  HouseVersionResponse,
  SaveHouseRequest,
  SaveHouseResponse,
  SceneDocument,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOSAVE_DELAY_MS } from './design-planner.store';
import { HouseEditorStore, remembered, renameRooms } from './house-editor.store';
import { ROCK_ITEM_IDS } from './outdoor-groups.generated';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const LAMP: CatalogueItemResponse = {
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
  modelUrl: '/media/catalogue/c-lamp.glb',
  modelBytes: 1000,
  thumbnailUrl: null,
  isActive: true,
  createdAt: '2026-12-18T10:00:00Z',
  updatedAt: '2026-12-18T10:00:00Z',
  version: 'c1',
} as CatalogueItemResponse;

const TREE: CatalogueItemResponse = {
  ...LAMP,
  id: 'c-tree',
  name: 'Oak tree',
  category: 'outdoor',
  widthMm: 3000,
  depthMm: 3000,
  heightMm: 6000,
};
const BOULDER: CatalogueItemResponse = {
  ...LAMP,
  id: ROCK_ITEM_IDS[0],
  name: 'Boulder',
  category: 'outdoor',
  widthMm: 900,
  depthMm: 800,
  heightMm: 600,
};

function houseRoom(id: string, name: string, x: number, placed: boolean): HouseRoomResponse {
  return {
    id,
    name,
    floorLevel: 0,
    planXMm: x,
    planYMm: 0,
    planRotationDeg: 0,
    placed,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
    floorPlanId: null,
    version: `${id}-v1`,
  } as HouseRoomResponse;
}

let house: HouseResponse;
let version: HouseVersionResponse;
let saves: SaveHouseRequest[];
let n: number;

function apiMock() {
  return {
    getHouse: vi.fn(async () => house),
    getHouseVersion: vi.fn(async () => version),
    getProject: vi.fn(async () => ({ name: 'Home', recentColours: [] as string[] })),
    listWholeCatalogue: vi.fn(async () => [LAMP, TREE, BOULDER]),
    listWallTextures: vi.fn(async () => []),
    saveRecentColours: vi.fn(async (_id: string, colours: readonly string[]) => [...colours]),
    saveHouse: vi.fn(async (_id: string, request: SaveHouseRequest): Promise<SaveHouseResponse> => {
      saves.push(structuredClone(request));
      n++;
      const touched = new Set([...request.rooms.map((r) => r.id), ...request.scenes.map((s) => s.roomId)]);
      const created: Record<string, string> = {};
      for (const c of request.created) created[c.key] = `saved-${c.key}`;
      return {
        layoutVersion: `l${n}`,
        finishesVersion: `f${n}`,
        rooms: [
          ...[...touched].map((id) => ({
            id,
            version: `${id}-v${n}`,
            designId: `d-${id}`,
            designVersion: `dv-${id}-${n}`,
          })),
          ...Object.values(created).map((id) => ({
            id,
            version: `${id}-v1`,
            designId: `d-${id}`,
            designVersion: 'dv1',
          })),
        ],
        created,
      } as SaveHouseResponse;
    }),
    createHouseVersion: vi.fn(),
    renameHouseVersion: vi.fn(),
    deleteHouseVersion: vi.fn(),
    uploadHouseVersionThumbnail: vi.fn(),
  };
}

let api: ReturnType<typeof apiMock>;

const scene = (): SceneDocument => emptyScene();

beforeEach(() => {
  saves = [];
  n = 1;
  house = {
    projectId: 'p1',
    projectName: 'Home',
    // A house saved since Phase 15: it has its plot, 20 x 15 m round the rooms.
    layout: {
      schemaVersion: 2,
      floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
      stairs: [],
      roofs: [],
      plot: {
        outline: [
          { x: -6000, y: -6000 },
          { x: 14000, y: -6000 },
          { x: 14000, y: 9000 },
          { x: -6000, y: 9000 },
        ],
        ground: { mode: 'flat', points: [], cover: 'grass', areas: [] },
      },
    },
    layoutVersion: 'l1',
    rooms: [houseRoom('a', 'Lounge', 0, true), houseRoom('b', 'Kitchen', 0, true)],
    versions: [
      {
        id: 'v1',
        name: 'Current state',
        isCurrentState: true,
        itemCount: 0,
        duplicatedFromId: null,
        thumbnailUrl: null,
        createdAt: '2026-12-18T10:00:00Z',
        updatedAt: '2026-12-18T10:00:00Z',
        version: 'f1',
      },
    ],
  } as HouseResponse;
  // Room b starts east of a, wall to wall (100 mm walls: one shared wall 100 mm thick).
  house.rooms[1] = { ...house.rooms[1], planXMm: 4100 };
  version = {
    id: 'v1',
    projectId: 'p1',
    name: 'Current state',
    isCurrentState: true,
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: { schemaVersion: 1, surfaces: [], paths: [], fences: [], pools: [], items: [] },
    rooms: [
      { roomId: 'a', designId: 'd-a', scene: scene(), version: 'dv-a-1' },
      { roomId: 'b', designId: 'd-b', scene: scene(), version: 'dv-b-1' },
    ],
    catalogue: [],
    createdAt: '2026-12-18T10:00:00Z',
    updatedAt: '2026-12-18T10:00:00Z',
    version: 'f1',
  } as HouseVersionResponse;
  api = apiMock();
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), HouseEditorStore, { provide: ProjectsApi, useValue: api }],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function loaded(): Promise<InstanceType<typeof HouseEditorStore>> {
  const store = TestBed.inject(HouseEditorStore);
  await store.load('p1');
  await settle();
  return store;
}

type Store = InstanceType<typeof HouseEditorStore>;

function docOf(store: Store) {
  const doc = store.doc();
  if (!doc) throw new Error('no house open');
  return doc;
}

function roomOf(store: Store, id: string) {
  const room = store.rooms().find((r) => r.id === id);
  if (!room) throw new Error(`no room ${id}`);
  return room;
}

function itemOf(added: { itemId: string } | null): string {
  if (!added) throw new Error('nothing added');
  return added.itemId;
}

describe('HouseEditorStore', () => {
  it('opens the current state with every room on its floor and nothing to save', async () => {
    const store = await loaded();
    expect(store.projectName()).toBe('Home');
    expect(store.versionName()).toBe('Current state');
    expect(store.rooms().map((r) => [r.id, r.x, r.y])).toEqual([
      ['a', 0, 0],
      ['b', 4100, 0],
    ]);
    expect(store.level()).toBe(0);
    expect(store.dirty()).toBe(false);
    expect(store.problems()).toEqual([]);
  });

  it('raises a floor a ceiling changed on the room page no longer fits, says so and saves it', async () => {
    // 3 m ceiling under a 2.8 m floor: the server would refuse every save of this house.
    house.rooms[0] = {
      ...house.rooms[0],
      geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 3000, []),
    };
    vi.useFakeTimers();
    const store = TestBed.inject(HouseEditorStore);
    const loading = store.load('p1');
    await vi.advanceTimersByTimeAsync(0);
    await loading;

    expect(store.floors()[0].heightMm).toBe(3250);
    expect(store.notice()).toBe('Ground floor was raised to fit a taller ceiling.');
    expect(store.problems()).toEqual([]);
    expect(store.canUndo()).toBe(false);

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves).toHaveLength(1);
    expect(saves[0].layout?.floors).toEqual([{ level: 0, name: 'Ground floor', heightMm: 3250 }]);
    expect(store.dirty()).toBe(false);
  });

  it('lays out rooms made before the house editor and saves their places with the versions they were read at', async () => {
    house.rooms[1] = { ...house.rooms[1], planXMm: 0, placed: false };
    vi.useFakeTimers();
    const store = TestBed.inject(HouseEditorStore);
    const loading = store.load('p1');
    await vi.advanceTimersByTimeAsync(0);
    await loading;

    const b = store.rooms().find((r) => r.id === 'b');
    expect(b?.x).toBeGreaterThan(4000);
    expect(store.dirty()).toBe(true);
    // Laid out on opening, not by the user: nothing to undo.
    expect(store.canUndo()).toBe(false);

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      versionId: 'v1',
      layout: null,
      layoutVersion: 'l1',
      finishes: null,
      created: [],
      scenes: [],
      deleted: [],
    });
    expect(saves[0].rooms).toEqual([
      expect.objectContaining({ id: 'b', version: 'b-v1', planXMm: b?.x, planYMm: 0 }),
    ]);
    expect(store.dirty()).toBe(false);
  });

  it('moves an item into the next room as one undo step and saves both rooms with their design versions', async () => {
    const store = await loaded();
    vi.useFakeTimers();
    const added = store.addItem('c-lamp', { x: 1000, y: 1500 });
    expect(added?.roomId).toBe('a');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves[0].scenes.map((s) => [s.roomId, s.designId, s.version])).toEqual([['a', 'd-a', 'dv-a-1']]);

    store.dragItem('a', itemOf(added), { x: 3000, y: 1500 }, 'move');
    store.dragItem('a', itemOf(added), { x: 6000, y: 1500 }, 'move');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(saves).toHaveLength(1);
    store.dragItem('a', itemOf(added), { x: 6100, y: 1500 }, 'end');

    const doc = docOf(store);
    expect(doc.scenes['a'].items).toHaveLength(0);
    expect(doc.scenes['b'].items).toHaveLength(1);
    // Room b starts at x 4100: the lamp is 2000 mm into it.
    expect(doc.scenes['b'].items[0].position).toMatchObject({ x: 2000, y: 1500 });
    expect(store.selection()).toEqual({ kind: 'item', roomId: 'b', itemId: doc.scenes['b'].items[0].id });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves).toHaveLength(2);
    expect(saves[1].scenes.map((s) => [s.roomId, s.version])).toEqual([
      ['a', 'dv-a-2'],
      ['b', 'dv-b-1'],
    ]);

    store.undo();
    expect(docOf(store).scenes['a'].items).toHaveLength(1);
    expect(docOf(store).scenes['b'].items).toHaveLength(0);
    // The selected copy in room b went with the undo.
    expect(store.selection()).toBeNull();
  });

  it.each([
    ['a', 'w2'],
    ['b', 'w4'],
  ])('drags an item freely through a wall removed between two rooms (from %s)', async (roomId, wallId) => {
    const store = await loaded();
    const added = store.addItem('c-lamp', { x: 1000, y: 1500 });
    const lamp = () => Object.values(docOf(store).scenes).flatMap((s) => s.items)[0];
    const against = 4000 - lamp().dimensionsMm.w / 2;
    // A drag that ends 40 mm short of the shared wall lands against it while it stands.
    store.dragItem('a', itemOf(added), { x: against - 40, y: 1500 }, 'end');
    expect(lamp().position.x).toBe(against);

    expect(store.removeWall(roomId, wallId)?.merged?.roomId).toBe(roomId);
    const inHouse = () => {
      const [room] = docOf(store).rooms;
      return toHouse(room, lamp().position).x;
    };
    expect(inHouse()).toBe(against);
    store.dragItem(roomId, lamp().id, { x: against - 40, y: 1500 }, 'end');
    expect(inHouse()).toBe(against - 40);
    // Standing where the wall was is not outside the room any more.
    store.dragItem(roomId, lamp().id, { x: 3950, y: 1500 }, 'end');
    expect(inHouse()).toBe(3950);
    expect(store.warned().size).toBe(0);

    // The drags and the wall come back one at a time; with the wall, the same place is outside again.
    store.undo();
    store.undo();
    store.undo();
    expect(lamp().position.x).toBe(against);
    store.dragItem('a', itemOf(added), { x: against - 40, y: 1500 }, 'end');
    expect(lamp().position.x).toBe(against);
  });

  it('saves two rooms made one, and an undo after the save makes them two again', async () => {
    const store = await loaded();
    store.addItem('c-lamp', { x: 5000, y: 1500 });
    await store.flush();
    const edit = store.removeWall('a', 'w2');
    expect(edit).toEqual({ merged: { roomId: 'a', names: ['Kitchen'] }, apart: null });
    await store.flush();
    const merge = saves[saves.length - 1];
    expect(merge.deleted.map((d) => d.id)).toEqual(['b']);
    expect(merge.rooms.map((r) => r.id)).toEqual(['a']);
    expect(merge.scenes.map((s) => [s.roomId, s.scene.items.length])).toEqual([['a', 1]]);
    expect(merge.merges).toMatchObject([{ from: 'b', into: 'a', rotationDeg: 0 }]);

    // The next save has nothing more to say about it.
    store.renameRoom('a', 'Open plan');
    await store.flush();
    expect(saves[saves.length - 1].merges).toEqual([]);

    store.undo();
    store.undo();
    await store.flush();
    const back = saves[saves.length - 1];
    expect(back.created).toHaveLength(1);
    // The server takes 1 to 16 letters, digits and dashes; the old id is longer than that.
    expect(back.created[0].key).toMatch(/^[A-Za-z0-9_-]{1,16}$/);
    expect(back.created[0].name).toBe('Kitchen');
    expect(store.error()).toBeNull();
    expect(store.dirty()).toBe(false);
    expect(docOf(store).rooms.map((r) => r.id)).toEqual(['a', `saved-${back.created[0].key}`]);

    // And a redo merges the room it has become.
    store.redo();
    await store.flush();
    const again = saves[saves.length - 1];
    expect(again.merges?.map((m) => m.from)).toEqual([`saved-${back.created[0].key}`]);
    expect(again.deleted.map((d) => d.id)).toEqual([`saved-${back.created[0].key}`]);
  });

  it('gives a deleted room that an undo brings back after a save a name the server takes', async () => {
    const long = '0194c0de-0000-7000-8000-0123456789ab';
    house = { ...house, rooms: house.rooms.map((r) => (r.id === 'b' ? { ...r, id: long } : r)) };
    version = {
      ...version,
      rooms: version.rooms.map((r) => (r.roomId === 'b' ? { ...r, roomId: long } : r)),
    };
    const store = await loaded();
    store.removeRoom(long);
    await store.flush();
    store.undo();
    await store.flush();
    expect(saves[1].created.map((c) => c.key)).toEqual(['back-123456789ab']);
    expect(store.dirty()).toBe(false);
  });

  it('checks only the room a drag is in for warnings, and keeps the answer while it is the same', async () => {
    const store = await loaded();
    const added = store.addItem('c-lamp', { x: 1000, y: 1500 });
    const before = store.warned();
    store.dragItem('a', itemOf(added), { x: 1500, y: 1500 }, 'move');
    // Same set object: nothing that shows warnings is updated.
    expect(store.warned()).toBe(before);

    const work = vi.fn((key: object, n: number) => ({ key, n }));
    const answer = remembered(work);
    const [a, b] = [{}, {}];
    expect(answer(a, 1)).toBe(answer(a, 1));
    answer(b, 1);
    answer(a, 1);
    expect(work).toHaveBeenCalledTimes(2);
    answer(a, 2);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it('draws a sloped plot round the house when it first opens, and the first save keeps it (ADR-147)', async () => {
    house = {
      ...house,
      layout: {
        ...house.layout,
        schemaVersion: 2,
        plot: { outline: [], ground: { mode: 'sloped', points: [], cover: 'grass', areas: [] } },
      },
    };
    const store = await loaded();
    const plot = docOf(store).layout.plot;
    expect(plot?.outline).toHaveLength(4);
    expect(plot?.ground.mode).toBe('sloped');
    expect(store.dirty()).toBe(true);
    await store.flush();
    expect(saves[0].layout?.plot?.outline).toHaveLength(4);
    expect(saves[0].layoutVersion).toBe('l1');
    expect(saves[0].garden).toBeNull();
    expect(saves[0].finishesVersion).toBeNull();
  });

  it('keeps furniture inside the rooms or on the plot', async () => {
    const store = await loaded();
    const added = store.addItem('c-lamp', { x: 1000, y: 1500 });
    store.dragItem('a', itemOf(added), { x: 1000, y: 20000 }, 'end');
    expect(docOf(store).scenes['a'].items[0].position).toMatchObject({ x: 1000, y: 1500 });
    expect(store.notice()).toBe('Furniture stays inside the rooms or on the plot.');
    expect(store.addItem('c-lamp', { x: 1000, y: 20000 })).toBeNull();
  });

  it('draws a plot round a house saved before Phase 15, and the first save keeps it (ADR-147)', async () => {
    house = {
      ...house,
      layout: { schemaVersion: 1, floors: house.layout.floors, stairs: [], roofs: [] },
    };
    const store = await loaded();
    expect(docOf(store).layout.plot?.outline).toHaveLength(4);
    expect(docOf(store).layout.plot?.ground.mode).toBe('flat');
    expect(store.dirty()).toBe(true);
    await store.flush();
    expect(saves[0].layout?.schemaVersion).toBe(2);
    expect(saves[0].layout?.plot?.outline).toHaveLength(4);
  });

  it('adds a room snapped against its neighbour, saves it under its key and takes its id everywhere', async () => {
    const store = await loaded();
    vi.useFakeTimers();
    const g = buildGeometry({ kind: 'rectangle', widthMm: 3000, depthMm: 3000 });
    // Dropped 150 mm short of room a's north wall: it snaps onto it, one 100 mm wall between them.
    const key = store.addRoom('Study', g, { x: 1500, y: 3000 + 100 + 150 + 1500 });
    expect(key).toBe('new-1');
    const study = roomOf(store, 'new-1');
    expect(Math.min(...placedPolygon(study).map((p) => p.y))).toBe(3100);
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'new-1' });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves[0].created).toEqual([
      expect.objectContaining({ key: 'new-1', name: 'Study', floorLevel: 0, planRotationDeg: 0 }),
    ]);
    expect(saves[0].scenes).toEqual([]);
    expect(store.rooms().map((r) => r.id)).toEqual(['a', 'b', 'saved-new-1']);
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'saved-new-1' });
    expect(store.dirty()).toBe(false);

    // Later edits to it go out as changes to the saved room, with its new versions.
    store.renameRoom('saved-new-1', 'Office');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(saves[1].created).toEqual([]);
    expect(saves[1].rooms).toEqual([
      expect.objectContaining({ id: 'saved-new-1', name: 'Office', version: 'saved-new-1-v1' }),
    ]);
  });

  it('refuses a room on top of another and says why', async () => {
    const store = await loaded();
    expect(
      store.addRoom('Hall', buildGeometry({ kind: 'rectangle', widthMm: 2000, depthMm: 2000 }), {
        x: 2000,
        y: 1500,
      }),
    ).toBeNull();
    expect(store.notice()).toBe('Hall would overlap Lounge.');
    expect(store.rooms()).toHaveLength(2);
  });

  it('drags a room as one undo step and skips spots it cannot take until letting go there', async () => {
    const store = await loaded();
    store.select({ kind: 'room', roomId: 'b' });
    store.dragRoom('b', 1000, 0, 'move');
    store.dragRoom('b', 2000, 500, 'move');
    expect(store.rooms().find((r) => r.id === 'b')).toMatchObject({ x: 6100, y: 500 });
    // Over room a: skipped quietly while dragging.
    store.dragRoom('b', -3000, 0, 'move');
    expect(store.rooms().find((r) => r.id === 'b')).toMatchObject({ x: 6100, y: 500 });
    expect(store.notice()).toBeNull();
    store.dragRoom('b', -3000, 0, 'end');
    expect(store.notice()).toBe('Kitchen would overlap Lounge.');

    store.undo();
    expect(store.rooms().find((r) => r.id === 'b')).toMatchObject({ x: 4100, y: 0 });
    expect(store.canUndo()).toBe(false);
  });

  it('drags a wall out of its room with the furniture against it following', async () => {
    const store = await loaded();
    const lamp = store.addItem('c-lamp', { x: 6000, y: 2700 });
    const before = docOf(store).scenes['b'].items[0].position.y;
    expect(before).toBe(2800);
    const north = wallFrames(roomOf(store, 'b').geometry).find((f) => Math.round(f.ny) === 1)?.wall;
    if (!north) throw new Error('no north wall');
    store.dragWall('b', north.id, 300, 'move');
    store.dragWall('b', north.id, 500, 'end');
    const g = roomOf(store, 'b').geometry;
    expect(Math.max(...g.corners.map((c) => c.y))).toBe(3500);
    expect(docOf(store).scenes['b'].items[0].position.y).toBe(3300);
    expect(lamp?.roomId).toBe('b');
    store.undo();
    expect(Math.max(...roomOf(store, 'b').geometry.corners.map((c) => c.y))).toBe(3000);
  });

  it('adds floors and a stair, and covers the floor with a roof', async () => {
    const store = await loaded();
    store.addFloor('above');
    expect(store.floors().map((f) => f.level)).toEqual([0, 1]);
    expect(store.level()).toBe(1);
    // A straight flight (about 3.75 m for 2.8 m floors) doesn't fit north to south in the 3 m deep lounge: it is turned.
    const lounge = placedPolygon(roomOf(store, 'a'));
    const centre = {
      x: (Math.min(...lounge.map((p) => p.x)) + Math.max(...lounge.map((p) => p.x))) / 2,
      y: (Math.min(...lounge.map((p) => p.y)) + Math.max(...lounge.map((p) => p.y))) / 2,
    };
    store.addRoom('Landing', buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }), centre);
    store.setLevel(0);
    expect(store.addStair('straight')?.kind).toBe('added');
    expect([90, 270]).toContain(docOf(store).layout.stairs[0].rotationDeg);

    // Furniture on the stair is flagged like an overlap; moved off it, the flag goes.
    const lamp = store.addItem('c-lamp', centre);
    expect(store.warned()).toContain(`a/${itemOf(lamp)}`);
    store.dragItem('a', itemOf(lamp), { x: centre.x, y: centre.y - 1200 }, 'end');
    expect(store.warned().size).toBe(0);

    store.coverHouse('gable');
    expect(docOf(store).layout.roofs.length).toBeGreaterThan(0);
    expect(store.show().showRoofs).toBe(true);
    expect(store.changes()?.layout).toBe(true);
  });

  it('drags a stair freely, puts it where it fits when let go, and undoes the drag in one step', async () => {
    const store = await loaded();
    store.select({ kind: 'room', roomId: 'a' });
    expect(store.addStair('spiral')).toMatchObject({ kind: 'added', landing: { name: 'Landing' } });
    const before = docOf(store);
    const stair = before.layout.stairs[0];
    const steps = store.history()?.past.length ?? 0;

    // Over the wall between the rooms it stays under the pointer.
    store.dragStair(stair.id, { x: 4050, y: 1500 }, 'move');
    expect(docOf(store).layout.stairs[0]).toMatchObject({ x: 4050, y: 1500 });
    store.dragStair(stair.id, { x: 6000, y: 1500 }, 'move');
    const placed = store.dragStair(stair.id, { x: 6000, y: 1500 }, 'end');
    expect(placed).toMatchObject({ ok: true, landing: { floorLevel: 1 } });
    expect(docOf(store).layout.stairs[0]).toMatchObject({ x: 6000, y: 1500 });
    expect(store.gesture()).toBe(false);
    expect(store.history()?.past.length).toBe(steps + 1);
    store.undo();
    expect(docOf(store)).toBe(before);

    // Turned on the spot, or as near as it fits.
    expect(store.turnStair(stair.id)).toMatchObject({
      ok: true,
      stair: { rotationDeg: (stair.rotationDeg + 90) % 360 },
    });
  });

  it('paints every wall on the floor and sets the outside finishes, one step each', async () => {
    const store = await loaded();
    store.paintFloor({ kind: 'paint', colour: '#123456', sheen: 'matte' });
    expect(docOf(store).scenes['a'].finishes.wallDefault).toMatchObject({ colour: '#123456' });
    expect(docOf(store).scenes['b'].finishes.wallDefault).toMatchObject({ colour: '#123456' });
    store.setOutsideWalls('#ABCDEF');
    expect(docOf(store).finishes.outsideWalls.colour).toBe('#ABCDEF');
    expect(store.recentColours()).toEqual(['#ABCDEF', '#123456']);
    store.undo();
    store.undo();
    expect(store.dirty()).toBe(false);
  });

  it('stops saving on a conflict, names what changed, and can keep these edits over the others', async () => {
    const store = await loaded();
    vi.useFakeTimers();
    api.saveHouse.mockRejectedValueOnce(
      new ApiError(412, 'stale_version', 'Stale', null, {}, ['room:b', 'design:d-b']),
    );
    store.renameRoom('b', 'Galley');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(store.stale()).toEqual(['room:b', 'design:d-b']);
    store.renameRoom('b', 'Galley kitchen');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(api.saveHouse).toHaveBeenCalledTimes(1);

    house.rooms[1] = { ...house.rooms[1], version: 'b-v9' };
    expect(await store.overwrite()).toBe(true);
    expect(store.stale()).toBeNull();
    expect(saves.at(-1)?.rooms).toEqual([
      expect.objectContaining({ id: 'b', name: 'Galley kitchen', version: 'b-v9' }),
    ]);
  });

  it('does not send a house the server would refuse', async () => {
    const store = await loaded();
    store.updateFloor(0, { name: 'x'.repeat(51) });
    expect(store.notice()).toBeTruthy();
    expect(store.dirty()).toBe(false);
  });

  it('says when the house does not exist or is not yours', async () => {
    api.getHouse.mockRejectedValueOnce(new ApiError(404, 'project_not_found', 'Not found', null, {}));
    const store = await loaded();
    expect(store.notFound()).toBe(true);
    expect(store.doc()).toBeNull();
  });
});

describe('HouseEditorStore outdoors (PLAN section 21)', () => {
  const fence = {
    style: 'picket' as const,
    points: [
      { x: 10000, y: -5000 },
      { x: 10000, y: 8000 },
    ],
    heightMm: 1200,
    colour: '#FFFFFF',
    gates: [],
  };

  it('puts an outdoor item on the plot beside the house, and moves furniture between the garden and the rooms', async () => {
    const store = await loaded();
    const tree = store.addItem('c-tree');
    expect(tree?.roomId).toBe('garden');
    const placed = docOf(store).garden.items[0];
    // Clear of the house (rooms reach x 4000, y 3000, with their walls) and on the plot.
    const p = placed.position;
    expect(p.x - 1500 >= 4000 || p.y - 1500 >= 3000 || p.x + 1500 <= 0 || p.y + 1500 <= 0).toBe(true);
    expect(store.selection()).toEqual({ kind: 'item', roomId: 'garden', itemId: placed.id });
    // A lamp dropped on the plot outside the rooms joins the garden...
    const lamp = store.addItem('c-lamp', { x: 8000, y: 6000 });
    expect(lamp?.roomId).toBe('garden');
    // ...and carried into a room, moves into it.
    store.dragItem('garden', itemOf(lamp), { x: 1000, y: 1500 }, 'end');
    expect(docOf(store).garden.items).toHaveLength(1);
    expect(docOf(store).scenes['a'].items).toHaveLength(1);
    store.undo();
    expect(docOf(store).garden.items).toHaveLength(2);
  });

  it('turns, resizes, duplicates and deletes garden items with the planner’s tools', async () => {
    const store = await loaded();
    const id = itemOf(store.addItem('c-tree', { x: 9000, y: 6000 }));
    store.rotateItemBy('garden', id, 15);
    expect(docOf(store).garden.items[0].rotationDeg).toBe(15);
    store.resizeItem('garden', id, { h: 9000 });
    expect(docOf(store).garden.items[0].dimensionsMm.h).toBe(9000);
    store.nudgeItem('garden', id, 100, 0);
    expect(docOf(store).garden.items[0].position.x).toBe(9100);
    store.duplicateItem('garden', id);
    expect(docOf(store).garden.items).toHaveLength(2);
    store.removeItem('garden', id);
    expect(docOf(store).garden.items).toHaveLength(1);
  });

  it('adds, changes, drags and removes a fence, each one undo step', async () => {
    const store = await loaded();
    const id = store.addGardenShape('fences', fence);
    expect(id).toBe('fe1');
    expect(store.selection()).toEqual({ kind: 'garden', gardenKind: 'fences', id: 'fe1' });
    const added = docOf(store).garden.fences[0];
    store.updateGardenShape('fences', {
      ...added,
      gates: [{ id: 'ga1', type: 'single', atMm: 6000, widthMm: 1000 }],
    });
    expect(docOf(store).garden.fences[0].gates).toHaveLength(1);
    store.dragGardenShape('fences', 'fe1', 1000, 0, 'move');
    store.dragGardenShape('fences', 'fe1', 2000, 0, 'end');
    expect(docOf(store).garden.fences[0].points[0].x).toBe(12000);
    store.undo();
    expect(docOf(store).garden.fences[0].points[0].x).toBe(10000);
    expect(store.addGardenShape('fences', { ...fence, heightMm: 9000 })).toBeNull();
    expect(store.notice()).toBeTruthy();
    store.removeGardenShape('fences', 'fe1');
    expect(docOf(store).garden.fences).toHaveLength(0);
    expect(store.selection()).toBeNull();
  });

  it('reshapes the plot: a corner dragged to 100 mm and squared up, a typed size, at least 3 corners', async () => {
    const store = await loaded();
    store.dragPlotCorner(2, { x: 16040, y: 9230 }, 'move');
    store.dragPlotCorner(2, { x: 16040, y: 9230 }, 'end');
    // y squares up with its neighbour at 9000; x goes to 100 mm.
    expect(docOf(store).layout.plot?.outline[2]).toEqual({ x: 16000, y: 9000 });
    store.setPlotSize(30000, 20000);
    const xs = docOf(store).layout.plot?.outline.map((p) => p.x) ?? [];
    expect(Math.max(...xs) - Math.min(...xs)).toBe(30000);
    // Smaller than the house is allowed: the rooms past it are outlined instead.
    expect(store.setPlotSize(4000, 4000)).toBe(true);
    store.setPlotOutline(docOf(store).layout.plot?.outline.slice(0, 3) ?? []);
    store.removePlotCorner(0);
    expect(store.notice()).toBe('A plot has at least 3 corners.');
  });

  it('slopes the ground with height points and the tools, and keeps the heights while it is flat', async () => {
    const store = await loaded();
    store.setGroundMode('sloped');
    const id = store.addHeightPoint({ x: 12000, y: 7000 }, 1500);
    expect(store.selection()).toEqual({ kind: 'height', id });
    store.setHeightPointHeight(id ?? '', 2000);
    expect(docOf(store).layout.plot?.ground.points.find((p) => p.id === id)?.heightMm).toBe(2000);
    store.tiltPlot(90, 0.1);
    expect(docOf(store).layout.plot?.ground.points.length).toBeGreaterThan(4);
    store.setGroundMode('flat');
    expect(docOf(store).layout.plot?.ground.points.length).toBeGreaterThan(4);
    expect(store.selection()).toBeNull();
    store.removeHeightPoint(id ?? '');
    expect(docOf(store).layout.plot?.ground.points.some((p) => p.id === id)).toBe(false);
  });

  it('scatters the same rocks over a rocky area every time, all on the plot outside the house', async () => {
    const store = await loaded();
    const area = [
      { x: 6000, y: -5000 },
      { x: 13000, y: -5000 },
      { x: 13000, y: 0 },
      { x: 6000, y: 0 },
    ];
    const count = store.addRockyArea(area);
    expect(count).toBeGreaterThan(5);
    const first = docOf(store).garden.items.map((i) => i.position);
    store.undo();
    store.addRockyArea(area);
    expect(docOf(store).garden.items.map((i) => i.position)).toEqual(first);
    expect(
      store.addRockyArea([
        { x: 500, y: 500 },
        { x: 3500, y: 500 },
        { x: 3500, y: 2500 },
      ]),
    ).toBe(0);
  });

  it('outlines garden things past the plot and rooms reaching past it, without refusing them', async () => {
    const store = await loaded();
    const id = itemOf(store.addItem('c-tree', { x: 12000, y: 6000 }));
    store.setPlotSize(16000, 15000);
    expect(store.warned().has(`garden/${id}`)).toBe(true);
    store.setPlotOutline(
      [
        { x: 0, y: -6000 },
        { x: 14000, y: -6000 },
        { x: 14000, y: 9000 },
        { x: 0, y: 9000 },
      ].map((p) => ({ ...p, x: p.x + 2000 })),
    );
    expect(store.roomsOffPlot().has('a')).toBe(true);
    store.setPlotSize(40000, 40000);
    expect(store.roomsOffPlot().size).toBe(0);
  });

  it('saves a garden change with the version’s row version, and a plot change with the layout’s', async () => {
    const store = await loaded();
    store.addGardenShape('fences', fence);
    await store.flush();
    expect(saves[0].garden?.fences).toHaveLength(1);
    expect(saves[0].finishesVersion).toBe('f1');
    expect(saves[0].layout).toBeNull();
    store.setGroundCover('sand');
    await store.flush();
    expect(saves[1].layout?.plot?.ground.cover).toBe('sand');
    expect(saves[1].layoutVersion).toBe('l2');
    expect(saves[1].garden).toBeNull();
  });
});

describe('renameRooms', () => {
  it('gives new rooms their saved ids, scenes included, and leaves others alone', () => {
    const g = buildGeometry({ kind: 'rectangle', widthMm: 2000, depthMm: 2000 });
    const doc = {
      layout: { schemaVersion: 1 as const, floors: [], stairs: [], roofs: [] },
      rooms: [
        { id: 'a', name: 'A', floorLevel: 0, x: 0, y: 0, rotationDeg: 0 as const, geometry: g },
        { id: 'new-1', name: 'B', floorLevel: 0, x: 3000, y: 0, rotationDeg: 0 as const, geometry: g },
      ],
      scenes: { a: emptyScene(), 'new-1': emptyScene() },
      finishes: DEFAULT_HOUSE_FINISHES,
      garden: EMPTY_GARDEN,
    };
    const renamed = renameRooms(doc, { 'new-1': 'r2' });
    expect(renamed.rooms.map((r) => r.id)).toEqual(['a', 'r2']);
    expect(Object.keys(renamed.scenes)).toEqual(['a', 'r2']);
    expect(renameRooms(doc, { other: 'x' })).toBe(doc);
  });
});
