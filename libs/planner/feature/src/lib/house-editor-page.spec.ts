import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { buildGeometry, DEFAULT_HOUSE_FINISHES, emptyScene, placedPolygon } from '@spacecraft/planner/engine';
import { By } from '@angular/platform-browser';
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
import { HousePlanView } from './house-plan-view';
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

  it.each([
    ['a wide screen', false],
    ['a phone', true],
  ])('leaves the side bar closed after a drag on %s; a click on the item opens it', async (_, phone) => {
    fixture.componentInstance['narrow'].set(phone);
    button(/Plan/).click();
    await render();
    const added = store.addItem('c-lamp', { x: 1000, y: 1500 });
    if (!added) throw new Error('not added');
    store.select(null);
    await render();
    const svg = el().querySelector('sc-house-plan-view svg') as SVGSVGElement;
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
    svg.getScreenCTM = () => identity as unknown as DOMMatrix;
    const lamp = () => el().querySelector('sc-house-plan-view [aria-label^="Floor lamp"]');
    const send = (target: Element | null, type: string, x: number) =>
      target?.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: -1500 }), {
          pointerId: 1,
        }),
      );
    send(lamp(), 'pointerdown', 1000);
    send(svg, 'pointermove', 1500);
    await render();
    send(svg, 'pointerup', 1500);
    await render();
    expect(store.doc()?.scenes['a'].items[0].position).toMatchObject({ x: 1500, y: 1500 });
    expect(store.selection()).toMatchObject({ kind: 'item', roomId: 'a' });
    expect(el().querySelector('aside.inspector')).toBeNull();

    send(lamp(), 'pointerdown', 1500);
    send(svg, 'pointerup', 1500);
    await render();
    expect(el().querySelector('aside.inspector')).not.toBeNull();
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

  it('adds a room from Build next to the others, and a stair once there is a room above', async () => {
    button('Rectangle').click();
    await render();
    expect(store.rooms()).toHaveLength(3);
    const added = store.rooms()[2];
    expect(added.name).toBe('Room 3');
    expect(added.x).toBeGreaterThan(8000);
    expect(store.selection()).toEqual({ kind: 'room', roomId: added.id });

    // Adds the floor to climb to, and stays on this one.
    el().querySelector<HTMLButtonElement>('[data-testid="stairs-add-floor"]')?.click();
    await render();
    expect(store.floors()).toHaveLength(2);
    expect(store.level()).toBe(0);
    store.setLevel(1);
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

  /** The message over the plan or 3D view, and the button that does what it suggests. */
  const notice = () => el().querySelector('.canvas .notice p')?.textContent?.trim();
  const noticeAction = () => el().querySelector<HTMLButtonElement>('[data-testid="notice-action"]');

  it('from the new top floor, where a stair has nothing to climb to, brings one up from the floor below', async () => {
    button(/Floor above/).click();
    await render();
    store.addRoom('Upstairs', buildGeometry({ kind: 'rectangle', widthMm: 8100, depthMm: 3000 }), {
      x: 4050,
      y: 1500,
    });
    store.select(null);
    await render();
    expect(store.level()).toBe(1);
    const steps = store.history()?.past.length ?? 0;

    expect(button('Straight').disabled).toBe(false);
    button('Straight').click();
    await render();
    const stairs = store.doc()?.layout.stairs ?? [];
    expect(stairs).toHaveLength(1);
    expect(stairs[0].level).toBe(0);
    // The floor it stands on is shown, with the stair selected, and the change of floor is said.
    expect(store.level()).toBe(0);
    expect(store.selection()).toEqual({ kind: 'stair', stairId: stairs[0].id });
    expect(notice()).toMatch(/Stair added.*now on Ground floor/);
    expect(store.history()?.past.length).toBe(steps + 1);
    store.undo();
    expect(store.doc()?.layout.stairs).toEqual([]);
  });

  it('on a new floor with no rooms, adds a landing with the stair in one step and says so', async () => {
    button(/Floor above/).click();
    await render();
    const before = store.doc();
    button('Straight').click();
    await render();
    expect(store.doc()?.layout.stairs).toHaveLength(1);
    expect(store.rooms().find((r) => r.floorLevel === 1)?.name).toBe('Landing');
    expect(notice()).toMatch(/Landing was added on First floor.*now on Ground floor/);
    expect(store.level()).toBe(0);
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected stair');
    store.undo();
    expect(store.doc()).toBe(before);
  });

  it('in a one-floor house, adds the floor, a landing and the stair together, turns it, and undo goes back to one floor', async () => {
    button('Spiral').click();
    await render();
    expect(notice()).toMatch(/Landing was added on First floor/);
    expect(store.floors()).toHaveLength(2);
    expect(store.doc()?.layout.stairs).toHaveLength(1);
    const turn = store.selectedStair()?.rotationDeg ?? 0;
    button(/Turn 90°/).click();
    await render();
    expect(store.selectedStair()?.rotationDeg).toBe((turn + 90) % 360);
    store.undo();
    store.setLevel(1);
    store.undo();
    expect(store.floors()).toHaveLength(1);
    // The floor that was open is gone: the one left is shown.
    expect(store.level()).toBe(0);
  });

  it('offers the stair that fits when the pressed one does not', async () => {
    // Two small rooms: no straight flight fits in either.
    for (const id of ['a', 'b'])
      store.editRoom(id, () => buildGeometry({ kind: 'rectangle', widthMm: 2900, depthMm: 2900 }));
    button(/Floor above/).click();
    await render();
    store.addRoom('Box room', buildGeometry({ kind: 'rectangle', widthMm: 2900, depthMm: 2900 }), {
      x: 1500,
      y: 1500,
    });
    store.setLevel(0);
    await render();
    button('Straight').click();
    await render();
    expect(notice()).toMatch(/no space for a straight stair/i);
    expect(noticeAction()?.textContent?.trim()).toMatch(/^Add an? .+ stair instead$/);
    noticeAction()?.click();
    await render();
    expect(store.doc()?.layout.stairs).toHaveLength(1);
    expect(store.doc()?.layout.stairs[0].type).not.toBe('straight');
  });

  it('puts the first room of a new floor over the floor below', async () => {
    button(/Floor above/).click();
    await render();
    button('Rectangle').click();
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

  it('makes each shape from its tile, and a room by exact size from its page', async () => {
    for (const [label, corners] of [
      ['L-shaped', 6],
      ['T-shaped', 8],
      ['U-shaped', 8],
      ['Cut corner', 5],
      ['Angled', 4],
    ] as const) {
      button(label).click();
      await render();
      expect(store.rooms().at(-1)?.geometry.corners, label).toHaveLength(corners);
    }
    button('Exact size').click();
    await render();
    const name = el().querySelector<HTMLInputElement>('[data-testid="new-room-name"]');
    if (!name) throw new Error('no name field');
    name.value = 'Study';
    name.dispatchEvent(new Event('input'));
    // Not in a form, where Enter in a length would add the room before the other lengths are typed.
    expect(name.form).toBeNull();
    el().querySelector<HTMLButtonElement>('[data-testid="add-room"]')?.click();
    await render();
    expect(store.rooms().at(-1)?.name).toBe('Study');
    button('Build').click();
  });

  const openingsOf = (id: string) => store.rooms().find((r) => r.id === id)?.geometry.openings ?? [];
  const deleteKey = async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await render();
  };

  it('adds a door from Build to the selected room, and asks for one when nothing is selected', async () => {
    const target = () => el().querySelector('[data-testid="opening-target"]')?.textContent?.trim();
    expect(target()).toBe('Select a wall or a room first.');
    button('Entry door').click();
    await render();
    expect(store.notice()).toContain('Select the wall or room');
    expect([...openingsOf('a'), ...openingsOf('b')]).toHaveLength(0);

    store.select({ kind: 'room', roomId: 'b' });
    await render();
    expect(target()).toBe('Goes in Kitchen.');
    button('Entry door').click();
    await render();
    expect(openingsOf('b')).toMatchObject([{ type: 'door', style: 'entry' }]);

    const wall = store.rooms()[0].geometry.walls[1];
    store.select({ kind: 'wall', roomId: 'a', wallId: wall.id, interior: false });
    await render();
    expect(target()).toBe('Goes on wall 2 of Lounge.');
    button('Sliding window').click();
    await render();
    expect(openingsOf('a')).toMatchObject([{ type: 'window', style: 'sliding', wallId: wall.id }]);
  });

  it('removes a door or window clicked on the plan, with its button, its ring or the Delete key', async () => {
    button(/Plan/).click();
    store.select({ kind: 'room', roomId: 'a' });
    await render();
    button('Door').click();
    await render();
    button('Window').click();
    await render();
    store.select(null);
    await render();
    const targets = () => [...el().querySelectorAll<SVGGElement>('[data-opening]')];
    expect(targets().map((t) => t.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['Door of Lounge', 'Window of Lounge']),
    );
    const pick = async (label: string) => {
      const found = targets().find((t) => t.getAttribute('aria-label') === label);
      if (!found) throw new Error(`no ${label}`);
      for (const type of ['pointerdown', 'pointerup'])
        found.dispatchEvent(
          Object.assign(new MouseEvent(type, { bubbles: true, button: 0 }), { pointerId: 1 }),
        );
      await render();
    };

    await pick('Door of Lounge');
    expect(store.selection()).toMatchObject({ kind: 'opening', roomId: 'a' });
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected door or window');
    const selection = store.selection();
    const doc = store.doc();
    if (!selection || !doc) throw new Error('nothing selected');
    expect(houseRingActions(selection, doc).map((a) => a.label)).toEqual(['Remove door', 'Close']);
    button('Remove door').click();
    await render();
    expect(openingsOf('a').map((o) => o.type)).toEqual(['window']);

    await pick('Window of Lounge');
    await deleteKey();
    expect(openingsOf('a')).toHaveLength(0);
    expect(store.selection()).toBeNull();
    store.undo();
    expect(openingsOf('a').map((o) => o.type)).toEqual(['window']);
  });

  it("removes a room's own wall by its button, its ring or Delete, says so, and puts it back", async () => {
    const wall = store.rooms()[0].geometry.walls[0];
    const pickWall = async () => {
      store.select({ kind: 'wall', roomId: 'a', wallId: wall.id, interior: false });
      await render();
    };
    await pickWall();
    const doc = store.doc();
    const selection = store.selection();
    if (!doc || !selection) throw new Error('nothing selected');
    expect(houseRingActions(selection, doc).map((a) => a.label)).toContain('Remove wall');
    await deleteKey();
    // The room keeps its shape; the wall is an opening as wide as it was.
    expect(store.rooms()).toHaveLength(2);
    expect(store.rooms()[0].geometry.walls).toHaveLength(4);
    expect(openingsOf('a')).toMatchObject([
      { wallId: wall.id, type: 'passage', widthMm: 4000, heightMm: 2500 },
    ]);
    expect(store.selection()).toBeNull();
    expect(store.notice()).toContain('Wall 1 of Lounge is removed');

    store.undo();
    expect(openingsOf('a')).toHaveLength(0);
    await pickWall();
    button('Remove wall').click();
    await render();
    expect(openingsOf('a')).toHaveLength(1);

    // Its place can be selected, and the wall put back.
    button(/Plan/).click();
    await render();
    const gap = el().querySelector<SVGGElement>('[data-opening]');
    expect(gap?.getAttribute('aria-label')).toBe('Removed wall 1 of Lounge');
    store.select({ kind: 'opening', roomId: 'a', openingId: openingsOf('a')[0].id });
    await render();
    button('Put the wall back').click();
    await render();
    expect(openingsOf('a')).toHaveLength(0);
    expect(store.notice()).toContain('back');
  });

  it('makes one room of two when the wall between them is removed, selects it and says so', async () => {
    store.select({ kind: 'wall', roomId: 'a', wallId: 'w2', interior: false });
    await render();
    await deleteKey();
    expect(store.rooms()).toHaveLength(1);
    const [only] = store.rooms();
    expect(store.selection()).toEqual({ kind: 'room', roomId: only.id });
    expect(store.notice()).toMatch(/are now one room, .+\. Undo splits them again\./);
    store.undo();
    expect(store.rooms()).toHaveLength(2);
  });

  it('never leaves Delete silent: a locked item and the plot say why', async () => {
    const id = store.addItem('c-lamp', { x: 2000, y: 1500 });
    if (!id) throw new Error('no lamp');
    store.toggleItemLock(id.roomId, id.itemId);
    store.select({ kind: 'item', ...id });
    await render();
    await deleteKey();
    expect(store.doc()?.scenes[id.roomId].items).toHaveLength(1);
    expect(store.notice()).toContain('locked');
  });

  it('lists the doors and windows of the selected room, each with a remove button', async () => {
    store.select({ kind: 'room', roomId: 'a' });
    await render();
    button('Door').click();
    await render();
    store.select({ kind: 'room', roomId: 'a' });
    await render();
    const row = [...el().querySelectorAll('sc-opening-list li')].map((li) => li.textContent?.trim());
    expect(row).toHaveLength(1);
    expect(row[0]).toContain('Door');
    el().querySelector<HTMLButtonElement>('sc-opening-list button[aria-label^="Remove door"]')?.click();
    await render();
    expect(openingsOf('a')).toHaveLength(0);
  });

  it('draws walls inside a room, one undo step each, and refuses one that leaves it (ADR-158)', async () => {
    const inside = (id = 'a') => store.rooms().find((r) => r.id === id)?.geometry.interiorWalls ?? [];
    button('Draw walls').click();
    await render();
    expect(el().querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim()).toBe('Plan');
    const planView = fixture.debugElement.query(By.directive(HousePlanView))
      .componentInstance as HousePlanView;
    const at = async (x: number, y: number) => {
      planView.drawPoint.emit({ x, y });
      await render();
    };
    await at(1000, 500);
    await at(1000, 500); // The second half of a double click adds nothing.
    expect(inside()).toHaveLength(0);
    await at(1000, 2000);
    await at(3000, 2000);
    expect(inside().map((w) => [w.from, w.to])).toEqual([
      [
        { x: 1000, y: 500 },
        { x: 1000, y: 2000 },
      ],
      [
        { x: 1000, y: 2000 },
        { x: 3000, y: 2000 },
      ],
    ]);
    // Through the outside wall into the kitchen.
    await at(6000, 2000);
    expect(inside()).toHaveLength(2);
    expect(inside('b')).toHaveLength(0);
    expect(el().textContent).toContain('has to stay inside one room');

    button('Done').click();
    await render();
    store.undo();
    expect(inside()).toHaveLength(1);
  });

  it('selects an inside wall on the plan to size, move and remove it (ADR-158)', async () => {
    const inside = () => store.rooms().find((r) => r.id === 'a')?.geometry.interiorWalls ?? [];
    store.select({ kind: 'room', roomId: 'a' });
    await render();
    button('Add a wall').click();
    await render();
    expect(inside()).toHaveLength(1);
    const [added] = inside();
    expect(store.selection()).toMatchObject({ kind: 'wall', wallId: added.id });
    expect(el().querySelector('aside.inspector h3')?.textContent).toBe('Inside wall 1 of Lounge');

    button(/^\s*Plan\s*$/).click();
    await render();
    const wall = () => el().querySelector('[data-inside-wall]');
    expect(wall()?.getAttribute('aria-pressed')).toBe('true');
    const planView = fixture.debugElement.query(By.directive(HousePlanView))
      .componentInstance as HousePlanView;
    const move = (dx: number, dy: number, phase: 'move' | 'end') =>
      planView.gesture.emit({ kind: 'inside-wall', roomId: 'a', wallId: added.id, dx, dy, phase });
    move(200, 0, 'move');
    move(300, 100, 'move');
    move(9000, 0, 'end'); // Outside the room: it stays where it last fitted.
    expect(inside()[0].from).toEqual({ x: added.from.x + 300, y: added.from.y + 100 });
    store.undo();
    expect(inside()[0]).toEqual(added);

    const doc = store.doc();
    const selection = store.selection();
    if (!doc || !selection) throw new Error('no selection');
    expect(houseRingName(selection, doc, new Map())).toBe('inside wall 1 of Lounge');
    expect(houseRingActions(selection, doc).map((a) => a.id)).toEqual(['paint', 'delete', 'close']);
    expect(houseRingPoints(selection, doc)).toHaveLength(2);

    button('Remove wall').click();
    await render();
    expect(inside()).toHaveLength(0);
    expect(store.selection()).toBeNull();
    store.undo();
    await render();
    (wall() as SVGGElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await render();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    await render();
    expect(inside()).toHaveLength(0);
  });

  it('opens one toolbar menu at a time, and closes it with Escape or a press outside', async () => {
    const open = () =>
      [...el().querySelectorAll<HTMLElement>('.menu__body')].filter((m) => !m.hidden).map((m) => m.id);
    const press = async (id: string) => {
      el().querySelector<HTMLButtonElement>(id)?.click();
      await render();
    };
    expect(open()).toEqual([]);
    await press('#sc-menu-floors');
    await press('#sc-menu-view');
    expect(open()).toEqual(['sc-menu-view-body']);
    const roofs = [...el().querySelectorAll('.switch')].find((l) => l.textContent?.includes('Roofs'));
    const before = store.show().showRoofs;
    roofs?.querySelector('input')?.click();
    await render();
    expect(store.show().showRoofs).toBe(!before);
    expect(open()).toEqual(['sc-menu-view-body']);

    // Escape closes the menu, not the selection behind it.
    store.select({ kind: 'room', roomId: 'a' });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await render();
    expect(open()).toEqual([]);
    expect(store.selection()).toEqual({ kind: 'room', roomId: 'a' });

    await press('#sc-menu-more');
    el()
      .querySelector('.rail')
      ?.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 1 }));
    await render();
    expect(open()).toEqual([]);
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
    const svg = el().querySelector('sc-house-plan-view svg') as SVGSVGElement;
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => identity };
    svg.getScreenCTM = () => identity as unknown as DOMMatrix;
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
  const openOutdoor = async (page?: string) => {
    const rail = el().querySelector<HTMLButtonElement>('#sc-rail-outdoor');
    if (rail?.getAttribute('aria-expanded') !== 'true') rail?.click();
    await render();
    if (!page) return;
    el().querySelector<HTMLButtonElement>('sc-house-outdoor-panel .back')?.click();
    await render();
    el().querySelector<HTMLButtonElement>(`sc-house-outdoor-panel .tile[data-page="${page}"]`)?.click();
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
    expect(el().querySelector('.tile[data-page="ground"]')).toBeNull();
    await openOutdoor('plot');
    const sloped = el().querySelector<HTMLInputElement>('[data-testid="ground-sloped"]');
    sloped?.dispatchEvent(new Event('change'));
    await render();
    expect(store.plot()?.ground.mode).toBe('sloped');
    await openOutdoor('ground');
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

    await openOutdoor('plot');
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
    await openOutdoor('plot');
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
    await openOutdoor('plot');
    // Without a floor plan there is nothing to trace the plot on.
    expect(el().querySelector('[data-testid="trace-plot"]')).toBeNull();
    await openOutdoor('pools');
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
      'delete',
      'close',
    ]);
    expect(houseRingShape(wall)).toBe('arc');
    expect(houseRingName(wall, doc, new Map())).toBe('wall 1 of Kitchen');
    expect(houseRingPoints({ kind: 'room', roomId: 'gone' }, doc)).toBeNull();
  });
});
