import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  addInteriorWall,
  addOpening,
  buildGeometry,
  emptyScene,
  findItem,
  roomSize,
  wallFrames,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  DesignResponse,
  RoomGeometry,
  RoomResponse,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CataloguePanel } from './catalogue-panel';
import { DesignView3d } from './design-view-3d';
import { DesignPlanView } from './design-plan-view';
import { DesignPlanner } from './design-planner';
import { AUTOSAVE_DELAY_MS, DesignPlannerStore } from './design-planner.store';
import { CATALOGUE_DRAG_TYPE } from './design-view-3d';
import { FinishesPanel } from './finishes-panel';
import * as imageExport from './image-export';
import { downloadImage } from './image-export';
import { ItemInspector } from './item-inspector';
import { MAX_FAVOURITES, MAX_RECENT, MyItemsStore } from './my-items.store';
import { unsavedDesignGuard } from './unsaved-design.guard';

// jsdom has no WebGL: the 3D view must fall back without taking the page down.
vi.mock('@spacecraft/planner/three', () => ({
  PlannerView: class {
    constructor() {
      throw new Error('WebGL is not available');
    }
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const geometry = (): RoomGeometry => buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });

function catalogueItem(
  id: string,
  name: string,
  overrides: Partial<CatalogueItemResponse> = {},
): CatalogueItemResponse {
  return {
    id,
    name,
    category: 'living',
    widthMm: 2000,
    depthMm: 900,
    heightMm: 800,
    elevationMm: 0,
    minScale: 0.5,
    maxScale: 1.5,
    variants: [
      { name: 'Sage', colourHex: '#8A9E8B' },
      { name: 'Navy', colourHex: '#33415C' },
    ],
    licence: 'CC0-1.0',
    attribution: null,
    sourceUrl: null,
    modelUrl: `/media/catalogue/${id}.glb`,
    modelBytes: 1000,
    thumbnailUrl: `/media/catalogue/${id}.webp`,
    isActive: true,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version: 'c1',
    ...overrides,
  };
}

const SOFA = catalogueItem('c-sofa', 'Sofa');
const RUG = catalogueItem('c-rug', 'Round rug', {
  category: 'decor',
  widthMm: 1600,
  depthMm: 1600,
  heightMm: 10,
  variants: [],
});
const LAMP = catalogueItem('c-lamp', 'Floor lamp', {
  category: 'decor',
  widthMm: 400,
  depthMm: 400,
  heightMm: 1600,
  variants: [],
});
const RETIRED = catalogueItem('c-old', 'Old armchair', {
  widthMm: 800,
  depthMm: 800,
  isActive: false,
  variants: [],
});

function placed(
  id: string,
  catalogue: CatalogueItemResponse,
  x: number,
  y: number,
  extra: Partial<SceneItem> = {},
): SceneItem {
  return {
    id,
    catalogueItemId: catalogue.id,
    variant: catalogue.variants[0]?.name ?? null,
    position: { x, y, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: catalogue.widthMm, d: catalogue.depthMm, h: catalogue.heightMm },
    locked: false,
    ...extra,
  };
}

function design(
  scene: SceneDocument = emptyScene(),
  version = 'v1',
  catalogue: CatalogueItemResponse[] = [],
): DesignResponse {
  return {
    id: 'd1',
    roomId: 'r1',
    projectId: 'p1',
    name: 'Current state',
    isCurrentState: true,
    scene,
    catalogue,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version,
  };
}

let designCount = 1;
let roomVersions = 1;

/** The id of the wall whose outward side faces `direction` (east: x 1). */
const wallFacing = (g: RoomGeometry, nx: number, ny: number): string =>
  wallFrames(g).find((f) => Math.round(f.nx) === nx && Math.round(f.ny) === ny)?.wall.id ?? '';

function room(): RoomResponse {
  const g = geometry();
  return {
    id: 'r1',
    projectId: 'p1',
    name: 'Lounge',
    floorLevel: 0,
    sortOrder: 0,
    planRotationDeg: 0,
    ceilingHeightMm: g.ceilingHeightMm,
    geometry: g,
    templateId: null,
    photoCount: 0,
    designCount,
    currentDesignId: 'd1',
    coverThumbnailUrl: null,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    version: 'r-v1',
  };
}

let versions = 1;
let initial: DesignResponse;

function apiMock() {
  return {
    getDesign: vi.fn(async () => initial),
    getRoom: vi.fn(async () => room()),
    getProject: vi.fn(async () => ({ name: 'Flat', recentColours: ['#FFFFFF'] })),
    listWholeCatalogue: vi.fn(async () => [SOFA, RUG, LAMP]),
    listWallTextures: vi.fn(async () => []),
    saveScene: vi.fn<ProjectsApi['saveScene']>(async (_id, scene) => design(scene, `v${++versions}`, [])),
    saveDesignRoom: vi.fn<ProjectsApi['saveDesignRoom']>(async (_id, request) => ({
      room: { ...room(), geometry: request.geometry, version: `r-v${++roomVersions}` },
      design: design(request.scene, `v${++versions}`, []),
    })),
    saveRecentColours: vi.fn(async (_id: string, colours: readonly string[]) => [...colours]),
    mediaUrl: vi.fn((path: string | null) => path),
    getCatalogueLists: vi.fn(async () => ({ favourites: [RUG], recent: [] as CatalogueItemResponse[] })),
    addFavourite: vi.fn<(id: string) => Promise<undefined>>(async () => undefined),
    removeFavourite: vi.fn<(id: string) => Promise<undefined>>(async () => undefined),
    touchRecent: vi.fn<(id: string) => Promise<undefined>>(async () => undefined),
  };
}

let api: ReturnType<typeof apiMock>;

beforeEach(() => {
  versions = 1;
  roomVersions = 1;
  designCount = 1;
  initial = design();
  api = apiMock();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      DesignPlannerStore,
      { provide: ProjectsApi, useValue: api },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function loadedStore(): Promise<InstanceType<typeof DesignPlannerStore>> {
  const store = TestBed.inject(DesignPlannerStore);
  await store.load('d1');
  await settle();
  return store;
}

describe('DesignPlannerStore', () => {
  it('loads the design, room, catalogue and recent colours, with retired placed items still drawable', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', RETIRED, 1000, 1000)] }, 'v1', [RETIRED]);
    const store = await loadedStore();

    expect(store.room()?.name).toBe('Lounge');
    expect(store.projectName()).toBe('Flat');
    expect(store.recentColours()).toEqual(['#FFFFFF']);
    expect(store.scene()?.items).toHaveLength(1);
    expect(store.catalogueById().get('c-old')?.isActive).toBe(false);
    expect(store.problems()).toEqual([]);
    expect(store.dirty()).toBe(false);
  });

  it('says when the design does not exist (or is not yours)', async () => {
    api.getDesign.mockRejectedValueOnce(new ApiError(404, 'design_not_found', 'Not found', null, {}));
    const store = await loadedStore();
    expect(store.notFound()).toBe(true);
    expect(store.scene()).toBeNull();
  });

  it('adds an item against a wall, selects it and saves it automatically with the loaded version', async () => {
    const store = await loadedStore();
    vi.useFakeTimers();

    const id = store.add('c-sofa', { x: 2000, y: 2500 });
    const item = findItem(store.scene() as SceneDocument, id as string);
    // Back face within 150 mm of the top wall (y = 3000): snapped flat against it.
    expect(item?.position).toEqual({ x: 2000, y: 2550, elevationMm: 0 });
    expect(item?.variant).toBe('Sage');
    expect(store.selectedId()).toBe(id);
    expect(store.dirty()).toBe(true);

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 100);
    expect(api.saveScene).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);

    expect(api.saveScene).toHaveBeenCalledTimes(1);
    expect(api.saveScene.mock.calls[0][2]).toBe('v1');
    expect(store.dirty()).toBe(false);
    expect(store.design()?.version).toBe('v2');
  });

  it('merges a drag into one undo step and saves only after it ends', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1000)] });
    const store = await loadedStore();
    vi.useFakeTimers();

    store.dragTo('i1', { x: 1200, y: 1000 }, 'move');
    store.dragTo('i1', { x: 1400, y: 1100 }, 'move');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(api.saveScene).not.toHaveBeenCalled();

    store.dragTo('i1', { x: 1500, y: 1200 }, 'end');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(api.saveScene).toHaveBeenCalledTimes(1);

    store.undo();
    expect(findItem(store.scene() as SceneDocument, 'i1')?.position).toMatchObject({ x: 1000, y: 1000 });
    store.redo();
    expect(findItem(store.scene() as SceneDocument, 'i1')?.position).toMatchObject({ x: 1500, y: 1200 });
  });

  it('gives an item its own angle back once a drag has passed a wall that squared it up', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1500, { rotationDeg: 4 })] });
    const store = await loadedStore();
    const now = () => findItem(store.scene() as SceneDocument, 'i1');
    store.dragTo('i1', { x: 1000, y: 2790 }, 'move');
    expect(now()?.rotationDeg).toBe(0);
    store.dragTo('i1', { x: 1000, y: 1500 }, 'move');
    expect(now()?.rotationDeg).toBe(4);
    store.dragTo('i1', { x: 1200, y: 1500 }, 'end');
    expect(now()).toMatchObject({ rotationDeg: 4, position: { x: 1200, y: 1500 } });
  });

  it('keeps a dragged item at the room, however far out the pointer points', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1500)] });
    const store = await loadedStore();
    store.dragTo('i1', { x: -19728, y: 25569 }, 'end');
    const at = findItem(store.scene() as SceneDocument, 'i1')?.position;
    expect(at?.x).toBeGreaterThanOrEqual(0);
    expect(at?.y).toBeLessThanOrEqual(3000);
  });

  it('turns with the handle in 15 degree steps, or freely', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1000)] });
    const store = await loadedStore();
    store.rotateTo('i1', 37, 'move');
    expect(findItem(store.scene() as SceneDocument, 'i1')?.rotationDeg).toBe(30);
    store.rotateTo('i1', 37, 'end', true);
    expect(findItem(store.scene() as SceneDocument, 'i1')?.rotationDeg).toBe(37);
    store.undo();
    expect(findItem(store.scene() as SceneDocument, 'i1')?.rotationDeg).toBe(0);
  });

  it('keeps locked items in place and undoes a delete', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1000, { locked: true })] });
    const store = await loadedStore();
    store.select('i1');

    store.dragTo('i1', { x: 2000, y: 2000 }, 'end');
    store.remove('i1');
    store.nudge('i1', 100, 0);
    expect(store.scene()?.items[0].position).toMatchObject({ x: 1000, y: 1000 });
    expect(store.dirty()).toBe(false);

    store.toggleLock('i1');
    store.remove('i1');
    expect(store.scene()?.items).toHaveLength(0);
    expect(store.selectedId()).toBeNull();
    store.undo();
    expect(store.scene()?.items).toHaveLength(1);
  });

  it('puts pressed items on free floor instead of stacking them in the middle', async () => {
    const store = await loadedStore();
    store.add('c-sofa');
    store.add('c-sofa');
    store.add('c-lamp');
    expect(store.scene()?.items).toHaveLength(3);
    expect(store.warnings()).toEqual([]);
  });

  it('clears the selection when undo removes the selected item', async () => {
    const store = await loadedStore();
    store.add('c-lamp');
    expect(store.selectedItem()).not.toBeNull();
    store.undo();
    expect(store.selectedId()).toBeNull();
  });

  it('warns about overlaps but not about a rug under furniture', async () => {
    initial = design({
      ...emptyScene(),
      items: [placed('rug', RUG, 2000, 1500), placed('a', SOFA, 2000, 1500), placed('b', LAMP, 2500, 1500)],
    });
    const store = await loadedStore();
    expect([...store.warnedIds()].sort()).toEqual(['a', 'b']);
  });

  it('remembers paint colours for the project and saves them after a pause', async () => {
    const store = await loadedStore();
    vi.useFakeTimers();
    store.paintWall(null, { kind: 'paint', colour: '#7a8f7b', sheen: 'satin' });
    store.paintWall('w1', { kind: 'paint', colour: '#c46f4e', sheen: 'matte' });

    expect(store.scene()?.finishes.wallDefault).toEqual({ kind: 'paint', colour: '#7A8F7B', sheen: 'satin' });
    expect(store.recentColours()).toEqual(['#C46F4E', '#7A8F7B', '#FFFFFF']);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 10);
    expect(api.saveRecentColours).toHaveBeenCalledTimes(1);
    expect(api.saveRecentColours).toHaveBeenCalledWith('p1', ['#C46F4E', '#7A8F7B', '#FFFFFF']);
  });

  it('stops on a conflict until the user picks a version', async () => {
    const store = await loadedStore();
    api.saveScene.mockRejectedValueOnce(new ApiError(412, 'precondition_failed', 'Stale', null, {}));
    store.add('c-lamp');
    expect(await store.save()).toBe(false);
    expect(store.conflict()).toBe(true);

    vi.useFakeTimers();
    store.setLighting('evening');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(api.saveScene).toHaveBeenCalledTimes(1);
    vi.useRealTimers();

    // Keep mine: saves over the newer version.
    api.getDesign.mockResolvedValueOnce(design(emptyScene(), 'v9'));
    expect(await store.overwrite()).toBe(true);
    expect(api.saveScene.mock.calls[1][2]).toBe('v9');
    expect(store.conflict()).toBe(false);
    expect(store.scene()?.lighting.mode).toBe('evening');
  });

  it('loads the other version when the user discards theirs', async () => {
    const store = await loadedStore();
    api.saveScene.mockRejectedValueOnce(new ApiError(412, 'precondition_failed', 'Stale', null, {}));
    store.add('c-lamp');
    await store.save();
    initial = design({ ...emptyScene(), lighting: { mode: 'evening' } }, 'v5');
    await store.discardAndReload();
    expect(store.conflict()).toBe(false);
    expect(store.scene()?.items).toHaveLength(0);
    expect(store.scene()?.lighting.mode).toBe('evening');
    expect(store.dirty()).toBe(false);
  });

  it('keeps edits made while a save is in flight and saves them next', async () => {
    const store = await loadedStore();
    let release!: () => void;
    api.saveScene.mockImplementationOnce(
      (_id: string, scene: SceneDocument) =>
        new Promise((resolve) => (release = () => resolve(design(scene, 'v2')))),
    );
    store.add('c-lamp');
    const first = store.save();
    store.setLighting('evening');
    release();
    expect(await first).toBe(true);
    expect(store.dirty()).toBe(true);
    expect(await store.flush()).toBe(true);
    expect(api.saveScene).toHaveBeenCalledTimes(2);
    expect(api.saveScene.mock.calls[1][2]).toBe('v2');
    expect(store.dirty()).toBe(false);
  });

  it('does not save a scene the server would refuse, and says why', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', SOFA, 1000, 1000)] });
    api.listWholeCatalogue.mockResolvedValueOnce([]);
    const store = await loadedStore();
    store.setLighting('evening');
    expect(store.problems().length).toBeGreaterThan(0);
    expect(await store.save()).toBe(false);
    expect(await store.flush()).toBe(false);
    expect(api.saveScene).not.toHaveBeenCalled();
  });

  it('shows the server message when a save fails for another reason', async () => {
    const store = await loadedStore();
    api.saveScene.mockRejectedValueOnce(
      new ApiError(400, 'validation_failed', 'Invalid', null, { items: ['Too many items.'] }),
    );
    store.add('c-lamp');
    expect(await store.save()).toBe(false);
    expect(store.error()).toBe('Too many items.');
    expect(store.dirty()).toBe(true);
  });

  it('resizes within the catalogue limits and changes the variant', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', SOFA, 2000, 1500)] });
    const store = await loadedStore();
    store.resize('i1', { w: 9000 });
    expect(store.scene()?.items[0].dimensionsMm.w).toBe(3000);
    store.resetSize('i1');
    expect(store.scene()?.items[0].dimensionsMm.w).toBe(2000);
    store.setVariant('i1', 'Navy');
    expect(store.scene()?.items[0].variant).toBe('Navy');
  });

  it('names an item and replaces it with another model in the same spot (ADR-119)', async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', SOFA, 2000, 1500, { label: 'Fan' })] });
    const store = await loadedStore();
    store.setLabel('i1', ' Desk fan ');
    expect(store.scene()?.items[0].label).toBe('Desk fan');
    expect(store.replaceWith('i1', LAMP.id)).toBe(true);
    const item = store.scene()?.items[0];
    expect(item?.catalogueItemId).toBe(LAMP.id);
    expect(item?.position).toEqual({ x: 2000, y: 1500, elevationMm: 0 });
    expect(item?.dimensionsMm).toEqual({ w: 400, d: 400, h: 1600 });
    expect(item?.label).toBeUndefined();
    expect(store.replaceWith('i1', 'not-in-catalogue')).toBe(false);
    store.undo();
    expect(store.scene()?.items[0].label).toBe('Desk fan');
  });
});

describe('unsavedDesignGuard', () => {
  it('saves before leaving and only asks when that fails', async () => {
    const confirm = vi.spyOn(globalThis, 'confirm').mockReturnValue(false);
    const run = (ok: boolean) =>
      TestBed.runInInjectionContext(() =>
        unsavedDesignGuard({ flush: async () => ok }, null as never, null as never, null as never),
      );
    expect(await run(true)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(await run(false)).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });
});

describe('CataloguePanel', () => {
  let fixture: ComponentFixture<CataloguePanel>;
  const el = () => fixture.nativeElement as HTMLElement;
  const names = () =>
    [...el().querySelectorAll('.name')].map((n) => n.textContent?.trim().replace(/^Add /, ''));

  beforeEach(async () => {
    fixture = TestBed.createComponent(CataloguePanel);
    fixture.componentRef.setInput('items', [SOFA, LAMP, RUG, RETIRED]);
    await fixture.whenStable();
  });

  it('lists active items and filters by search, category and size', async () => {
    expect(names()).toEqual(['Floor lamp', 'Round rug', 'Sofa']);

    const search = el().querySelector<HTMLInputElement>('input[type=search]') as HTMLInputElement;
    search.value = 'LAMP';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(names()).toEqual(['Floor lamp']);

    search.value = '';
    search.dispatchEvent(new Event('input'));
    const living = [...el().querySelectorAll<HTMLButtonElement>('.chip')].find(
      (b) => b.textContent?.trim() === 'Living',
    );
    living?.click();
    await fixture.whenStable();
    expect(names()).toEqual(['Sofa']);

    (el().querySelector('.chip') as HTMLButtonElement).click();
    const size = el().querySelector('select') as HTMLSelectElement;
    size.value = 'small';
    size.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(names()).toEqual(['Floor lamp']);
  });

  it('adds on press and offers the item id on drag', async () => {
    const added: string[] = [];
    fixture.componentInstance.added.subscribe((id) => added.push(id));
    const card = el().querySelector<HTMLButtonElement>('.card') as HTMLButtonElement;
    expect(card.textContent).toContain('Add Floor lamp');
    card.click();
    expect(added).toEqual(['c-lamp']);

    const data = new Map<string, string>();
    const event = new Event('dragstart') as Event & { dataTransfer: unknown };
    event.dataTransfer = { setData: (t: string, v: string) => data.set(t, v), effectAllowed: '' };
    card.dispatchEvent(event);
    expect(data.get(CATALOGUE_DRAG_TYPE)).toBe('c-lamp');
  });
});

describe('FinishesPanel', () => {
  let fixture: ComponentFixture<FinishesPanel>;
  const el = () => fixture.nativeElement as HTMLElement;
  let painted: { wallId: string | null; colour: string; sheen: string; kind: string }[];

  beforeEach(async () => {
    painted = [];
    fixture = TestBed.createComponent(FinishesPanel);
    fixture.componentRef.setInput('tab', 'paint');
    fixture.componentRef.setInput('scene', emptyScene());
    fixture.componentRef.setInput('walls', [
      { id: 'w1', label: 'Wall 1' },
      { id: 'w2', label: 'Wall 2' },
    ]);
    fixture.componentRef.setInput('recent', ['#123456']);
    fixture.componentInstance.painted.subscribe((p) => painted.push({ wallId: p.wallId, ...p.finish }));
    await fixture.whenStable();
  });

  it('paints all walls or one wall from palettes, recent colours and typed hex codes', async () => {
    (el().querySelector('[aria-label="#123456"]') as HTMLButtonElement).click();
    expect(painted.at(-1)).toEqual({ wallId: null, kind: 'paint', colour: '#123456', sheen: 'matte' });

    const target = el().querySelector('select') as HTMLSelectElement;
    target.value = 'w2';
    target.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    (el().querySelector('[aria-label="#C46F4E"]') as HTMLButtonElement).click();
    expect(painted.at(-1)).toMatchObject({ wallId: 'w2', colour: '#C46F4E' });

    const hex = el().querySelector<HTMLInputElement>('.hex') as HTMLInputElement;
    hex.value = 'zzz';
    hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(el().querySelector('[role=alert]')?.textContent).toContain('six hex digits');
    hex.value = 'a1b2c3';
    hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(painted.at(-1)).toMatchObject({ wallId: 'w2', colour: '#A1B2C3' });
    expect(el().querySelector('[role=alert]')).toBeNull();
  });

  it('changes the sheen and only offers the photo when a wall has one', async () => {
    expect(el().querySelector('input[type=checkbox]')).toBeNull();
    fixture.componentRef.setInput('photoWalls', new Set(['w1']));
    await fixture.whenStable();
    expect(el().querySelector('input[type=checkbox]')).not.toBeNull();

    const gloss = [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')].find(
      (b) => b.textContent?.trim() === 'Gloss',
    );
    gloss?.click();
    expect(painted.at(-1)).toMatchObject({ wallId: null, sheen: 'gloss' });
  });

  it('picks a floor and its direction', async () => {
    const floors: { materialId: string; rotationDeg?: number }[] = [];
    fixture.componentInstance.floorChanged.subscribe((f) => floors.push(f));
    fixture.componentRef.setInput('tab', 'floor');
    await fixture.whenStable();
    const materials = [...el().querySelectorAll<HTMLButtonElement>('.material')];
    expect(materials.length).toBeGreaterThanOrEqual(8);
    expect(materials[0].getAttribute('aria-pressed')).toBe('true');
    materials.find((m) => m.textContent?.includes('concrete'))?.click();
    expect(floors.at(-1)).toEqual({ materialId: 'concrete' });
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')][1].click();
    expect(floors.at(-1)).toEqual({ materialId: 'oak', rotationDeg: 90 });
  });
});

describe('ItemInspector', () => {
  it('shows the item, disables changes while locked and still allows unlocking', async () => {
    const fixture = TestBed.createComponent(ItemInspector);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('item', placed('i1', SOFA, 1000, 1000, { locked: true }));
    fixture.componentRef.setInput('catalogue', SOFA);
    fixture.componentRef.setInput('warning', 'It overlaps the floor lamp.');
    await fixture.whenStable();

    const button = (text: string) =>
      [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text));
    expect(el.querySelector('h2')?.textContent).toContain('Sofa');
    expect(el.querySelector('[role=status]')?.textContent).toContain('overlaps');
    expect(button('Delete')?.disabled).toBe(true);
    expect(button('Sage')?.disabled).toBe(true);
    expect(button('Unlock')?.disabled).toBe(false);

    fixture.componentRef.setInput('item', placed('i1', SOFA, 1000, 1000));
    await fixture.whenStable();
    const variants: string[] = [];
    fixture.componentInstance.variant.subscribe((v) => variants.push(v));
    button('Navy')?.click();
    expect(variants).toEqual(['Navy']);
    expect(button('Delete')?.disabled).toBe(false);
  });
});

describe('ItemInspector labels (ADR-119)', () => {
  it('shows a labelled box by its label, renames it as plain text and offers models like it first', async () => {
    const box = catalogueItem('c-box', 'Box', { category: 'decor', variants: [] });
    const fan = catalogueItem('c-fan', 'Ceiling fan', { category: 'decor', variants: [] });
    const fixture = TestBed.createComponent(ItemInspector);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('item', placed('i1', box, 1000, 1000, { label: 'Fan' }));
    fixture.componentRef.setInput('catalogue', box);
    fixture.componentRef.setInput('choices', [box, SOFA, fan, LAMP, RETIRED]);
    await fixture.whenStable();

    expect(el.querySelector('h2')?.textContent?.trim()).toBe('Fan');
    expect(el.querySelector('.meta')?.textContent).toContain('Box');
    const groups = [...el.querySelectorAll('optgroup')].map((g) => g.label);
    expect(groups).toEqual(['Like "Fan"', 'living', 'decor']);
    expect(el.querySelector<HTMLSelectElement>('#sc-item-replace')?.value).toBe('c-fan');
    expect(el.querySelector('#sc-item-replace')?.textContent).not.toContain('Old armchair');

    const renamed: string[] = [];
    const replaced: string[] = [];
    fixture.componentInstance.renamed.subscribe((v) => renamed.push(v));
    fixture.componentInstance.replaced.subscribe((v) => replaced.push(v));
    const name = el.querySelector('#sc-item-name') as HTMLInputElement;
    expect(name.maxLength).toBe(60);
    name.value = '<img src=x>';
    name.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(renamed).toEqual([]);
    expect(el.querySelector('[role=alert]')?.textContent).toContain('plain text');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    name.value = 'Desk fan';
    name.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(renamed).toEqual(['Desk fan']);
    expect(el.querySelector('[role=alert]')).toBeNull();

    [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Replace'))
      ?.click();
    expect(replaced).toEqual(['c-fan']);
  });
});

describe('DesignPlannerStore room editing (ADR-121)', () => {
  const east = () => wallFacing(geometry(), 1, 0);

  it('drags a wall out with the furniture against it, as one undo step for room and furniture', async () => {
    // The lamp stands against the east wall (x = 4000); the sofa stands in the middle.
    initial = design({
      ...emptyScene(),
      items: [placed('lamp', LAMP, 3800, 1500), placed('sofa', SOFA, 2000, 1500)],
    });
    const store = await loadedStore();

    store.moveWall(east(), 200, 'move');
    store.moveWall(east(), 500, 'move');
    store.moveWall(east(), 500, 'end');

    expect(roomSize(store.geometry() as RoomGeometry).widthMm).toBe(4500);
    expect(findItem(store.scene() as SceneDocument, 'lamp')?.position.x).toBe(4300);
    expect(findItem(store.scene() as SceneDocument, 'sofa')?.position.x).toBe(2000);
    expect(store.notice()).toBe('Moved with the wall: Floor lamp.');
    expect(store.dirty()).toBe(true);

    store.undo();
    expect(roomSize(store.geometry() as RoomGeometry).widthMm).toBe(4000);
    expect(findItem(store.scene() as SceneDocument, 'lamp')?.position.x).toBe(3800);
    expect(store.dirty()).toBe(false);
    store.redo();
    expect(roomSize(store.geometry() as RoomGeometry).widthMm).toBe(4500);
  });

  it("replaces the room and its scene with the wizard's in one undo step, and refuses an invalid room", async () => {
    initial = design({ ...emptyScene(), items: [placed('sofa', SOFA, 2000, 1500)] });
    const store = await loadedStore();
    const wizardGeometry = buildGeometry({ kind: 'rectangle', widthMm: 3500, depthMm: 3200 });
    const wizardScene = { ...emptyScene(), items: [placed('lamp', LAMP, 500, 500)] };

    expect(
      store.replaceRoom({ ...wizardGeometry, corners: wizardGeometry.corners.slice(0, 2) }, wizardScene),
    ).toBe(false);
    expect(store.dirty()).toBe(false);

    expect(store.replaceRoom(wizardGeometry, wizardScene)).toBe(true);
    expect(roomSize(store.geometry() as RoomGeometry)).toMatchObject({ widthMm: 3500, lengthMm: 3200 });
    expect((store.scene() as SceneDocument).items.map((i) => i.id)).toEqual(['lamp']);
    expect(store.dirty()).toBe(true);

    store.undo();
    expect(roomSize(store.geometry() as RoomGeometry).widthMm).toBe(4000);
    expect((store.scene() as SceneDocument).items.map((i) => i.id)).toEqual(['sofa']);
    expect(store.dirty()).toBe(false);
  });

  it('saves a changed room with the scene in one request, both versions checked, then scenes alone again', async () => {
    const store = await loadedStore();
    expect(store.setRoomSize('length', 3600)).toBe(true);

    expect(await store.save()).toBe(true);
    expect(api.saveScene).not.toHaveBeenCalled();
    expect(api.saveDesignRoom).toHaveBeenCalledTimes(1);
    const [id, request, version] = api.saveDesignRoom.mock.calls[0];
    expect([id, request.roomVersion, version]).toEqual(['d1', 'r-v1', 'v1']);
    expect(roomSize(request.geometry).lengthMm).toBe(3600);
    expect(store.room()?.version).toBe('r-v2');
    expect(store.dirty()).toBe(false);

    store.setLighting('evening');
    expect(await store.save()).toBe(true);
    expect(api.saveScene).toHaveBeenCalledTimes(1);
    expect(api.saveDesignRoom).toHaveBeenCalledTimes(1);
  });

  it('refuses a size the room cannot take and leaves it unchanged', async () => {
    const store = await loadedStore();
    expect(store.setRoomSize('width', 50)).toBe(false);
    expect(roomSize(store.geometry() as RoomGeometry).widthMm).toBe(4000);
    expect(store.dirty()).toBe(false);
  });

  it('says once that other designs share the shape but keep their furniture', async () => {
    designCount = 3;
    const store = await loadedStore();
    store.setRoomSize('width', 4200);
    expect(store.notice()).toBe(
      'This room has 3 designs. The new shape is theirs too, but their furniture is not moved.',
    );
    store.setRoomSize('width', 4400);
    expect(store.notice()).toBeNull();
  });

  it('on a room conflict, keeps mine by saving over the newer room and design versions', async () => {
    const store = await loadedStore();
    store.setRoomSize('width', 4500);
    api.saveDesignRoom.mockRejectedValueOnce(new ApiError(412, 'precondition_failed', 'Stale', null, {}));
    expect(await store.save()).toBe(false);
    expect(store.conflict()).toBe(true);

    api.getDesign.mockResolvedValueOnce(design(emptyScene(), 'v7'));
    api.getRoom.mockResolvedValueOnce({ ...room(), version: 'r-v5' });
    expect(await store.overwrite()).toBe(true);
    const [, request, version] = api.saveDesignRoom.mock.calls[1];
    expect([request.roomVersion, version]).toEqual(['r-v5', 'v7']);
    expect(roomSize(request.geometry).widthMm).toBe(4500);
  });

  it('moves furniture standing outside the walls back inside, and says which', async () => {
    initial = design({
      ...emptyScene(),
      items: [placed('lamp', LAMP, 4300, 1500), placed('sofa', SOFA, 2000, 1500)],
    });
    const store = await loadedStore();
    expect([...store.outsideIds()]).toEqual(['lamp']);

    expect(store.moveAllInside()).toBe(1);
    expect(findItem(store.scene() as SceneDocument, 'lamp')?.position.x).toBe(3800);
    expect(store.outsideIds().size).toBe(0);
    expect(store.notice()).toBe('Moved inside: Floor lamp.');
  });

  it('removes the extra copies of an item placed more than once in nearly one spot', async () => {
    initial = design({
      ...emptyScene(),
      items: [
        placed('a', SOFA, 2000, 1500),
        placed('b', SOFA, 2100, 1500),
        placed('c', SOFA, 2000, 1600),
        placed('far', SOFA, 2000, 500),
      ],
    });
    const store = await loadedStore();
    expect(store.duplicates()).toEqual([['a', 'b', 'c']]);

    expect(store.tidyDuplicates()).toBe(2);
    expect(store.scene()?.items.map((i) => i.id)).toEqual(['a', 'far']);
    expect(store.notice()).toBe('Removed 2 duplicate items.');
    store.undo();
    expect(store.scene()?.items).toHaveLength(4);
  });

  it('adds, moves and removes dimension lines as undoable edits', async () => {
    const store = await loadedStore();
    expect(store.addMeasure({ x: 0, y: 0 }, { x: 4000, y: 0 })).toBe(true);
    store.moveMeasure('m1', { x: 0, y: 0 }, { x: 2000, y: 0 });
    expect(store.scene()?.measures).toEqual([{ id: 'm1', a: { x: 0, y: 0 }, b: { x: 2000, y: 0 } }]);
    store.removeMeasure('m1');
    expect(store.scene()?.measures).toBeUndefined();
    store.undo();
    expect(store.scene()?.measures).toHaveLength(1);
    expect(store.addMeasure({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe(false);
  });
});

describe('DesignPlanView', () => {
  it('draws walls with lengths, items as buttons and the selected item with its clearances', async () => {
    const fixture = TestBed.createComponent(DesignPlanView);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('geometry', geometry());
    fixture.componentRef.setInput('scene', {
      ...emptyScene(),
      items: [placed('a', SOFA, 2000, 1000), placed('rug', RUG, 2000, 1500)],
    });
    fixture.componentRef.setInput('catalogue', new Map([SOFA, RUG].map((c) => [c.id, c])));
    fixture.componentRef.setInput('warnedIds', new Set(['a']));
    await fixture.whenStable();

    expect([...el.querySelectorAll('.dim')].map((d) => d.textContent?.trim())).toEqual(
      expect.arrayContaining(['4.00 m', '3.00 m']),
    );
    const items = [...el.querySelectorAll<SVGGElement>('g.item')];
    // Rugs draw first, under the furniture.
    expect(items.map((i) => i.getAttribute('aria-label'))).toEqual(['Round rug', 'Sofa, needs attention']);
    expect(el.querySelector('.clearance')).toBeNull();

    const selected: (string | null)[] = [];
    fixture.componentInstance.selected.subscribe((id) => selected.push(id));
    items[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(selected).toEqual(['a']);

    fixture.componentRef.setInput('selectedId', 'a');
    await fixture.whenStable();
    expect(el.querySelectorAll('.clearance').length).toBe(4);
    expect(el.querySelector('.handle')).not.toBeNull();
  });

  it('exports the design without the selection, its clearances and handle, or warnings', async () => {
    const fixture = TestBed.createComponent(DesignPlanView);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('geometry', geometry());
    fixture.componentRef.setInput('scene', { ...emptyScene(), items: [placed('a', SOFA, 2000, 1000)] });
    fixture.componentRef.setInput('catalogue', new Map([[SOFA.id, SOFA]]));
    fixture.componentRef.setInput('selectedId', 'a');
    fixture.componentRef.setInput('warnedIds', new Set(['a']));
    await fixture.whenStable();
    const marks = () => el.querySelectorAll('.clearance, .handle, .item--selected, .item--warned').length;
    expect(marks()).toBeGreaterThan(0);

    let atExport = -1;
    const rasterise = vi.spyOn(imageExport, 'rasteriseSvg').mockImplementation(async () => {
      atExport = marks();
      return new Blob(['png'], { type: 'image/png' });
    });
    await fixture.componentInstance.exportImage(2);

    expect(rasterise).toHaveBeenCalledOnce();
    expect(atExport).toBe(0);
    expect(marks()).toBeGreaterThan(0);
  });

  /** A plan view with SVG units equal to screen pixels: client (x, y) is plan (x, -y). */
  async function planView(scene: SceneDocument, inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(DesignPlanView);
    fixture.componentRef.setInput('geometry', geometry());
    fixture.componentRef.setInput('scene', scene);
    fixture.componentRef.setInput('catalogue', new Map([SOFA, LAMP].map((c) => [c.id, c])));
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const svg = el.querySelector('svg') as SVGSVGElement;
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    svg.getScreenCTM = () => ({ inverse: () => identity }) as unknown as DOMMatrix;
    const at = (type: string, x: number, y: number) =>
      new PointerEvent(type, { clientX: x, clientY: -y, pointerId: 1, bubbles: true });
    return { fixture, el, svg, at };
  }

  it('drags an item from where it was grabbed, and not when a click wavers by a pixel', async () => {
    const { fixture, el, svg, at } = await planView({
      ...emptyScene(),
      items: [placed('lamp', LAMP, 1000, 1000)],
    });
    const drags: unknown[] = [];
    fixture.componentInstance.dragged.subscribe((d) => drags.push(d));
    const item = el.querySelector('.item');
    item?.dispatchEvent(at('pointerdown', 1100, 950));
    // The plan re-framed under the pointer: the same pixel is now somewhere else on it.
    const moved = { a: 1, b: 0, c: 0, d: 1, e: 900, f: 0 };
    svg.getScreenCTM = () => ({ inverse: () => moved }) as unknown as DOMMatrix;
    svg.dispatchEvent(at('pointermove', 1101, 950));
    svg.dispatchEvent(at('pointerup', 1101, 950));
    expect(drags).toEqual([]);

    const same = { ...moved, e: 0 };
    svg.getScreenCTM = () => ({ inverse: () => same }) as unknown as DOMMatrix;
    item?.dispatchEvent(at('pointerdown', 1100, 950));
    svg.dispatchEvent(at('pointermove', 1104, 950));
    expect(drags).toHaveLength(1);
    expect(drags[0]).toMatchObject({ id: 'lamp', centre: { x: 1004, y: 1000 }, phase: 'move' });
  });

  it('selects a wall, an inside wall or the room by click or Enter; walls move only in Build (ADR-132)', async () => {
    const withWall = addInteriorWall(geometry(), { x: 1000, y: 0 }, { x: 1000, y: 1500 })?.geometry;
    const { fixture, el, svg, at } = await planView(emptyScene(), { geometry: withWall });
    const picked: string[] = [];
    const moved: unknown[] = [];
    let room = 0;
    fixture.componentInstance.wallSelected.subscribe((id) => picked.push(id));
    fixture.componentInstance.wallMoved.subscribe((m) => moved.push(m));
    fixture.componentInstance.interiorWallMoved.subscribe((m) => moved.push(m));
    fixture.componentInstance.roomClicked.subscribe(() => room++);
    const eastId = wallFacing(geometry(), 1, 0);
    const east = [...el.querySelectorAll<SVGLineElement>('.wall-hit')].find(
      (w) => w.getAttribute('x1') === '4000',
    );
    const inside = el.querySelector<SVGPolygonElement>('.interior-hit');
    expect(inside?.getAttribute('aria-label')).toBe('Inside wall 1, 1.50 m. Press Enter to select it.');

    // Outside Build, a drag on a wall does nothing; a click selects it.
    east?.dispatchEvent(at('pointerdown', 4000, 1500));
    svg.dispatchEvent(at('pointermove', 4300, 1500));
    svg.dispatchEvent(at('pointerup', 4300, 1500));
    inside?.dispatchEvent(at('pointerdown', 1000, 700));
    svg.dispatchEvent(at('pointerup', 1000, 700));
    inside?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    el.querySelector('.floor')?.dispatchEvent(at('pointerdown', 2500, 2000));
    expect(picked).toEqual([eastId, 'i1', 'i1']);
    expect(moved).toEqual([]);
    expect(room).toBe(1);

    fixture.componentRef.setInput('selectedWallId', 'i1');
    fixture.componentRef.setInput('roomEditing', true);
    await fixture.whenStable();
    expect(el.querySelector('.interior-hit')?.classList).toContain('interior-hit--selected');
    const handle = el.querySelector<SVGPolygonElement>('.interior-hit');
    handle?.dispatchEvent(at('pointerdown', 1000, 700));
    svg.dispatchEvent(at('pointermove', 1504, 703));
    svg.dispatchEvent(at('pointerup', 1504, 703));
    handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
    expect(moved).toEqual([
      { id: 'i1', dx: 500, dy: 0, phase: 'move' },
      { id: 'i1', dx: 500, dy: 0, phase: 'end' },
      { id: 'i1', dx: 0, dy: 100, phase: 'move' },
      { id: 'i1', dx: 0, dy: 100, phase: 'end' },
    ]);
  });

  it('selects a door by click; it slides along its wall once selected or with Build open (ADR-132)', async () => {
    const south = wallFacing(geometry(), 0, -1);
    const added = addOpening(geometry(), south, 'door', 'single');
    const { fixture, el, svg, at } = await planView(emptyScene(), { geometry: added?.geometry });
    const picked: string[] = [];
    const moved: { id: string; offsetMm: number; phase: string }[] = [];
    fixture.componentInstance.openingSelected.subscribe((id) => picked.push(id));
    fixture.componentInstance.openingMoved.subscribe((m) => moved.push(m));
    const door = el.querySelector<SVGPolygonElement>('.opening-hit');
    const id = added?.openingId ?? '';
    const offset = added?.geometry.openings[0].offsetMm ?? 0;
    expect(door?.getAttribute('aria-label')).toMatch(/^Door in wall \d\. Press Enter to select it\.$/);

    // Not selected, Build closed: a drag selects it as a click does, and nothing moves.
    door?.dispatchEvent(at('pointerdown', 2000, 0));
    svg.dispatchEvent(at('pointermove', 2500, 0));
    svg.dispatchEvent(at('pointerup', 2500, 0));
    door?.dispatchEvent(at('pointerdown', 2000, 0));
    svg.dispatchEvent(at('pointerup', 2000, 0));
    expect(picked).toEqual([id, id]);
    expect(moved).toEqual([]);

    fixture.componentRef.setInput('selectedOpeningId', id);
    await fixture.whenStable();
    const selected = el.querySelector<SVGPolygonElement>('.opening-hit');
    selected?.dispatchEvent(at('pointerdown', 2000, 0));
    svg.dispatchEvent(at('pointermove', 2304, 0));
    svg.dispatchEvent(at('pointerup', 2304, 0));
    selected?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    // The south wall runs west to east, so right is along it and left is back.
    expect(moved).toEqual([
      { id, offsetMm: offset + 300, phase: 'move' },
      { id, offsetMm: offset + 300, phase: 'end' },
      { id, offsetMm: offset - 10, phase: 'move' },
      { id, offsetMm: offset - 10, phase: 'end' },
    ]);
  });

  it('draws interior walls click by click, snapped, with the length showing (PLAN 18.4)', async () => {
    const { fixture, el, svg, at } = await planView(emptyScene(), { drawingWalls: true });
    const drawn: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    let done = 0;
    fixture.componentInstance.wallDrawn.subscribe((w) => drawn.push(w));
    fixture.componentInstance.drawingDone.subscribe(() => done++);

    // Starts on the south wall's face, then runs north: the 15 degree step keeps it straight.
    svg.dispatchEvent(at('pointerdown', 1000, 30));
    svg.dispatchEvent(at('pointermove', 1010, 1500));
    await fixture.whenStable();
    expect(el.querySelector('.wall-draft .measure__text')?.textContent?.trim()).toBe('1.50 m');
    svg.dispatchEvent(at('pointerdown', 1010, 1500));
    expect(drawn).toEqual([{ from: { x: 1000, y: 0 }, to: { x: 1000, y: 1500 } }]);

    // The next wall starts where that one ended; a double-click stops (Chrome's pointerdown says detail 0).
    svg.dispatchEvent(at('pointerdown', 2500, 1520));
    expect(drawn[1]).toEqual({ from: { x: 1000, y: 1500 }, to: { x: 2500, y: 1500 } });
    svg.dispatchEvent(at('pointerdown', 2500, 1520));
    svg.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(done).toBe(1);
    expect(drawn).toHaveLength(2);
  });

  it('drags a wall in the Room tab, and moves a focused wall with the arrow keys', async () => {
    const { fixture, el, svg, at } = await planView(
      { ...emptyScene(), items: [placed('lamp', LAMP, 1000, 1000)] },
      { roomEditing: true, selectedId: 'lamp' },
    );
    const moves: { wallId: string; offsetMm: number; phase: string }[] = [];
    const selections: (string | null)[] = [];
    fixture.componentInstance.wallMoved.subscribe((m) => moves.push(m));
    fixture.componentInstance.selected.subscribe((id) => selections.push(id));
    const eastId = wallFacing(geometry(), 1, 0);
    const walls = [...el.querySelectorAll<SVGLineElement>('.wall-hit')];
    const eastWall = walls.find((w) => w.getAttribute('x1') === '4000' && w.getAttribute('x2') === '4000');
    expect(eastWall?.getAttribute('aria-label')).toMatch(/^Wall \d, 3.00 m\. Drag/);

    eastWall?.dispatchEvent(at('pointerdown', 4000, 1500));
    svg.dispatchEvent(at('pointermove', 4304, 1700));
    svg.dispatchEvent(at('pointerup', 4304, 1700));
    expect(moves).toEqual([
      { wallId: eastId, offsetMm: 300, phase: 'move' },
      { wallId: eastId, offsetMm: 300, phase: 'end' },
    ]);
    // The selection stays (closing the item panel would shift the plan under the pointer).
    expect(selections).toEqual([]);

    moves.length = 0;
    eastWall?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }),
    );
    eastWall?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(moves).toEqual([
      { wallId: eastId, offsetMm: -100, phase: 'move' },
      { wallId: eastId, offsetMm: -100, phase: 'end' },
    ]);

    // Outside Build the walls stay selectable but no longer offer dragging.
    fixture.componentRef.setInput('roomEditing', false);
    await fixture.whenStable();
    expect(el.querySelector('.wall-hit')?.getAttribute('aria-label')).toMatch(/Press Enter to select it\.$/);
  });

  it('draws a dimension line snapped to corners, shows its length and removes it with Delete', async () => {
    const scene = { ...emptyScene(), measures: [{ id: 'm1', a: { x: 0, y: 0 }, b: { x: 0, y: 3000 } }] };
    const { fixture, el, svg, at } = await planView(scene, { measuring: true });
    const drawn: { id: string | null; a: unknown; b: unknown }[] = [];
    const removed: string[] = [];
    fixture.componentInstance.measured.subscribe((m) => drawn.push(m));
    fixture.componentInstance.measureRemoved.subscribe((id) => removed.push(id));
    expect(el.querySelector('.measure__text')?.textContent?.trim()).toBe('3.00 m');

    svg.dispatchEvent(at('pointerdown', 30, 3020));
    svg.dispatchEvent(at('pointermove', 2000, 3010));
    svg.dispatchEvent(at('pointermove', 3990, 2970));
    svg.dispatchEvent(at('pointerup', 3990, 2970));
    expect(drawn).toEqual([{ id: null, a: { x: 0, y: 3000 }, b: { x: 4000, y: 3000 } }]);

    const line = el.querySelector<SVGGElement>('g.measure');
    expect(line?.getAttribute('aria-label')).toBe('Dimension line, 3.00 m. Press Delete to remove it.');
    line?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(removed).toEqual(['m1']);
  });

  it('draws a quarter-metre grid with stronger lines on whole metres, reaching well past the room (ADR-135)', async () => {
    const { el } = await planView(emptyScene());
    const lines = [...el.querySelectorAll<SVGLineElement>('line.grid')];
    const xs = lines
      .filter((l) => l.getAttribute('x1') === l.getAttribute('x2'))
      .map((l) => Number(l.getAttribute('x1')));
    expect(xs[1] - xs[0]).toBe(250);
    expect(Math.min(...xs)).toBeLessThan(-4000);
    expect(Math.max(...xs)).toBeGreaterThan(8000);
    const major = lines.filter((l) => l.classList.contains('grid--major'));
    expect(major.length).toBeGreaterThan(0);
    expect(
      major.every(
        (l) => Number(l.getAttribute('x1')) % 1000 === 0 || Number(l.getAttribute('y1')) % 1000 === 0,
      ),
    ).toBe(true);
  });

  it('shows the gap to the nearest furniture when it is nearer than the wall', async () => {
    // The lamp is 500 mm east of the sofa's right side (x = 3000); the east wall is 1000 mm away.
    const { el } = await planView(
      { ...emptyScene(), items: [placed('sofa', SOFA, 2000, 1500), placed('lamp', LAMP, 3700, 1500)] },
      { selectedId: 'sofa' },
    );
    expect([...el.querySelectorAll('.clearance-text')].map((t) => t.textContent?.trim())).toContain('0.50 m');
  });
});

@Component({
  imports: [DesignPlanner],
  providers: [DesignPlannerStore],
  template: `<sc-design-planner [designId]="id()" />`,
})
class PlannerHost {
  readonly id = signal('d1');
}

describe('DesignPlanner', () => {
  let fixture: ComponentFixture<PlannerHost>;
  const el = () => fixture.nativeElement as HTMLElement;
  const store = () => fixture.debugElement.children[0].injector.get(DesignPlannerStore);
  const key = (k: string, init: KeyboardEventInit = {}) =>
    document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...init }));

  const button = (selector: string, text: string) =>
    [...el().querySelectorAll<HTMLButtonElement>(selector)].find((b) =>
      b.textContent?.trim().startsWith(text),
    );
  const rail = (label: string) => button('.rail__button', label) as HTMLButtonElement;
  /** Opens a Build page behind its tile (ADR-134), from the groups or another page. */
  async function buildPage(page: string): Promise<void> {
    button('sc-build-panel .back', 'Build')?.click();
    await fixture.whenStable();
    el().querySelector<HTMLButtonElement>(`sc-build-panel .tile[data-page="${page}"]`)?.click();
    await fixture.whenStable();
  }
  async function categories(): Promise<void> {
    button('.mode', 'Categories')?.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    initial = design({ ...emptyScene(), items: [placed('i1', LAMP, 1000, 1000)] });
    fixture = TestBed.createComponent(PlannerHost);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
  });

  it('shows the toolbar, Furnish by room and a fallback when 3D is unavailable', async () => {
    expect(el().querySelector('[role=toolbar][aria-label="Planner tools"]')).not.toBeNull();
    expect(el().querySelector('#sc-tool-panel-title')?.textContent).toBe('Furnish');
    expect(el().querySelectorAll('.room').length).toBe(9);
    await categories();
    expect(el().querySelectorAll('.card').length).toBe(3);
    await settle();
    await fixture.whenStable();
    expect(el().textContent).toContain("can't show the 3D view");
  });

  it.each([
    ['a wide screen', false],
    ['a phone', true],
  ])(
    'selects what a drag moves but leaves the side bar closed until a click on %s (3D)',
    async (_, phone) => {
      const planner = fixture.debugElement.query(By.directive(DesignPlanner))
        .componentInstance as DesignPlanner;
      planner['narrow'].set(phone);
      const view = fixture.debugElement.query(By.directive(DesignView3d)).componentInstance as DesignView3d;
      view.dragged.emit({ id: 'i1', centre: { x: 1300, y: 1000 }, phase: 'move' });
      await fixture.whenStable();
      expect(store().selectedId()).toBe('i1');
      view.dragged.emit({ id: 'i1', centre: { x: 1500, y: 1000 }, phase: 'end' });
      await fixture.whenStable();
      expect(el().querySelector('aside.inspector')).toBeNull();
      // One undo step.
      store().undo();
      expect(store().scene()?.items[0].position.x).toBe(1000);
      expect(store().canUndo()).toBe(false);

      view.selected.emit('i1');
      await fixture.whenStable();
      expect(el().querySelector('aside.inspector')).not.toBeNull();
    },
  );

  it('adds from the catalogue and edits the selection with the keyboard', async () => {
    await categories();
    (el().querySelector('.card') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(api.touchRecent).toHaveBeenCalledWith(LAMP.id);
    expect(store().scene()?.items).toHaveLength(2);
    expect(el().querySelector('sc-item-inspector h2')?.textContent).toContain('Floor lamp');

    // Letter shortcuts need focus in the view (WCAG 2.1.4); from elsewhere on the page they do nothing.
    key('q');
    expect(store().selectedItem()?.rotationDeg).toBe(0);
    const stage = el().querySelector('sc-design-view-3d div.stage') as HTMLElement;
    expect(stage.tabIndex).toBe(0);
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    expect(store().selectedItem()?.rotationDeg).toBe(15);
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    expect(store().selectedItem()?.locked).toBe(true);
    stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    key('ArrowRight', { shiftKey: true });
    const x = store().selectedItem()?.position.x ?? 0;
    key('Delete');
    await fixture.whenStable();
    expect(store().scene()?.items).toHaveLength(1);
    expect(x).toBeGreaterThan(0);

    key('z', { ctrlKey: true });
    await fixture.whenStable();
    expect(store().scene()?.items).toHaveLength(2);
    key('Escape');
    await fixture.whenStable();
    expect(el().querySelector('sc-item-inspector')).toBeNull();
  });

  it('pops an action ring round what is selected, and acts from it (ADR-133)', async () => {
    // Plan millimetres to screen pixels: 10 mm a pixel, the room's south-west corner at (100, 500).
    const project = vi.spyOn(DesignPlanView.prototype, 'project').mockImplementation((points) => ({
      points: points.map((p) => ({ x: 100 + p.x / 10, y: 500 - p.y / 10 })),
      width: 900,
      height: 700,
    }));
    const settleRing = async () => {
      await fixture.whenStable();
      await fixture.whenStable();
    };
    const ring = () => el().querySelector<HTMLElement>('sc-action-ring');
    const action = (label: string) =>
      ring()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const labels = () =>
      [...(ring()?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label'));
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('Plan'))
      ?.click();
    await settleRing();
    expect(ring()).toBeNull();

    // An item: a ring all round it, at its place on screen.
    store().select('i1');
    await settleRing();
    expect(ring()?.getAttribute('role')).toBe('toolbar');
    expect(ring()?.getAttribute('aria-label')).toBe('Actions for Floor lamp');
    expect(labels()).toEqual([
      'Duplicate',
      'Turn 90°',
      'Add to favourites',
      'Lock in place',
      'Delete',
      'Close',
    ]);
    expect(ring()?.style.transform).toBe('translate(200px, 400px)');
    store().setRotation('i1', 15);
    action('Turn 90°')?.click();
    await settleRing();
    expect(store().selectedItem()?.rotationDeg).toBe(105);
    action('Lock in place')?.click();
    await settleRing();
    expect(store().selectedItem()?.locked).toBe(true);
    expect(labels()).toEqual(['Unlock', 'Duplicate', 'Add to favourites', 'Close']);
    expect(action('Unlock')?.getAttribute('aria-pressed')).toBe('true');
    action('Unlock')?.click();
    await settleRing();
    // Arrow keys move along the ring, not the item; Esc closes it.
    action('Duplicate')?.focus();
    action('Duplicate')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Turn 90°');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Duplicate');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Duplicate');
    expect(store().selectedItem()?.position.x).toBe(1000);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settleRing();
    expect(store().selectedId()).toBeNull();
    expect(ring()).toBeNull();

    // Close: the ring goes, the item stays selected with its side bar; clicking the item again brings the ring back.
    const planView = () =>
      fixture.debugElement.query((d) => d.componentInstance instanceof DesignPlanView)
        ?.componentInstance as DesignPlanView;
    store().select('i1');
    await settleRing();
    action('Close')?.click();
    await settleRing();
    expect(ring()).toBeNull();
    expect(store().selectedId()).toBe('i1');
    expect(el().querySelector('sc-item-inspector')).not.toBeNull();
    planView().selected.emit('i1');
    await settleRing();
    expect(labels()).toContain('Turn 90°');

    // A press anywhere outside the view and the ring (here the side bar) closes it too, keeping the selection.
    const press = (target: Element | null) =>
      target?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    press(action('Duplicate') ?? null);
    await settleRing();
    expect(ring()).not.toBeNull();
    press(el().querySelector('.canvas .stage'));
    await settleRing();
    expect(ring()).not.toBeNull();
    press(el().querySelector('sc-item-inspector'));
    await settleRing();
    expect(ring()).toBeNull();
    expect(store().selectedId()).toBe('i1');
    // Another selection gets its ring.
    planView().wallSelected.emit(store().geometry()?.walls[0].id ?? '');
    await settleRing();
    expect(ring()?.getAttribute('aria-label')).toBe('Actions for wall 1');

    // A click on the floor away from the selection deselects and closes the ring; the next one selects the room.
    planView().roomClicked.emit();
    await settleRing();
    expect(store().selectedId()).toBeNull();
    expect(ring()).toBeNull();

    // Hidden while a drag is under way.
    store().select('i1');
    await settleRing();
    store().setGesture(true);
    await settleRing();
    expect(ring()).toBeNull();
    store().setGesture(false);
    store().select(null);

    // A wall: an arc of buttons above it; a door goes on that wall.
    const wallId = store().geometry()?.walls[1].id ?? '';
    planView().wallSelected.emit(wallId);
    await settleRing();
    expect(ring()?.getAttribute('aria-label')).toBe('Actions for wall 2');
    expect(labels()).toEqual(['Paint', 'Add a door', 'Add a window', 'Hide in 3D', 'Remove wall', 'Close']);
    action('Add a door')?.click();
    await settleRing();
    expect(
      store()
        .geometry()
        ?.openings.map((o) => o.wallId),
    ).toEqual([wallId]);
    // The new door is what is selected now; the wall again, to hide it.
    expect(labels()).toContain('Delete door');
    planView().wallSelected.emit(wallId);
    await settleRing();
    action('Hide in 3D')?.click();
    await settleRing();
    expect(action('Show in 3D')?.getAttribute('aria-pressed')).toBe('true');

    // The door: hinge it on the other side, then delete it.
    const doorId = store().geometry()?.openings[0].id ?? '';
    planView().openingSelected.emit(doorId);
    await settleRing();
    expect(labels()).toEqual(['Hinge on the other side', 'Delete door', 'Close']);
    action('Hinge on the other side')?.click();
    await settleRing();
    expect(store().geometry()?.openings[0].door?.hinge).toBe('right');
    action('Delete door')?.click();
    await settleRing();
    expect(store().geometry()?.openings).toEqual([]);
    expect(ring()).toBeNull();

    // The floor: its size opens Build on Size and shape.
    planView().roomClicked.emit();
    await settleRing();
    expect(labels()).toEqual(['Floor', 'Paint the walls', 'Room size and shape', 'Close']);
    action('Room size and shape')?.click();
    await settleRing();
    expect(el().querySelector('#sc-tool-panel-title')?.textContent).toBe('Build');
    expect(el().querySelector('#sc-build-page')?.textContent).toBe('Size and shape');
    project.mockRestore();
  });

  it('switches to the plan view and toggles evening light', async () => {
    const radio = (label: string) =>
      [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')].find((b) =>
        b.textContent?.includes(label),
      );
    radio('Plan')?.click();
    await fixture.whenStable();
    expect(el().querySelector('sc-design-plan-view')).not.toBeNull();
    expect(el().querySelector('sc-design-view-3d')).toBeNull();

    const light = [...el().querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Day'),
    );
    light?.click();
    await fixture.whenStable();
    expect(store().scene()?.lighting.mode).toBe('evening');
    expect(el().querySelector('[data-testid=save-state]')?.textContent).toContain('Unsaved');
  });

  it('exports the plan view as a PNG named after the room and design', async () => {
    const image = new Blob(['png'], { type: 'image/png' });
    const render = vi.spyOn(DesignPlanView.prototype, 'exportImage').mockResolvedValue(image);
    const save = vi.spyOn(downloadImage, 'save').mockResolvedValue('saved');
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('Plan'))
      ?.click();
    await fixture.whenStable();

    const exportButton = [...el().querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Export image'),
    );
    exportButton?.click();
    await settle();
    await fixture.whenStable();

    expect(render).toHaveBeenCalledWith(2);
    expect(save).toHaveBeenCalledWith(image, 'lounge-current-state-plan.png');
    expect(el().textContent).toContain('Saved lounge-current-state-plan.png.');
    render.mockRestore();
    save.mockRestore();
  });

  it('opens Finishes on Paint and paints every wall', async () => {
    rail('Finishes').click();
    await fixture.whenStable();
    expect(button('[role=tab]', 'Paint')?.getAttribute('aria-selected')).toBe('true');
    (el().querySelector('[aria-label="#8A9E8B"]') as HTMLButtonElement).click();
    expect(store().scene()?.finishes.wallDefault).toMatchObject({ kind: 'paint', colour: '#8A9E8B' });
  });

  it('types the room size in Build, and turns on Measure in the plan view', async () => {
    rail('Build').click();
    await fixture.whenStable();
    await buildPage('room');
    const width = el().querySelector('sc-room-panel sc-length-field input') as HTMLInputElement;
    expect(width.value).toBe('4');
    width.value = '4.6';
    width.dispatchEvent(new Event('input'));
    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(roomSize(store().geometry() as RoomGeometry).widthMm).toBe(4600);
    expect(store().dirty()).toBe(true);

    const measure = button('[role=toolbar] button', 'Measure');
    measure?.click();
    await fixture.whenStable();
    expect(el().querySelector('sc-design-plan-view svg')?.classList.contains('measuring')).toBe(true);
    expect(measure?.getAttribute('aria-pressed')).toBe('true');
  });

  it('builds: a wall, an entry door, an L-shape, the ceiling, and drawing walls on the plan (PLAN 18.4)', async () => {
    rail('Build').click();
    await fixture.whenStable();
    button('sc-build-panel button', 'Add a wall')?.click();
    await fixture.whenStable();
    expect(store().geometry()?.interiorWalls).toHaveLength(1);

    await buildPage('doors');
    expect(el().querySelector('#sc-build-page')?.textContent).toBe('Doors');
    // Only doors on the Doors page.
    expect(button('sc-opening-gallery button', 'Window')).toBeUndefined();
    button('sc-opening-gallery button', 'Entry door')?.click();
    await fixture.whenStable();
    expect(
      store()
        .geometry()
        ?.openings.map((o) => o.style),
    ).toContain('entry');

    await buildPage('room');

    el().querySelector<HTMLButtonElement>('[aria-label="Make the room L-shape"]')?.click();
    await fixture.whenStable();
    expect(store().geometry()?.corners).toHaveLength(6);
    expect(
      store()
        .geometry()
        ?.openings.some((o) => o.style === 'entry'),
    ).toBe(true);
    // One undo step each: the L-shape goes back to the rectangle.
    store().undo();
    expect(store().geometry()?.corners).toHaveLength(4);

    const ceiling = [...el().querySelectorAll<HTMLInputElement>('sc-room-panel sc-length-field input')].at(
      -1,
    ) as HTMLInputElement;
    ceiling.value = '2.7';
    ceiling.dispatchEvent(new Event('input'));
    ceiling.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(store().geometry()?.ceilingHeightMm).toBe(2700);

    button('sc-build-panel .back', 'Build')?.click();
    await fixture.whenStable();
    const draw = button('sc-build-panel button', 'Draw walls');
    draw?.click();
    await fixture.whenStable();
    expect(el().querySelector('sc-design-plan-view')).not.toBeNull();
    expect(button('sc-build-panel button', 'Stop drawing')?.getAttribute('aria-pressed')).toBe('true');
    key('Escape');
    await fixture.whenStable();
    expect(button('sc-build-panel button', 'Draw walls')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('shows a wall bar and a room bar for what is clicked, and edits through them (ADR-132)', async () => {
    const planView = () =>
      fixture.debugElement.query((d) => d.componentInstance instanceof DesignPlanView)
        ?.componentInstance as DesignPlanView;
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('Plan'))
      ?.click();
    await fixture.whenStable();
    const firstWall = store().geometry()?.walls[0].id ?? '';

    planView().wallSelected.emit(firstWall);
    await fixture.whenStable();
    const bar = () => el().querySelector('aside.inspector');
    expect(bar()?.getAttribute('aria-label')).toBe('Selected wall');
    expect(bar()?.querySelector('h2')?.textContent).toContain('Wall 1');
    const fields = () => [...(bar()?.querySelectorAll<HTMLInputElement>('sc-length-field input') ?? [])];
    expect(fields()).toHaveLength(3);
    const commit = async (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      await fixture.whenStable();
    };
    await commit(fields()[0], '5');
    expect(Math.round(wallFrames(store().geometry() as RoomGeometry)[0].length)).toBe(5000);

    const hide = button('aside.inspector button', 'Hide in 3D');
    hide?.click();
    await fixture.whenStable();
    expect(button('aside.inspector button', 'Show in 3D')?.getAttribute('aria-pressed')).toBe('true');

    // An inside wall can be deleted, with Delete or its button; Ctrl+Z brings it back.
    rail('Build').click();
    await fixture.whenStable();
    button('sc-build-panel button', 'Add a wall')?.click();
    await fixture.whenStable();
    planView().wallSelected.emit('i1');
    await fixture.whenStable();
    expect(bar()?.querySelector('h2')?.textContent).toContain('Inside wall 1');
    // Dragged from where it started, as one undo step.
    const before = store().geometry()?.interiorWalls?.[0];
    planView().interiorWallMoved.emit({ id: 'i1', dx: 100, dy: 0, phase: 'move' });
    planView().interiorWallMoved.emit({ id: 'i1', dx: 300, dy: 0, phase: 'end' });
    await fixture.whenStable();
    expect(store().geometry()?.interiorWalls?.[0].from.x).toBe((before?.from.x ?? 0) + 300);
    store().undo();
    expect(store().geometry()?.interiorWalls?.[0].from.x).toBe(before?.from.x);
    key('Delete');
    await fixture.whenStable();
    expect(store().geometry()?.interiorWalls ?? []).toHaveLength(0);
    expect(bar()).toBeNull();

    planView().roomClicked.emit();
    await fixture.whenStable();
    expect(bar()?.getAttribute('aria-label')).toBe('Room');
    await commit(fields()[0], '2.8');
    expect(store().geometry()?.ceilingHeightMm).toBe(2800);
    button('aside.inspector button', 'Paint all walls')?.click();
    await fixture.whenStable();
    expect(el().querySelector('#sc-tool-panel-title')?.textContent).toContain('Finishes');
    key('Escape');
    await fixture.whenStable();
    expect(bar()).toBeNull();
  });

  it('edits a door from its bar, slides it within its wall, and moves a selected wall with arrows (ADR-132)', async () => {
    const planView = () =>
      fixture.debugElement.query((d) => d.componentInstance instanceof DesignPlanView)
        ?.componentInstance as DesignPlanView;
    rail('Build').click();
    await fixture.whenStable();
    await buildPage('doors');
    button('sc-opening-gallery button', 'Door')?.click();
    await fixture.whenStable();
    const door = () => store().geometry()?.openings[0];
    const id = door()?.id ?? '';
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('Plan'))
      ?.click();
    await fixture.whenStable();

    planView().openingSelected.emit(id);
    await fixture.whenStable();
    const bar = () => el().querySelector('aside.inspector');
    expect(bar()?.getAttribute('aria-label')).toBe('Selected opening');
    const style = bar()?.querySelector('select') as HTMLSelectElement;
    style.value = 'sliding';
    style.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(door()?.style).toBe('sliding');

    // A drag past the wall's end stops at the end, and undoes as one step.
    const frame = wallFrames(store().geometry() as RoomGeometry).find((f) => f.wall.id === door()?.wallId);
    const before = door()?.offsetMm;
    planView().openingMoved.emit({ id, offsetMm: 50_000, phase: 'move' });
    planView().openingMoved.emit({ id, offsetMm: 60_000, phase: 'end' });
    await fixture.whenStable();
    expect(door()?.offsetMm).toBe(Math.floor((frame?.length ?? 0) - (door()?.widthMm ?? 0)));
    store().undo();
    expect(door()?.offsetMm).toBe(before);

    // Arrow keys slide the selected door along its wall wherever the focus is; across the wall does nothing.
    const along = (frame?.ux ?? 0) !== 0 ? 'ArrowRight' : 'ArrowUp';
    const across = along === 'ArrowRight' ? 'ArrowUp' : 'ArrowRight';
    const sign = (frame?.ux ?? 0) + (frame?.uy ?? 0);
    key(along, { shiftKey: true });
    expect(door()?.offsetMm).toBe((before ?? 0) + 100 * sign);
    key(across);
    expect(door()?.offsetMm).toBe((before ?? 0) + 100 * sign);
    store().undo();

    // A selected room wall moves out with the arrow nearest its outward normal.
    const east = wallFrames(store().geometry() as RoomGeometry).find((f) => f.nx === 1);
    planView().wallSelected.emit(east?.wall.id ?? '');
    await fixture.whenStable();
    const width = roomSize(store().geometry() as RoomGeometry).widthMm;
    key('ArrowRight', { shiftKey: true });
    await fixture.whenStable();
    expect(roomSize(store().geometry() as RoomGeometry).widthMm).toBe(width + 100);
    key('ArrowUp');
    expect(roomSize(store().geometry() as RoomGeometry).widthMm).toBe(width + 100);
  });

  it('removes doors, windows and walls with Delete, the ring and the side bar, and says why a room stays', async () => {
    const planView = () =>
      fixture.debugElement.query((d) => d.componentInstance instanceof DesignPlanView)
        ?.componentInstance as DesignPlanView;
    const openings = () => store().geometry()?.openings ?? [];
    rail('Build').click();
    await fixture.whenStable();
    await buildPage('doors');
    button('sc-opening-gallery button', 'Door')?.click();
    await fixture.whenStable();
    [...el().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find((b) => b.textContent?.includes('Plan'))
      ?.click();
    await fixture.whenStable();
    expect(openings()).toHaveLength(1);

    planView().openingSelected.emit(openings()[0].id);
    await fixture.whenStable();
    key('Delete');
    await fixture.whenStable();
    expect(openings()).toHaveLength(0);
    expect(el().querySelector('aside.inspector')).toBeNull();
    store().undo();
    expect(openings()).toHaveLength(1);

    // One just added is what is selected: the key takes it back, not the wall it went on.
    const wallTwo = store().geometry()?.walls[1].id ?? '';
    planView().wallSelected.emit(wallTwo);
    await fixture.whenStable();
    button('sc-opening-gallery button', 'Sliding door')?.click();
    await fixture.whenStable();
    expect(openings()).toHaveLength(2);
    expect(el().querySelector('aside.inspector')?.textContent).toMatch(/door in wall 2/i);
    key('Delete');
    await fixture.whenStable();
    expect(openings()).toHaveLength(1);
    expect(openings()[0].wallId).not.toBe(wallTwo);

    // A room's own wall opens up; its place is selected like a doorway and gives the wall back.
    const wallId = openings()[0].wallId;
    const count = store().geometry()?.walls.length;
    planView().wallSelected.emit(wallId);
    await fixture.whenStable();
    button('aside.inspector button', 'Remove wall')?.click();
    await fixture.whenStable();
    expect(store().geometry()?.walls).toHaveLength(count ?? 0);
    expect(openings()).toMatchObject([{ type: 'passage', wallId, offsetMm: 0, heightMm: 2500 }]);
    expect(store().notice()).toContain('removed');
    planView().wallSelected.emit(wallId);
    await fixture.whenStable();
    expect(el().querySelector('aside.inspector')?.getAttribute('aria-label')).toBe('Selected opening');
    button('aside.inspector button', 'Put the wall back')?.click();
    await fixture.whenStable();
    expect(openings()).toHaveLength(0);
    planView().wallSelected.emit(wallId);
    await fixture.whenStable();
    key('Backspace');
    await fixture.whenStable();
    expect(openings()).toHaveLength(1);

    planView().roomClicked.emit();
    await fixture.whenStable();
    key('Delete');
    await fixture.whenStable();
    expect(store().notice()).toContain('project');
    const item = store().scene()?.items[0].id ?? '';
    store().select(item);
    store().toggleLock(item);
    await fixture.whenStable();
    key('Delete');
    expect(store().scene()?.items).toHaveLength(1);
    expect(store().notice()).toContain('locked');
  });

  it('finds Build entries in Search and acts on them', async () => {
    rail('Search').click();
    await fixture.whenStable();
    const search = el().querySelector('#sc-planner-search') as HTMLInputElement;
    search.value = 'arch';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(el().querySelector('[aria-label="Build"]')?.textContent).toContain('Arched doorway');
    button('.entry', 'Arched doorway')?.click();
    await fixture.whenStable();
    expect(
      store()
        .geometry()
        ?.openings.find((o) => o.type === 'passage')?.style,
    ).toBe('arch');
  });

  it('opens one panel at a time from the rail, says which is open, and closes it (ADR-127)', async () => {
    const buttons = () => [...el().querySelectorAll<HTMLButtonElement>('.rail__button')];
    expect(buttons().map((b) => b.textContent?.trim())).toEqual([
      'Search',
      'Build',
      'Furnish',
      'Finishes',
      'My items',
    ]);
    expect(rail('Furnish').getAttribute('aria-expanded')).toBe('true');
    expect(rail('Furnish').getAttribute('aria-controls')).toBe('sc-tool-panel');
    expect(rail('Build').getAttribute('aria-expanded')).toBe('false');
    expect(rail('Build').hasAttribute('aria-controls')).toBe(false);

    rail('Build').click();
    await fixture.whenStable();
    expect(el().querySelector('#sc-tool-panel-title')?.textContent).toBe('Build');
    expect(rail('Furnish').getAttribute('aria-expanded')).toBe('false');

    // Widen, then close: the canvas gets the width and focus goes back to the rail.
    const widen = el().querySelector<HTMLButtonElement>('[aria-label="Widen the panel"]');
    widen?.click();
    await fixture.whenStable();
    expect(el().querySelector('.workspace')?.classList.contains('workspace--wide-panel')).toBe(true);
    el().querySelector<HTMLButtonElement>('[aria-label="Close the panel"]')?.click();
    await fixture.whenStable();
    await settle();
    expect(el().querySelector('#sc-tool-panel')).toBeNull();
    expect(buttons().some((b) => b.hasAttribute('aria-controls'))).toBe(false);
    expect(document.activeElement).toBe(rail('Build'));

    // Pressing the open panel's button closes it too.
    rail('Search').click();
    await fixture.whenStable();
    rail('Search').click();
    await fixture.whenStable();
    expect(el().querySelector('#sc-tool-panel')).toBeNull();
  });

  it('moves along the rail with the arrow keys, one tab stop for the whole rail', async () => {
    const stops = () =>
      [...el().querySelectorAll('.rail__button')].filter((b) => b.getAttribute('tabindex') === '0');
    expect(stops().map((b) => b.textContent?.trim())).toEqual(['Furnish']);
    rail('Furnish').focus();
    const press = (k: string) =>
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
      );
    press('ArrowDown');
    await fixture.whenStable();
    expect(document.activeElement).toBe(rail('Finishes'));
    press('End');
    press('ArrowDown');
    await fixture.whenStable();
    expect(document.activeElement).toBe(rail('Search'));
    expect(stops().map((b) => b.textContent?.trim())).toEqual(['Search']);
    // Moving doesn't open anything: Enter or a click does.
    expect(el().querySelector('#sc-tool-panel-title')?.textContent).toBe('Furnish');
  });

  it('starts with no panel on a phone, so the canvas has the screen', async () => {
    TestBed.resetTestingModule();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        DesignPlannerStore,
        { provide: ProjectsApi, useValue: api },
      ],
    });
    fixture = TestBed.createComponent(PlannerHost);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    expect(el().querySelector('#sc-tool-panel')).toBeNull();
    expect(el().querySelector('.rail')?.getAttribute('aria-orientation')).toBe('horizontal');
    rail('Furnish').click();
    await fixture.whenStable();
    expect(el().querySelector('#sc-tool-panel')).not.toBeNull();
    expect(el().querySelector('[aria-label="Widen the panel"]')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('opens a room in Furnish with its furniture, and goes back to all rooms (ADR-128)', async () => {
    (el().querySelector('.room[data-room="living"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    await settle();
    expect(el().querySelector('#sc-furnish-room')?.textContent).toBe('Living room');
    expect(document.activeElement?.id).toBe('sc-furnish-room');
    // The test catalogue's sofa and rug are on the living room's list; the lamp is too.
    const names = [...el().querySelectorAll('.card .name')].map((n) =>
      n.textContent?.replace('Add ', '').trim(),
    );
    expect(names).toEqual(expect.arrayContaining(['Sofa']));
    button('.back', 'All rooms')?.click();
    await fixture.whenStable();
    await settle();
    expect(el().querySelectorAll('.room').length).toBe(9);
    expect(document.activeElement?.getAttribute('data-room')).toBe('living');
  });

  it('keeps favourites with a heart and lists them in My items (ADR-129)', async () => {
    await categories();
    const heart = (name: string) => el().querySelector<HTMLButtonElement>(`[aria-label="Favourite ${name}"]`);
    // Loaded from the server: the rug is already a favourite.
    expect(heart('Round rug')?.getAttribute('aria-pressed')).toBe('true');
    expect(heart('Sofa')?.getAttribute('aria-pressed')).toBe('false');
    heart('Sofa')?.click();
    await fixture.whenStable();
    await settle();
    expect(api.addFavourite).toHaveBeenCalledWith(SOFA.id);
    expect(heart('Sofa')?.getAttribute('aria-pressed')).toBe('true');
    expect(el().textContent).toContain('Sofa added to favourites.');

    rail('My items').click();
    await fixture.whenStable();
    const favourites = el().querySelector('[aria-label="Favourites"]');
    expect(
      [...(favourites?.querySelectorAll('.card .name') ?? [])].map((n) =>
        n.textContent?.replace('Add ', '').trim(),
      ),
    ).toEqual(['Sofa', 'Round rug']);

    heart('Round rug')?.click();
    await fixture.whenStable();
    await settle();
    expect(api.removeFavourite).toHaveBeenCalledWith(RUG.id);
  });

  it('puts a heart back and says so when the server refuses it', async () => {
    api.addFavourite.mockRejectedValueOnce(new ApiError(409, 'favourite_limit_reached', 'Limit', null, {}));
    await categories();
    el().querySelector<HTMLButtonElement>('[aria-label="Favourite Sofa"]')?.click();
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();
    expect(el().querySelector('[aria-label="Favourite Sofa"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(el().querySelector('.tools__error')?.textContent).toContain('up to 200 favourites');
  });
});

describe('MyItemsStore (ADR-129)', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [MyItemsStore] });
  });

  it('sends a quick on-off of one heart in the order it was pressed', async () => {
    const store = TestBed.inject(MyItemsStore);
    let finishAdd: () => void = () => undefined;
    api.addFavourite.mockImplementationOnce(
      () => new Promise<undefined>((r) => (finishAdd = () => r(undefined))),
    );
    const on = store.toggleFavourite('c-sofa');
    const off = store.toggleFavourite('c-sofa');
    await settle();
    expect(api.addFavourite).toHaveBeenCalledTimes(1);
    expect(api.removeFavourite).not.toHaveBeenCalled();
    finishAdd();
    await Promise.all([on, off]);
    expect(api.removeFavourite).toHaveBeenCalledWith('c-sofa');
    expect(store.favourites()).toEqual([]);
  });

  it('keeps the newest 24 recent items, newest first, without repeats', () => {
    const store = TestBed.inject(MyItemsStore);
    for (let n = 0; n < 30; n++) store.touchRecent(`c${n}`);
    store.touchRecent('c10');
    expect(store.recent()).toHaveLength(MAX_RECENT);
    expect(store.recent()[0]).toBe('c10');
    expect(store.recent().filter((id) => id === 'c10')).toHaveLength(1);
  });

  it('refuses a favourite past the limit without asking the server', async () => {
    const store = TestBed.inject(MyItemsStore);
    api.getCatalogueLists.mockResolvedValueOnce({
      favourites: Array.from({ length: MAX_FAVOURITES }, (_, n) => ({ ...SOFA, id: `f${n}` })),
      recent: [],
    });
    await store.load();
    expect(await store.toggleFavourite('c-new')).toBe(false);
    expect(api.addFavourite).not.toHaveBeenCalled();
    expect(store.error()).toContain('200');
  });
});
