import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import {
  addHouseFloor,
  addItem,
  addRoom,
  addStairToHouse,
  autoLayout,
  type CatalogueBounds,
  coverHouse,
  createHistory,
  duplicateItem,
  emptyScene,
  followRoomChange,
  freeSpot,
  type History,
  type HouseDocument,
  type HouseEdit,
  type HouseFinishes,
  fitFloorsToCeilings,
  type HouseFloor,
  type HouseLayout,
  type HouseRoof,
  type HouseRoom,
  type HouseStair,
  houseChanges,
  hasHouseChanges,
  isNewRoom,
  itemsOnStairs,
  layoutWarnings,
  type LightingMode,
  moveItem,
  moveItemInHouse,
  moveRoom,
  newRoomKey,
  normaliseDegrees,
  normaliseTurn,
  paintFloor,
  type Point,
  pushRecentColour,
  putRoof,
  placeStair,
  turnStair,
  record,
  redo,
  removeHouseWall,
  type OpenStretches,
  openStretchesOf,
  removeHouseFloor,
  removeItem,
  removeRoof,
  removeRoom,
  removeStair,
  renameRoom,
  reshapeRoom,
  resizeItem,
  resetItemSize,
  roomAt,
  roomCentre,
  rotateItem,
  seal,
  setCeilingColour,
  setElevation,
  setFloor,
  setLabel,
  setLighting,
  setLocked,
  setOutsideFinishes,
  setRoomScene,
  setVariant,
  setWallFinish,
  snapDegrees,
  snapRoom,
  snapToWalls,
  WALL_DRAG_SNAP_MM,
  WALL_SNAP_DISTANCE_MM,
  type StairAnswer,
  type StairPlacement,
  type StairType,
  toHouse,
  toPlanPosition,
  toRoom,
  tryMoveWall,
  turnRoom,
  undo,
  updateFloor,
  validateGarden,
  validateGeometry,
  validateHouseFinishes,
  withPlot,
  type HouseGarden,
  validateHouseLayout,
  validateScene,
  warnedItemIds,
  type RoofType,
  fromPlanPosition,
  findGardenElement,
  GARDEN,
  type GardenKind,
  addGardenItems,
  addHill,
  addPlotCorner,
  flattenArea,
  gardenScene,
  gardenWarnings,
  type GroundCover,
  type GroundEdit,
  type GroundMode,
  inGarden,
  moveGardenElement,
  movePlotCorner,
  movePlotSide,
  groundGrid,
  heightAt,
  housePad,
  nextGardenId,
  onPlot,
  placedPolygon,
  type PlotPoint,
  putGardenShape,
  removeGardenShape,
  removeHeightPoint,
  removePlotCorner,
  resizePlotRectangle,
  scatterRocks,
  setGardenItems,
  setGround,
  setHeightPoint,
  setPlotOutline,
  smoothGround,
  tiltPlot,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  CatalogueItemResponse,
  HouseResponse,
  HouseVersionResponse,
  HouseVersionSummary,
  RoomGeometry,
  SaveHouseRequest,
  SceneDimensions,
  SceneDocument,
  WallFinish,
  WallTextureResponse,
} from '@spacecraft/shared/models';
import { AUTOSAVE_DELAY_MS } from './design-planner.store';
import { OUTDOOR_GROUPS, ROCK_ITEM_IDS } from './outdoor-groups.generated';

/** Catalogue items in the Pool and water group: the only things that can stand in a pool without a warning. */
const POOL_ITEMS = new Set(OUTDOOR_GROUPS.find((g) => g.id === 'water')?.itemIds ?? []);

/** A garden item's place: the garden is drawn in house coordinates, as a room at the origin with no turn. */
const GARDEN_PLACE = { x: 0, y: 0, rotationDeg: 0 } as const;

const RECENT_COLOURS_DELAY_MS = 1000;

/** What is selected in the house editor (PLAN section 20.1). */
export type HouseEditorSelection =
  | { readonly kind: 'item'; readonly roomId: string; readonly itemId: string }
  | { readonly kind: 'opening'; readonly roomId: string; readonly openingId: string }
  | { readonly kind: 'wall'; readonly roomId: string; readonly wallId: string; readonly interior: boolean }
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'stair'; readonly stairId: string }
  | { readonly kind: 'roof'; readonly roofId: string }
  /** A surface, path, fence or pool of the open version's garden (PLAN section 21.4). */
  | { readonly kind: 'garden'; readonly gardenKind: GardenKind; readonly id: string }
  /** The plot itself (its corners and size, the ground setting). */
  | { readonly kind: 'plot' }
  /** A height point of a sloped plot. */
  | { readonly kind: 'height'; readonly id: string };

/** How much of the house shows around the edited floor in 3D. */
export interface HouseShow {
  readonly showAbove: boolean;
  readonly walls: 'full' | 'cut' | 'low';
  readonly showRoofs: boolean;
}

/** The version every part of the open house was read at, sent back with the save (ADR-145). */
export interface Versions {
  readonly layout: string | null;
  readonly finishes: string;
  readonly rooms: Readonly<Record<string, string>>;
  readonly designs: Readonly<Record<string, { readonly designId: string; readonly version: string }>>;
}

export interface HouseEditorState {
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly versions: readonly HouseVersionSummary[];
  readonly versionId: string | null;
  readonly versionName: string | null;
  readonly isCurrentState: boolean;
  readonly read: Versions | null;
  readonly history: History<HouseDocument> | null;
  /** The house as last loaded or saved: what the next save is measured against. */
  readonly saved: HouseDocument | null;
  readonly catalogue: readonly CatalogueItemResponse[];
  readonly placed: readonly CatalogueItemResponse[];
  /** Each room's photo wall textures, by room id. */
  readonly textures: Readonly<Record<string, readonly WallTextureResponse[]>>;
  readonly recentColours: readonly string[];
  readonly level: number;
  readonly show: HouseShow;
  readonly selection: HouseEditorSelection | null;
  readonly gesture: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly notFound: boolean;
  /** Parts saved somewhere else since the house was opened (a 412): `layout`, `room:{id}` and so on. */
  readonly stale: readonly string[] | null;
  readonly error: string | null;
  readonly notice: string | null;
  readonly lastSavedAt: number | null;
}

const INITIAL: HouseEditorState = {
  projectId: null,
  projectName: null,
  versions: [],
  versionId: null,
  versionName: null,
  isCurrentState: true,
  read: null,
  history: null,
  saved: null,
  catalogue: [],
  placed: [],
  textures: {},
  recentColours: [],
  level: 0,
  show: { showAbove: false, walls: 'cut', showRoofs: false },
  selection: null,
  gesture: false,
  loading: false,
  saving: false,
  notFound: false,
  stale: null,
  error: null,
  notice: null,
  lastSavedAt: null,
};

/** The house as the editor holds it: rooms in house coordinates (y north), quarter turns, the open version. */
export function houseDocumentOf(house: HouseResponse, version: HouseVersionResponse): HouseDocument {
  const rooms: HouseRoom[] = house.rooms.map((r) => ({
    id: r.id,
    name: r.name,
    floorLevel: r.floorLevel,
    ...fromPlanPosition(r.planXMm, r.planYMm),
    rotationDeg: normaliseTurn(r.planRotationDeg),
    geometry: r.geometry,
  }));
  const placed = new Set(house.rooms.filter((r) => r.placed).map((r) => r.id));
  const scenes: Record<string, SceneDocument> = {};
  for (const part of version.rooms) scenes[part.roomId] = part.scene;
  // A room the version has no design for yet (it can't happen through the API, but stay usable) starts empty.
  for (const room of rooms) scenes[room.id] ??= emptyScene();
  const layout = house.layout as HouseLayout;
  const laidOut = autoLayout(rooms, placed);
  // A ceiling raised on the room's own page can no longer fit its floor: the floor is raised to match, and the first
  // save keeps it, rather than every save being refused.
  const fitted: HouseLayout = { ...layout, floors: fitFloorsToCeilings(layout.floors, rooms).floors };
  return {
    // A house with no plot yet (opened for the first time since Phase 15, or created as sloped) gets one 5 m round
    // the house, kept by the first save (ADR-147).
    layout: !fitted.plot || fitted.plot.outline.length === 0 ? withPlot(fitted, laidOut) : fitted,
    rooms: laidOut,
    scenes,
    finishes: version.finishes as HouseFinishes,
    garden: version.garden as HouseGarden,
  };
}

/** The same house as stored on the server, rooms not yet placed still where the server has them. */
function storedDocumentOf(house: HouseResponse, version: HouseVersionResponse): HouseDocument {
  const laidOut = houseDocumentOf(house, version);
  const stored = new Map(house.rooms.map((r) => [r.id, r]));
  return {
    ...laidOut,
    layout: house.layout as HouseLayout,
    rooms: laidOut.rooms.map((room) => {
      const r = stored.get(room.id);
      return r && !r.placed
        ? {
            ...room,
            ...fromPlanPosition(r.planXMm, r.planYMm),
            rotationDeg: normaliseTurn(r.planRotationDeg),
          }
        : room;
    }),
  };
}

/** A room's name in a save that creates it: short, as the server asks, also for a deleted room an undo brought back. */
const saveKey = (id: string): string =>
  isNewRoom(id) ? id : `back-${id.replace(/[^0-9a-z]/gi, '').slice(-11)}`;

/** Gives rooms made in the editor the ids the save gave them, everywhere they appear. */
export function renameRooms(doc: HouseDocument, ids: Readonly<Record<string, string>>): HouseDocument {
  if (!doc.rooms.some((r) => ids[r.id]) && !doc.merges?.some((m) => ids[m.from] || ids[m.into])) return doc;
  const scenes: Record<string, SceneDocument> = {};
  for (const [id, scene] of Object.entries(doc.scenes)) scenes[ids[id] ?? id] = scene;
  return {
    ...doc,
    rooms: doc.rooms.map((r) => (ids[r.id] ? { ...r, id: ids[r.id] } : r)),
    scenes,
    ...(doc.merges
      ? {
          merges: doc.merges.map((m) => ({ ...m, from: ids[m.from] ?? m.from, into: ids[m.into] ?? m.into })),
        }
      : {}),
  };
}

/** The middle of the house's ground floor (the plot's middle with no rooms): where a tilt is level. */
function houseCentre(rooms: readonly HouseRoom[]): Point {
  const corners = rooms.filter((r) => r.floorLevel === 0).flatMap((r) => placedPolygon(r));
  if (corners.length === 0) return { x: 0, y: 0 };
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

/**
 * Where an item pressed in from the Outdoor panel goes: the spot on the plot outside the house nearest the house,
 * clear of the garden's other items, tried on a 500 mm grid; null when the plot is full or has no outline.
 */
function freeGardenSpot(doc: HouseDocument, item: CatalogueItemResponse): Point | null {
  const outline = doc.layout.plot?.outline ?? [];
  if (outline.length < 3) return null;
  const centre = houseCentre(doc.rooms);
  const reach = Math.max(item.widthMm, item.depthMm) / 2;
  const clear = (p: Point) =>
    doc.garden.items.every(
      (i) =>
        Math.hypot(i.position.x - p.x, i.position.y - p.y) >
        reach + Math.max(i.dimensionsMm.w, i.dimensionsMm.d) / 2,
    ) &&
    // The whole footprint outside the house and on the plot.
    [
      { x: p.x - reach, y: p.y - reach },
      { x: p.x + reach, y: p.y - reach },
      { x: p.x + reach, y: p.y + reach },
      { x: p.x - reach, y: p.y + reach },
      p,
    ].every((q) => inGarden(doc, q));
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const spots: Point[] = [];
  for (let x = Math.min(...xs) + 250; x < Math.max(...xs); x += 500) {
    for (let y = Math.min(...ys) + 250; y < Math.max(...ys); y += 500) spots.push({ x, y });
  }
  spots.sort(
    (a, b) => Math.hypot(a.x - centre.x, a.y - centre.y) - Math.hypot(b.x - centre.x, b.y - centre.y),
  );
  return spots.find(clear) ?? null;
}

/** `work`, done again for its first argument only when one of the others has changed. Arguments compare by identity. */
export function remembered<K extends object, A extends readonly unknown[], R>(
  work: (key: K, ...rest: A) => R,
): (key: K, ...rest: A) => R {
  const last = new WeakMap<K, { rest: A; result: R }>();
  return (key, ...rest) => {
    const before = last.get(key);
    if (before && before.rest.every((v, i) => v === rest[i])) return before.result;
    const result = work(key, ...rest);
    last.set(key, { rest, result });
    return result;
  };
}

const placeable = (item: CatalogueItemResponse) => ({
  id: item.id,
  widthMm: item.widthMm,
  depthMm: item.depthMm,
  heightMm: item.heightMm,
  minScale: item.minScale,
  maxScale: item.maxScale,
  variants: item.variants.map((v) => v.name),
  elevationMm: item.elevationMm,
});

/**
 * The house editor (PLAN section 20.1, ADR-140): every room of a house on its floors, the open version's furniture
 * and finishes, stairs and roofs, in one document with one undo history. Edits go through the planner engine's
 * house rules; the whole change is saved a moment after the last edit in one request that carries the version every
 * part was read at, so a change made on another device is a conflict the user resolves, never a silent overwrite.
 */
export const HouseEditorStore = signalStore(
  withState<HouseEditorState>(INITIAL),
  withComputed((store) => {
    const doc = computed(() => store.history()?.present ?? null);
    const rooms = computed(() => doc()?.rooms ?? []);
    /** Where a neighbour's side of a shared wall was removed, by room: furniture passes there. */
    const openStretches = computed(() => openStretchesOf(rooms()));
    // A drag step changes one room: the others, and the garden, keep the answer they had.
    const roomWarnings = remembered(
      (room: HouseRoom, scene: SceneDocument, layout: HouseLayout, open: OpenStretches | undefined) => [
        ...warnedItemIds(layoutWarnings(scene, room.geometry, open)),
        ...itemsOnStairs(room, scene, layout.floors, layout.stairs),
      ],
    );
    const outdoorWarnings = remembered((garden: HouseGarden, plot: HouseLayout['plot']) => [
      ...gardenWarnings(garden, plot, (c) => POOL_ITEMS.has(c)),
    ]);
    const catalogueById = computed(() => {
      const map = new Map<string, CatalogueItemResponse>();
      for (const item of store.placed()) map.set(item.id, item);
      for (const item of store.catalogue()) map.set(item.id, item);
      return map;
    });
    const boundsOf = computed(() => {
      const map = catalogueById();
      return (id: string): CatalogueBounds | undefined => {
        const item = map.get(id);
        return item
          ? {
              widthMm: item.widthMm,
              depthMm: item.depthMm,
              heightMm: item.heightMm,
              minScale: item.minScale,
              maxScale: item.maxScale,
              variants: item.variants.map((v) => v.name),
            }
          : undefined;
      };
    });
    const changes = computed(() => {
      const saved = store.saved();
      const present = doc();
      return saved && present ? houseChanges(saved, present) : null;
    });
    /** `roomId/itemId` for every item standing outside its walls, overlapping another, or on a stair or its hole. */
    const warned = computed(
      () => {
        const d = doc();
        const out = new Set<string>();
        if (!d) return out;
        for (const room of d.rooms) {
          const scene = d.scenes[room.id];
          if (!scene) continue;
          for (const id of roomWarnings(room, scene, d.layout, openStretches().get(room.id)))
            out.add(`${room.id}/${id}`);
        }
        // The garden's items and shapes (overlaps, things in a pool, anything past the plot): `garden/{id}`.
        for (const id of outdoorWarnings(d.garden, d.layout.plot)) out.add(`${GARDEN}/${id}`);
        return out;
      },
      { equal: (a, b) => a.size === b.size && [...a].every((key) => b.has(key)) },
    );
    /** Rooms on the ground floor that reach past the plot: outlined in red, not refused (PLAN section 21.2). */
    const roomsOffPlot = computed(() => {
      const d = doc();
      const plot = d?.layout.plot;
      if (!d || !plot || plot.outline.length < 3) return new Set<string>();
      return new Set(d.rooms.filter((r) => placedPolygon(r).some((p) => !onPlot(plot, p))).map((r) => r.id));
    });
    /** The sloped ground's grid and the house's level pad, as the 3D view builds them (PLAN section 21.3). */
    const ground = computed(() => {
      const d = doc();
      const plot = d?.layout.plot;
      if (!d || !plot || plot.ground.mode !== 'sloped' || plot.outline.length < 3) return null;
      return { grid: groundGrid(plot), pad: housePad(d.rooms) };
    });
    return {
      doc,
      ground,
      rooms,
      openStretches,
      floors: computed(() => [...(doc()?.layout.floors ?? [])].sort((a, b) => a.level - b.level)),
      roomsOnLevel: computed(() => (doc()?.rooms ?? []).filter((r) => r.floorLevel === store.level())),
      catalogueById,
      boundsOf,
      changes,
      warned,
      roomsOffPlot,
      plot: computed(() => doc()?.layout.plot ?? null),
      garden: computed(() => doc()?.garden ?? null),
      dirty: computed(() => {
        const c = changes();
        return !!c && hasHouseChanges(c);
      }),
      /** What would stop a save: the same checks the server makes, so a save is not sent to be refused. */
      problems: computed(() => {
        const d = doc();
        const c = changes();
        if (!d || !c) return [] as string[];
        const problems = [...validateHouseLayout(d.layout), ...validateHouseFinishes(d.finishes)];
        const touched = new Set([...c.created, ...c.rooms]);
        for (const room of d.rooms) {
          if (touched.has(room.id))
            problems.push(...validateGeometry(room.geometry).map((p) => `${room.name}: ${p}`));
        }
        for (const id of c.scenes) {
          const scene = d.scenes[id];
          const name = d.rooms.find((r) => r.id === id)?.name ?? 'A room';
          if (scene) problems.push(...validateScene(scene, boundsOf()).map((p) => `${name}: ${p}`));
        }
        if (c.garden) problems.push(...validateGarden(d.garden, boundsOf()).map((p) => `Garden: ${p}`));
        return problems;
      }),
      canUndo: computed(() => (store.history()?.past.length ?? 0) > 0),
      canRedo: computed(() => (store.history()?.future.length ?? 0) > 0),
      selectedRoom: computed(() => {
        const s = store.selection();
        return s && 'roomId' in s ? (doc()?.rooms.find((r) => r.id === s.roomId) ?? null) : null;
      }),
      selectedItem: computed(() => {
        const s = store.selection();
        if (s?.kind !== 'item') return null;
        const items = s.roomId === GARDEN ? doc()?.garden.items : doc()?.scenes[s.roomId]?.items;
        return items?.find((i) => i.id === s.itemId) ?? null;
      }),
      selectedStair: computed(() => {
        const s = store.selection();
        return s?.kind === 'stair' ? (doc()?.layout.stairs.find((x) => x.id === s.stairId) ?? null) : null;
      }),
      selectedRoof: computed(() => {
        const s = store.selection();
        return s?.kind === 'roof' ? (doc()?.layout.roofs.find((x) => x.id === s.roofId) ?? null) : null;
      }),
    };
  }),
  withMethods((store, api = inject(ProjectsApi)) => {
    let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
    let coloursTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingSave: Promise<boolean> | null = null;
    /** The house before the current room or wall drag began, so each step is measured from it. */
    let drag: { key: string; base: HouseDocument } | null = null;
    /**
     * An item being dragged keeps its id until it crosses into another room: where it is now, and how it was turned in
     * the house when the drag began, so a wall it only passes doesn't leave it turned.
     */
    let itemDrag: { from: string; roomId: string; itemId: string; turn: number } | null = null;
    let gestureCount = 0;

    const message = (error: unknown, fallback: string): string =>
      error instanceof ApiError ? (Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage) : fallback;

    function schedule(): void {
      clearTimeout(autosaveTimer);
      if (store.gesture() || store.stale() || !store.dirty()) return;
      autosaveTimer = setTimeout(() => {
        if (store.dirty() && !store.gesture() && store.problems().length === 0) void saveNow();
      }, AUTOSAVE_DELAY_MS);
    }

    /** Records an edit, or says why it was refused. Steps sharing `mergeKey` undo together. */
    const commit = (edit: HouseEdit, mergeKey: string | null = null, quiet = false): boolean => {
      const history = store.history();
      if (!history) return false;
      if (!edit.ok) {
        if (!quiet) patchState(store, { notice: edit.reason });
        return false;
      }
      if (edit.doc !== history.present) {
        patchState(store, { history: record(history, edit.doc, mergeKey), error: null, notice: null });
      }
      if (!store.gesture()) schedule();
      return true;
    };

    const present = (): HouseDocument | null => store.history()?.present ?? null;

    /** The stair being dragged, as it was, and its undo step. */
    let stairDrag: { readonly stair: HouseStair; readonly key: string } | null = null;
    let stairDrags = 0;
    const settleStair = (placed: StairPlacement): StairPlacement => {
      commit(placed);
      return placed;
    };

    /** A change to one room's scene. */
    const editScene = (
      roomId: string,
      change: (scene: SceneDocument) => SceneDocument,
      mergeKey?: string,
    ): void => {
      const doc = present();
      if (doc && roomId === GARDEN) {
        commit(setGardenItems(doc, change(gardenScene(doc.garden)).items), mergeKey ?? null);
        return;
      }
      const scene = doc?.scenes[roomId];
      if (doc && scene) commit(setRoomScene(doc, roomId, change(scene)), mergeKey ?? null);
    };

    /** Where a room (or the garden) sits in the house, for turning item positions and angles. */
    const placeOf = (doc: HouseDocument, roomId: string) =>
      roomId === GARDEN ? GARDEN_PLACE : doc.rooms.find((r) => r.id === roomId);

    /** A ground edit (each tool is one undo step) applied to the plot's height points. */
    const groundEdit = (edit: GroundEdit, mergeKey: string | null = null): boolean => {
      const doc = present();
      if (!doc) return false;
      if (!edit.ok) {
        patchState(store, { notice: edit.reason });
        return false;
      }
      return commit(setGround(doc, { points: edit.points }), mergeKey);
    };

    /** Drops a selection that an undo, a removal or a save took away. */
    const checkSelection = (): void => {
      const s = store.selection();
      const doc = present();
      if (!s || !doc) return;
      const inGarden = 'roomId' in s && s.roomId === GARDEN;
      const items = inGarden ? doc.garden.items : 'roomId' in s ? doc.scenes[s.roomId]?.items : undefined;
      const geometry = 'roomId' in s ? doc.rooms.find((r) => r.id === s.roomId)?.geometry : undefined;
      const gone =
        (s.kind === 'item' && !items?.some((i) => i.id === s.itemId)) ||
        (s.kind === 'opening' && !geometry?.openings.some((o) => o.id === s.openingId)) ||
        (s.kind === 'wall' &&
          ![...(geometry?.walls ?? []), ...(geometry?.interiorWalls ?? [])].some((w) => w.id === s.wallId)) ||
        ('roomId' in s && !inGarden && !doc.rooms.some((r) => r.id === s.roomId)) ||
        (s.kind === 'garden' && !findGardenElement(doc.garden, s.id)) ||
        (s.kind === 'height' && !doc.layout.plot?.ground.points.some((p) => p.id === s.id)) ||
        (s.kind === 'plot' && !doc.layout.plot) ||
        (s.kind === 'stair' && !doc.layout.stairs.some((x) => x.id === s.stairId)) ||
        (s.kind === 'roof' && !doc.layout.roofs.some((x) => x.id === s.roofId));
      if (gone) patchState(store, { selection: null });
    };

    /** An undo can take away the floor being edited: the nearest one left takes over. */
    const checkLevel = (): void => {
      const levels = store.floors().map((f) => f.level);
      if (!levels.length || levels.includes(store.level())) return;
      const level = store.level() > 0 ? Math.max(...levels) : Math.min(...levels);
      patchState(store, { level, selection: null });
    };

    const request = (
      sent: HouseDocument,
      saved: HouseDocument,
      read: Versions,
      versionId: string,
    ): SaveHouseRequest => {
      const c = houseChanges(saved, sent);
      const room = (id: string) => sent.rooms.find((r) => r.id === id) as HouseRoom;
      const created = new Set(c.created);
      const deleted = new Set(c.deleted);
      const wasSaved = new Set(saved.rooms.map((r) => r.id));
      return {
        versionId,
        layout: c.layout ? sent.layout : null,
        layoutVersion: read.layout,
        finishes: c.finishes ? sent.finishes : null,
        // The garden is the version's too, so it is sent with the version's row version (ADR-149).
        garden: c.garden ? sent.garden : null,
        finishesVersion: c.finishes || c.garden ? read.finishes : null,
        created: c.created.map((id) => {
          const r = room(id);
          return {
            key: saveKey(id),
            name: r.name,
            floorLevel: r.floorLevel,
            ...toPlanPosition(r),
            planRotationDeg: r.rotationDeg,
            geometry: r.geometry,
            scene: sent.scenes[id],
          };
        }),
        rooms: c.rooms.map((id) => {
          const r = room(id);
          return {
            id,
            version: read.rooms[id],
            name: r.name,
            floorLevel: r.floorLevel,
            ...toPlanPosition(r),
            planRotationDeg: r.rotationDeg,
            geometry: r.geometry,
          };
        }),
        scenes: c.scenes
          .filter((id) => !created.has(id))
          .map((id) => ({
            roomId: id,
            designId: read.designs[id].designId,
            version: read.designs[id].version,
            scene: sent.scenes[id],
          })),
        deleted: c.deleted.map((id) => ({ id, version: read.rooms[id] })),
        // Rooms that went into others: the server moves their photos and the other versions' furniture (ADR-165).
        merges: (sent.merges ?? []).filter((m) => deleted.has(m.from) && wasSaved.has(m.into)),
      } as SaveHouseRequest;
    };

    const doSave = async (): Promise<boolean> => {
      const projectId = store.projectId();
      const versionId = store.versionId();
      const read = store.read();
      const saved = store.saved();
      const sent = present();
      if (!projectId || !versionId || !read || !saved || !sent) return false;
      if (store.problems().length > 0) {
        patchState(store, { error: store.problems()[0] });
        return false;
      }
      patchState(store, { saving: true, error: null });
      try {
        const response = await api.saveHouse(projectId, request(sent, saved, read, versionId));
        // By the ids the rooms have here: a deleted room brought back by an undo still has its old one.
        const ids = Object.fromEntries(
          houseChanges(saved, sent).created.map((id) => [id, response.created[saveKey(id)]]),
        );
        const rooms: Record<string, string> = {};
        const designs: Record<string, { designId: string; version: string }> = {};
        for (const [id, value] of Object.entries(read.rooms)) rooms[id] = value;
        for (const [id, value] of Object.entries(read.designs)) designs[id] = value;
        for (const r of response.rooms) {
          rooms[r.id] = r.version;
          designs[r.id] = { designId: r.designId, version: r.designVersion };
        }
        for (const id of houseChanges(saved, sent).deleted) {
          delete rooms[id];
          delete designs[id];
        }
        // New rooms take their ids everywhere, undo history included. The baseline is what was sent: edits made
        // while the request was in flight stay unsaved and are picked up by the next autosave.
        const history = store.history() as History<HouseDocument>;
        const sel = store.selection();
        patchState(store, {
          read: {
            layout: response.layoutVersion ?? read.layout,
            finishes: response.finishesVersion,
            rooms,
            designs,
          },
          saved: renameRooms(sent, ids),
          history: {
            ...history,
            past: history.past.map((d) => renameRooms(d, ids)),
            present: renameRooms(history.present, ids),
            future: history.future.map((d) => renameRooms(d, ids)),
          },
          selection: sel && 'roomId' in sel && ids[sel.roomId] ? { ...sel, roomId: ids[sel.roomId] } : sel,
          lastSavedAt: Date.now(),
        });
        if (itemDrag && ids[itemDrag.roomId]) itemDrag = { ...itemDrag, roomId: ids[itemDrag.roomId] };
        if (store.dirty()) schedule();
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          patchState(store, { stale: error.stale.length ? error.stale : ['unknown'] });
        } else {
          patchState(store, { error: message(error, 'The house could not be saved. It will be retried.') });
        }
        return false;
      } finally {
        patchState(store, { saving: false });
      }
    };

    const saveNow = (): Promise<boolean> => {
      clearTimeout(autosaveTimer);
      if (!store.versionId() || store.stale()) return Promise.resolve(false);
      if (pendingSave) return pendingSave;
      pendingSave = doSave().finally(() => (pendingSave = null));
      return pendingSave;
    };

    const versionsOf = (house: HouseResponse, version: HouseVersionResponse): Versions => ({
      layout: house.layoutVersion,
      finishes: version.version,
      rooms: Object.fromEntries(house.rooms.map((r) => [r.id, r.version])),
      designs: Object.fromEntries(
        version.rooms.map((r) => [r.roomId, { designId: r.designId, version: r.version }]),
      ),
    });

    const endGesture = (): void => {
      const history = store.history();
      if (history) patchState(store, { history: seal(history), gesture: false });
      drag = null;
      itemDrag = null;
      schedule();
    };

    return {
      /** Opens the house at `versionId` (its current state by default). */
      async load(projectId: string, versionId?: string | null): Promise<void> {
        clearTimeout(autosaveTimer);
        patchState(store, {
          loading: true,
          notFound: false,
          error: null,
          selection: null,
          lastSavedAt: null,
        });
        try {
          const [house, catalogue] = await Promise.all([api.getHouse(projectId), api.listWholeCatalogue()]);
          const id =
            house.versions.find((v) => v.id === versionId)?.id ??
            house.versions.find((v) => v.isCurrentState)?.id ??
            house.versions[0]?.id;
          if (!id) throw new ApiError(404, null, 'Not found', null, {});
          const [version, textureLists] = await Promise.all([
            api.getHouseVersion(id),
            Promise.all(house.rooms.map((r) => api.listWallTextures(r.id).catch(() => []))),
          ]);
          const textures: Record<string, readonly WallTextureResponse[]> = {};
          house.rooms.forEach((r, i) => (textures[r.id] = textureLists[i]));
          const doc = houseDocumentOf(house, version);
          const raised = fitFloorsToCeilings((house.layout as HouseLayout).floors, doc.rooms).raised;
          const levels = doc.layout.floors.map((f) => f.level);
          const level = levels.includes(store.level())
            ? store.level()
            : levels.includes(0)
              ? 0
              : (levels[0] ?? 0);
          patchState(store, {
            projectId,
            projectName: house.projectName,
            versions: house.versions,
            versionId: version.id,
            versionName: version.name,
            isCurrentState: version.isCurrentState,
            read: versionsOf(house, version),
            // Rooms laid out on opening (ADR-142) are a change: the first save gives them their places.
            saved: storedDocumentOf(house, version),
            history: createHistory(doc),
            catalogue,
            placed: version.catalogue,
            textures,
            level,
            stale: null,
            notice: raised.length
              ? `${raised.map((f) => f.name).join(' and ')} ${raised.length === 1 ? 'was' : 'were'} raised to fit a taller ceiling.`
              : null,
          });
          schedule();
          api.getProject(projectId).then(
            (p) => patchState(store, { recentColours: p.recentColours }),
            () => undefined,
          );
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            patchState(store, { notFound: true, history: null });
          } else {
            patchState(store, { error: message(error, 'The house could not be opened.') });
          }
        } finally {
          patchState(store, { loading: false });
        }
      },

      // ---- Viewing ----

      setLevel(level: number): void {
        if (!store.floors().some((f) => f.level === level) || level === store.level()) return;
        const s = store.selection();
        const keep = s && 'roomId' in s && store.rooms().find((r) => r.id === s.roomId)?.floorLevel === level;
        patchState(store, { level, selection: keep ? s : null });
      },

      setShow(show: Partial<HouseShow>): void {
        patchState(store, { show: { ...store.show(), ...show } });
      },

      select(selection: HouseEditorSelection | null): void {
        patchState(store, { selection });
      },

      // ---- Rooms ----

      /** A new room centred on `at` (house mm) on the edited floor, snapped against its neighbours. */
      addRoom(
        name: string,
        geometry: RoomGeometry,
        at: Point,
        scene: SceneDocument = emptyScene(),
      ): string | null {
        const doc = present();
        if (!doc) return null;
        const c = roomCentre(geometry);
        let room: HouseRoom = {
          id: newRoomKey(doc),
          name,
          floorLevel: store.level(),
          x: Math.round(at.x - c.x),
          y: Math.round(at.y - c.y),
          rotationDeg: 0,
          geometry,
        };
        const snap = snapRoom(room, doc.rooms);
        room = { ...room, x: Math.round(snap.x), y: Math.round(snap.y) };
        if (!commit(addRoom(doc, room, scene))) return null;
        patchState(store, { selection: { kind: 'room', roomId: room.id } });
        return room.id;
      },

      /** A drag step of the selected room, `dx`, `dy` mm from where it was, snapping against its neighbours. */
      dragRoom(roomId: string, dx: number, dy: number, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `room:${roomId}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const base = drag.base;
        const room = base.rooms.find((r) => r.id === roomId);
        patchState(store, { gesture: phase === 'move' });
        if (room) {
          const moved = { ...room, x: room.x + dx, y: room.y + dy };
          const snap = snapRoom(moved, base.rooms);
          const edit = moveRoom(base, roomId, snap.x, snap.y);
          // A spot the room can't take is skipped while dragging; letting go there says why.
          commit(edit, `${key}:${gestureCount}`, phase === 'move');
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      /** Moves a room by a typed offset, or onto another floor. */
      moveRoomTo(roomId: string, x: number, y: number, floorLevel?: number): boolean {
        const doc = present();
        return !!doc && commit(moveRoom(doc, roomId, x, y, floorLevel));
      },

      turnRoom(roomId: string): void {
        const doc = present();
        if (doc) commit(turnRoom(doc, roomId));
      },

      renameRoom(roomId: string, name: string): boolean {
        const doc = present();
        return !!doc && commit(renameRoom(doc, roomId, name));
      },

      removeRoom(roomId: string): void {
        const doc = present();
        if (doc && commit(removeRoom(doc, roomId))) checkSelection();
      },

      /**
       * A Build edit to one room's shape (a size, an interior wall, a door), furniture following as in the room
       * planner (ADR-121). False when the change gives no valid room or the house refuses it.
       */
      editRoom(
        roomId: string,
        change: (geometry: RoomGeometry) => RoomGeometry | null,
        mergeKey: string | null = null,
      ): boolean {
        const doc = present();
        const room = doc?.rooms.find((r) => r.id === roomId);
        const scene = doc?.scenes[roomId];
        const next = room ? change(room.geometry) : null;
        if (!doc || !room || !scene || !next) return false;
        if (next === room.geometry) return true;
        if (validateGeometry(next).length > 0) return false;
        const followed = followRoomChange(scene, room.geometry, next).scene;
        return commit(reshapeRoom(doc, roomId, next, followed), mergeKey);
      },

      /**
       * Removes a room's own wall: rooms that shared it become one (ADR-165), an outside wall is opened. Null when it is
       * already open or the house refuses it; `apart` says why rooms that shared the wall stayed separate.
       */
      removeWall(
        roomId: string,
        wallId: string,
      ): { merged: { roomId: string; names: readonly string[] } | null; apart: string | null } | null {
        const doc = present();
        if (!doc) return null;
        const edit = removeHouseWall(doc, roomId, wallId);
        if (!commit(edit)) return null;
        if (edit.ok && edit.merged) {
          // Photos on the walls that moved show at once; the save moves them on the server.
          const textures: Record<string, readonly WallTextureResponse[]> = { ...store.textures() };
          for (const m of (edit.doc.merges ?? []).slice(doc.merges?.length ?? 0)) {
            const own = textures[m.into] ?? [];
            const moved = (textures[m.from] ?? [])
              .filter((t) => m.walls[t.wallId] && !own.some((o) => o.wallId === m.walls[t.wallId]))
              .map((t) => ({ ...t, wallId: m.walls[t.wallId] }));
            textures[m.into] = [...own, ...moved];
          }
          patchState(store, { textures });
        }
        return { merged: edit.merged ?? null, apart: edit.apart ?? null };
      },

      /** A wall-drag step: the wall `offsetMm` out of its room from where it was when the drag began. */
      dragWall(roomId: string, wallId: string, offsetMm: number, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `wall:${roomId}:${wallId}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const base = drag.base;
        const room = base.rooms.find((r) => r.id === roomId);
        const scene = base.scenes[roomId];
        patchState(store, { gesture: phase === 'move' });
        const next = room ? tryMoveWall(room.geometry, wallId, Math.round(offsetMm)) : null;
        if (room && scene && next) {
          const followed = followRoomChange(scene, room.geometry, next).scene;
          commit(reshapeRoom(base, roomId, next, followed), `${key}:${gestureCount}`, phase === 'move');
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      // ---- Floors ----

      addFloor(where: 'above' | 'below'): void {
        const doc = present();
        if (!doc || !commit(addHouseFloor(doc, where))) return;
        const levels = store.floors().map((f) => f.level);
        patchState(store, {
          level: where === 'above' ? Math.max(...levels) : Math.min(...levels),
          selection: null,
        });
      },

      removeFloor(level: number): void {
        const doc = present();
        if (!doc || !commit(removeHouseFloor(doc, level))) return;
        if (store.level() === level) patchState(store, { level: 0, selection: null });
      },

      updateFloor(level: number, change: Partial<Pick<HouseFloor, 'name' | 'heightMm'>>): boolean {
        const doc = present();
        return !!doc && commit(updateFloor(doc, level, change));
      },

      // ---- Stairs and roofs ----

      /**
       * A stair of `type` where it fits, selected and with its floor shown: in the selected room, or up to it, or in the
       * first that takes it (PLAN section 27). With nothing above it there, a landing (and its floor) is added in the
       * same step. Otherwise the answer says what is missing.
       */
      addStair(type: StairType): StairAnswer | null {
        const doc = present();
        if (!doc) return null;
        const answer = addStairToHouse(
          doc,
          { type, level: store.level(), preferRoomId: store.selectedRoom()?.id ?? null },
          emptyScene(),
        );
        if (answer.kind === 'added' && commit({ ok: true, doc: answer.doc })) {
          const { level, id } = answer.stair;
          patchState(store, { level, selection: { kind: 'stair', stairId: id } });
        }
        return answer;
      },

      /** A stair changed (its type, width or turn), in the nearest place that takes it. */
      updateStair(stair: HouseStair): StairPlacement | null {
        const doc = present();
        return doc && settleStair(placeStair(doc, stair, emptyScene()));
      },

      /** Turned a quarter, or on to the next turn that fits. */
      turnStair(stairId: string, by: 1 | -1 = 1): StairPlacement | null {
        const doc = present();
        const stair = doc?.layout.stairs.find((s) => s.id === stairId);
        return doc && stair ? settleStair(turnStair(doc, stair, by, emptyScene())) : null;
      },

      /**
       * A stair dragged so that its middle is at `at`. It follows the pointer freely, over walls too, and is put in the
       * nearest place that takes it when it is let go, or back where it was. One undo step.
       */
      dragStair(stairId: string, at: Point, phase: 'move' | 'end'): StairPlacement | null {
        const doc = present();
        const stair = doc?.layout.stairs.find((s) => s.id === stairId);
        if (!doc || !stair) return null;
        if (stairDrag?.stair.id !== stairId) {
          stairDrag = { stair, key: `stair:${stairId}:${++stairDrags}` };
          if (store.selection()?.kind !== 'stair' || store.selectedStair()?.id !== stairId)
            patchState(store, { selection: { kind: 'stair', stairId } });
        }
        const { key, stair: from } = stairDrag;
        const put = (s: HouseStair): HouseEdit => ({
          ok: true,
          doc: {
            ...doc,
            layout: { ...doc.layout, stairs: doc.layout.stairs.map((x) => (x.id === stairId ? s : x)) },
          },
        });
        const wanted = { ...stair, x: Math.round(at.x), y: Math.round(at.y) };
        if (phase === 'move') {
          patchState(store, { gesture: true });
          commit(put(wanted), key);
          return null;
        }
        stairDrag = null;
        const placed = placeStair(doc, wanted, emptyScene());
        commit(placed.ok ? { ok: true, doc: placed.doc } : put(from), key);
        endGesture();
        if (!placed.ok) patchState(store, { notice: `${placed.reason} It is back where it was.` });
        return placed;
      },

      removeStair(id: string): void {
        const doc = present();
        if (doc && commit(removeStair(doc, id))) checkSelection();
      },

      /** Covers the edited floor's rooms with new roof pieces of `type`, replacing its old ones. */
      coverHouse(type: RoofType): void {
        const doc = present();
        if (doc && commit(coverHouse(doc, store.level(), type)))
          patchState(store, { show: { ...store.show(), showRoofs: true } });
      },

      updateRoof(roof: HouseRoof, mergeKey: string | null = null): boolean {
        const doc = present();
        return !!doc && commit(putRoof(doc, roof), mergeKey);
      },

      removeRoof(id: string): void {
        const doc = present();
        if (doc && commit(removeRoof(doc, id))) checkSelection();
      },

      // ---- Furniture ----

      /**
       * Adds a catalogue item at a house point on the edited floor (or the middle of the selected room, or the
       * biggest free spot of the first room on the floor), against a nearby wall. Null when there is no room there.
       */
      addItem(catalogueItemId: string, at?: Point): { roomId: string; itemId: string } | null {
        const doc = present();
        const item = store.catalogueById().get(catalogueItemId);
        if (!doc || !item) return null;
        const selected = store.selectedRoom();
        const outdoor = item.category === 'outdoor';
        const room = at
          ? roomAt(doc.rooms, store.level(), at)
          : outdoor
            ? undefined
            : selected?.floorLevel === store.level()
              ? selected
              : store.roomsOnLevel()[0];
        const scene = room ? doc.scenes[room.id] : undefined;
        if (!room || !scene) {
          // Onto the plot (PLAN section 21.4): where it was dropped, or a free spot for an outdoor item.
          const spot = at ?? (outdoor || store.level() === 0 ? freeGardenSpot(doc, item) : null);
          if (store.level() === 0 && spot && inGarden(doc, spot)) {
            const added = addGardenItems(doc, [
              {
                catalogueItemId: item.id,
                variant: null,
                position: { x: Math.round(spot.x), y: Math.round(spot.y), elevationMm: item.elevationMm },
                rotationDeg: 0,
                dimensionsMm: { w: item.widthMm, d: item.depthMm, h: item.heightMm },
                locked: false,
              },
            ]);
            const id = added.ok ? added.ids?.[0] : undefined;
            if (!commit(added) || !id) return null;
            patchState(store, { selection: { kind: 'item', roomId: GARDEN, itemId: id } });
            return { roomId: GARDEN, itemId: id };
          }
          patchState(store, {
            notice: outdoor
              ? 'Outdoor items go on the plot: switch to the ground floor.'
              : 'Furniture goes inside a room. Add a room to this floor first.',
          });
          return null;
        }
        const size = { rotationDeg: 0, dimensionsMm: { w: item.widthMm, d: item.depthMm, h: item.heightMm } };
        const point = at
          ? toRoom(room, at)
          : freeSpot(
              scene,
              room.geometry,
              { ...size, elevationMm: item.elevationMm },
              roomCentre(room.geometry),
            );
        const added = addItem(scene, placeable(item), point, 0);
        if (!added) {
          patchState(store, { error: 'A room can hold at most 200 items.' });
          return null;
        }
        let next = added.scene;
        const open = store.openStretches().get(room.id);
        const snap = snapToWalls(
          point,
          0,
          item.widthMm,
          item.depthMm,
          room.geometry,
          WALL_SNAP_DISTANCE_MM,
          WALL_SNAP_DISTANCE_MM,
          open,
        );
        if (snap) {
          const snapped = rotateItem(moveItem(next, added.id, snap.position), added.id, snap.rotationDeg);
          const warned = (s: SceneDocument) =>
            warnedItemIds(layoutWarnings(s, room.geometry, open)).has(added.id);
          if (!warned(snapped) || warned(next)) next = snapped;
        }
        if (!commit(setRoomScene(doc, room.id, next))) return null;
        patchState(store, { selection: { kind: 'item', roomId: room.id, itemId: added.id } });
        return { roomId: room.id, itemId: added.id };
      },

      /**
       * A drag step: the item's footprint centre at a house point. Over another room on the floor it moves into that
       * room's design; against a wall it snaps. `roomId`/`itemId` are where the drag began.
       */
      dragItem(roomId: string, itemId: string, centre: Point, phase: 'move' | 'end', snap = true): void {
        const from = `${roomId}/${itemId}`;
        const doc = present();
        const now = itemDrag?.from === from ? itemDrag : { from, roomId, itemId, turn: null };
        const room = doc ? placeOf(doc, now.roomId) : undefined;
        const item = (now.roomId === GARDEN ? doc?.garden.items : doc?.scenes[now.roomId]?.items)?.find(
          (i) => i.id === now.itemId,
        );
        if (!doc || !room || !item || item.locked) {
          if (phase === 'end') endGesture();
          return;
        }
        patchState(store, { gesture: phase === 'move' });
        const turn = now.turn ?? item.rotationDeg + room.rotationDeg;
        const moved = moveItemInHouse(doc, now.roomId, now.itemId, centre, turn);
        if (moved.ok && moved.roomId && moved.itemId) {
          let next = moved.doc;
          const target = next.rooms.find((r) => r.id === moved.roomId);
          const placed = target ? next.scenes[target.id].items.find((i) => i.id === moved.itemId) : undefined;
          const snapped =
            snap && placed && target
              ? snapToWalls(
                  placed.position,
                  placed.rotationDeg,
                  placed.dimensionsMm.w,
                  placed.dimensionsMm.d,
                  target.geometry,
                  WALL_SNAP_DISTANCE_MM,
                  WALL_DRAG_SNAP_MM,
                  store.openStretches().get(target.id),
                )
              : null;
          if (snapped && placed && target) {
            const scene = rotateItem(
              moveItem(next.scenes[target.id], placed.id, snapped.position),
              placed.id,
              snapped.rotationDeg,
            );
            next = { ...next, scenes: { ...next.scenes, [target.id]: scene } };
          }
          commit({ ok: true, doc: next }, `drag:${gestureCount}`);
          itemDrag = { from, roomId: moved.roomId, itemId: moved.itemId, turn };
          // Only when it changed: a new selection object on every step redraws everything that shows the selection.
          const s = store.selection();
          if (s?.kind !== 'item' || s.roomId !== moved.roomId || s.itemId !== moved.itemId)
            patchState(store, { selection: { kind: 'item', roomId: moved.roomId, itemId: moved.itemId } });
        } else if (phase === 'end' && !moved.ok) {
          patchState(store, { notice: moved.reason });
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      /** A rotate-handle step, `houseDeg` in the house's frame; snaps to 15 degrees unless `free`. */
      rotateItemTo(
        roomId: string,
        itemId: string,
        houseDeg: number,
        phase: 'move' | 'end',
        free = false,
      ): void {
        const doc = present();
        const room = doc ? placeOf(doc, roomId) : undefined;
        if (!room) return;
        patchState(store, { gesture: phase === 'move' });
        const local = normaliseDegrees(houseDeg - room.rotationDeg);
        editScene(
          roomId,
          (s) => rotateItem(s, itemId, free ? local : snapDegrees(local)),
          `rotate:${gestureCount}`,
        );
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      rotateItemBy(roomId: string, itemId: string, stepDeg: number): void {
        editScene(roomId, (s) => {
          const item = s.items.find((i) => i.id === itemId);
          return item ? rotateItem(s, itemId, snapDegrees(item.rotationDeg + stepDeg, Math.abs(stepDeg))) : s;
        });
      },

      /** Arrow-key nudges, in house millimetres. */
      nudgeItem(roomId: string, itemId: string, dx: number, dy: number): void {
        const doc = present();
        const room = doc ? placeOf(doc, roomId) : undefined;
        const item = (roomId === GARDEN ? doc?.garden.items : doc?.scenes[roomId]?.items)?.find(
          (i) => i.id === itemId,
        );
        if (!room || !item) return;
        const at = toHouse(room, item.position);
        const local = toRoom(room, { x: at.x + dx, y: at.y + dy });
        editScene(roomId, (s) => moveItem(s, itemId, local), `nudge:${roomId}/${itemId}`);
      },

      resizeItem(roomId: string, itemId: string, size: Partial<SceneDimensions>): void {
        editScene(roomId, (s) => {
          const item = s.items.find((i) => i.id === itemId);
          const bounds = item ? store.boundsOf()(item.catalogueItemId) : undefined;
          return bounds ? resizeItem(s, itemId, size, bounds) : s;
        });
      },

      resetItemSize(roomId: string, itemId: string): void {
        editScene(roomId, (s) => {
          const item = s.items.find((i) => i.id === itemId);
          const bounds = item ? store.boundsOf()(item.catalogueItemId) : undefined;
          return bounds ? resetItemSize(s, itemId, bounds) : s;
        });
      },

      setItemElevation(roomId: string, itemId: string, elevationMm: number): void {
        editScene(roomId, (s) => setElevation(s, itemId, elevationMm));
      },

      setItemVariant(roomId: string, itemId: string, variant: string | null): void {
        editScene(roomId, (s) => setVariant(s, itemId, variant));
      },

      setItemLabel(roomId: string, itemId: string, label: string): void {
        editScene(roomId, (s) => setLabel(s, itemId, label));
      },

      toggleItemLock(roomId: string, itemId: string): void {
        editScene(roomId, (s) => {
          const item = s.items.find((i) => i.id === itemId);
          return item ? setLocked(s, itemId, !item.locked) : s;
        });
      },

      duplicateItem(roomId: string, itemId: string): void {
        const doc = present();
        const scene = roomId === GARDEN && doc ? gardenScene(doc.garden) : doc?.scenes[roomId];
        const copy = scene ? duplicateItem(scene, itemId) : null;
        if (!copy) return;
        editScene(roomId, () => copy.scene);
        patchState(store, { selection: { kind: 'item', roomId, itemId: copy.id } });
      },

      removeItem(roomId: string, itemId: string): void {
        editScene(roomId, (s) => removeItem(s, itemId));
        checkSelection();
      },

      // ---- The plot, the ground and the garden (PLAN section 21) ----

      /** Selects the plot, or a garden shape or height point. Garden things are edited on the ground floor. */
      /** The ground's height at `p` (0 on flat ground and on the house's pad). */
      groundHeight(p: Point): number {
        const g = store.ground();
        return g ? Math.round(heightAt(g.grid, p, g.pad)) : 0;
      },

      selectOutdoors(selection: HouseEditorSelection): void {
        if (store.level() !== 0 && store.floors().some((f) => f.level === 0)) patchState(store, { level: 0 });
        patchState(store, { selection });
      },

      setPlotOutline(outline: readonly PlotPoint[], mergeKey: string | null = null): boolean {
        const doc = present();
        return !!doc && commit(setPlotOutline(doc, outline), mergeKey);
      },

      /** A rectangular plot of the typed size, centred where it is. */
      setPlotSize(widthMm: number, depthMm: number): boolean {
        const outline = store.plot()?.outline ?? [];
        return this.setPlotOutline(resizePlotRectangle(outline, widthMm, depthMm));
      },

      /** A drag step of plot corner `index`, snapped to 100 mm and squared up with its neighbours. */
      dragPlotCorner(index: number, to: Point, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `plot:${index}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const outline = drag.base.layout.plot?.outline ?? [];
        patchState(store, { gesture: phase === 'move' });
        if (outline[index]) {
          commit(
            setPlotOutline(drag.base, movePlotCorner(outline, index, to)),
            `${key}:${gestureCount}`,
            true,
          );
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      /** A drag step of plot side `index` (from corner `index` to the next), `byMm` outwards, snapped to 100 mm. */
      dragPlotSide(index: number, byMm: number, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `plot-side:${index}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const outline = drag.base.layout.plot?.outline ?? [];
        patchState(store, { gesture: phase === 'move' });
        if (outline[index]) {
          commit(
            setPlotOutline(drag.base, movePlotSide(outline, index, Math.round(byMm / 100) * 100)),
            `${key}:${gestureCount}`,
            true,
          );
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      addPlotCorner(sideIndex: number): void {
        const outline = store.plot()?.outline ?? [];
        if (outline.length >= 3) this.setPlotOutline(addPlotCorner(outline, sideIndex));
      },

      removePlotCorner(index: number): void {
        const outline = store.plot()?.outline ?? [];
        if (outline.length <= 3) {
          patchState(store, { notice: 'A plot has at least 3 corners.' });
          return;
        }
        this.setPlotOutline(removePlotCorner(outline, index));
      },

      /** Flat or sloped; the heights stay stored while the ground is flat (ADR-148). */
      setGroundMode(mode: GroundMode): void {
        const doc = present();
        if (doc) commit(setGround(doc, { mode }));
        if (mode === 'flat' && store.selection()?.kind === 'height') patchState(store, { selection: null });
      },

      setGroundCover(cover: GroundCover): void {
        const doc = present();
        if (doc) commit(setGround(doc, { cover }));
      },

      /** A height point at `at` (or the one within 300 mm moved there), selected. */
      addHeightPoint(at: Point, heightMm: number): string | null {
        const points = store.plot()?.ground.points ?? [];
        if (!groundEdit(setHeightPoint(points, at, heightMm))) return null;
        const after = store.plot()?.ground.points ?? [];
        const point = after.find((p) => Math.hypot(p.x - at.x, p.y - at.y) <= 300);
        if (point) patchState(store, { selection: { kind: 'height', id: point.id } });
        return point?.id ?? null;
      },

      setHeightPointHeight(id: string, heightMm: number): void {
        const points = store.plot()?.ground.points ?? [];
        const point = points.find((p) => p.id === id);
        if (point) groundEdit(setHeightPoint(points, point, heightMm), `height:${id}`);
      },

      /** A drag step of a height point across the plot. */
      dragHeightPoint(id: string, to: Point, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `height:${id}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const points = drag.base.layout.plot?.ground.points ?? [];
        patchState(store, { gesture: phase === 'move' });
        if (points.some((p) => p.id === id)) {
          const moved = points.map((p) =>
            p.id === id ? { ...p, x: Math.round(to.x / 100) * 100, y: Math.round(to.y / 100) * 100 } : p,
          );
          commit(setGround(drag.base, { points: moved }), `${key}:${gestureCount}`, true);
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      removeHeightPoint(id: string): void {
        const doc = present();
        const point = store.plot()?.ground.points.find((p) => p.id === id);
        if (!doc || !point) return;
        commit(setGround(doc, { points: removeHeightPoint(doc.layout.plot?.ground.points ?? [], point) }));
        checkSelection();
      },

      /** Tilts the plot through the house: falls by `gradient` towards `towardsDeg` (anticlockwise from east). */
      tiltPlot(towardsDeg: number, gradient: number): void {
        const plot = store.plot();
        if (plot) groundEdit(tiltPlot(plot, towardsDeg, gradient, houseCentre(store.rooms())));
      },

      /** A hill (positive height) or a hollow (negative). */
      addHill(centre: Point, radiusMm: number, heightMm: number): void {
        const plot = store.plot();
        if (plot) groundEdit(addHill(plot, centre, radiusMm, heightMm));
      },

      flattenArea(centre: Point, radiusMm: number, heightMm: number): void {
        const plot = store.plot();
        if (plot) groundEdit(flattenArea(plot, centre, radiusMm, heightMm));
      },

      smoothGround(): void {
        groundEdit(smoothGround(store.plot()?.ground.points ?? []));
      },

      /** An area of the plot in another natural cover (a rocky outcrop, a sandy patch). */
      addCoverArea(cover: GroundCover, outline: readonly PlotPoint[]): string | null {
        const doc = present();
        const plot = store.plot();
        if (!doc || !plot) return null;
        const used = new Set(plot.ground.areas.map((a) => a.id));
        let n = 1;
        while (used.has(`ca${n}`)) n++;
        const id = `ca${n}`;
        const area = { id, cover, outline: outline.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) };
        return commit(setGround(doc, { areas: [...plot.ground.areas, area] })) ? id : null;
      },

      removeCoverArea(id: string): void {
        const doc = present();
        const plot = store.plot();
        if (doc && plot) commit(setGround(doc, { areas: plot.ground.areas.filter((a) => a.id !== id) }));
      },

      /** A new surface, path, fence or pool, selected. */
      addGardenShape<K extends GardenKind>(
        kind: K,
        element: Omit<HouseGarden[K][number], 'id'>,
      ): string | null {
        const doc = present();
        if (!doc) return null;
        const id = nextGardenId(doc.garden, kind);
        const shape = { ...element, id } as HouseGarden[K][number];
        if (!commit(putGardenShape(doc, kind, shape))) return null;
        this.selectOutdoors({ kind: 'garden', gardenKind: kind, id });
        return id;
      },

      /** A changed surface, path, fence (and its gates) or pool; typing in one field merges into one step. */
      updateGardenShape<K extends GardenKind>(
        kind: K,
        element: HouseGarden[K][number],
        mergeKey: string | null = null,
      ): boolean {
        const doc = present();
        return !!doc && commit(putGardenShape(doc, kind, element), mergeKey);
      },

      removeGardenShape(kind: GardenKind, id: string): void {
        const doc = present();
        if (doc) commit(removeGardenShape(doc, kind, id));
        checkSelection();
      },

      /** A drag step of a whole shape, `dx`, `dy` mm from where it was. */
      dragGardenShape(kind: GardenKind, id: string, dx: number, dy: number, phase: 'move' | 'end'): void {
        const history = store.history();
        if (!history) return;
        const key = `garden:${id}`;
        if (drag?.key !== key) drag = { key, base: history.present };
        const base = drag.base;
        patchState(store, { gesture: phase === 'move' });
        const step = (v: number) => Math.round(v / 50) * 50;
        const found = findGardenElement(base.garden, id);
        if (found && found.kind === kind) {
          const moved = moveGardenElement(
            kind,
            found.element as HouseGarden[typeof kind][number],
            step(dx),
            step(dy),
          );
          commit(putGardenShape(base, kind, moved), `${key}:${gestureCount}`, true);
        }
        if (phase === 'end') {
          gestureCount++;
          endGesture();
        }
      },

      /** Scatters rocks of varied sizes and turns over an outline, the same each time (a fixed seed). */
      addRockyArea(outline: readonly Point[]): number {
        const doc = present();
        if (!doc) return 0;
        const rocks = ROCK_ITEM_IDS.flatMap((id) => {
          const c = store.catalogueById().get(id);
          return c
            ? [
                {
                  catalogueItemId: id,
                  widthMm: c.widthMm,
                  depthMm: c.depthMm,
                  heightMm: c.heightMm,
                  minScale: 0.6,
                  maxScale: 1.6,
                },
              ]
            : [];
        });
        const items = scatterRocks(outline, rocks).filter((i) => inGarden(doc, i.position));
        if (items.length === 0) {
          patchState(store, { notice: 'No rocks fit there: draw the area on the plot, outside the house.' });
          return 0;
        }
        return commit(addGardenItems(doc, items)) ? items.length : 0;
      },

      // ---- Finishes ----

      /** Paints one wall of a room, or all its walls with null. */
      paintWall(roomId: string, wallId: string | null, finish: WallFinish): void {
        editScene(roomId, (s) => setWallFinish(s, wallId, finish));
        if (finish.kind === 'paint') this.rememberColour(finish.colour);
      },

      /** Paints every wall of every room on the edited floor, as one step. */
      paintFloor(finish: WallFinish): void {
        const doc = present();
        if (doc) commit(paintFloor(doc, store.level(), finish));
        if (finish.kind === 'paint') this.rememberColour(finish.colour);
      },

      setFlooring(roomId: string, materialId: string, rotationDeg?: number): void {
        editScene(roomId, (s) => setFloor(s, materialId, rotationDeg));
      },

      setCeiling(roomId: string, colour: string): void {
        editScene(roomId, (s) => setCeilingColour(s, colour));
        this.rememberColour(colour);
      },

      /** Day or evening for the whole house: every room's design, as one step. */
      setLighting(mode: LightingMode): void {
        const doc = present();
        if (!doc) return;
        const scenes: Record<string, SceneDocument> = {};
        for (const [id, scene] of Object.entries(doc.scenes)) scenes[id] = setLighting(scene, mode);
        commit({ ok: true, doc: { ...doc, scenes } });
      },

      setOutsideWalls(colour: string): void {
        const doc = present();
        if (doc) commit(setOutsideFinishes(doc, { ...doc.finishes, outsideWalls: { colour } }));
        this.rememberColour(colour);
      },

      setRoofFinish(materialId: string, colour: string): void {
        const doc = present();
        if (doc) commit(setOutsideFinishes(doc, { ...doc.finishes, roof: { materialId, colour } }));
      },

      rememberColour(colour: string): void {
        const project = store.projectId();
        const colours = pushRecentColour(store.recentColours(), colour);
        if (JSON.stringify(colours) === JSON.stringify(store.recentColours())) return;
        patchState(store, { recentColours: colours });
        clearTimeout(coloursTimer);
        if (project) {
          coloursTimer = setTimeout(
            () => void api.saveRecentColours(project, colours).catch(() => undefined),
            RECENT_COLOURS_DELAY_MS,
          );
        }
      },

      // ---- History and saving ----

      setGesture(on: boolean): void {
        if (on) patchState(store, { gesture: true });
        else endGesture();
      },

      undo(): void {
        const history = store.history();
        if (!history) return;
        patchState(store, { history: undo(history), notice: null });
        checkSelection();
        checkLevel();
        schedule();
      },

      redo(): void {
        const history = store.history();
        if (!history) return;
        patchState(store, { history: redo(history), notice: null });
        checkSelection();
        checkLevel();
        schedule();
      },

      save: saveNow,

      /** Before leaving or switching versions: saves pending edits. False when they could not be saved. */
      async flush(): Promise<boolean> {
        if (pendingSave) await pendingSave;
        if (!store.dirty()) return true;
        if (store.stale() || store.problems().length > 0) return false;
        return saveNow();
      },

      /** Conflict: drop local edits and open the house as it was saved elsewhere. */
      async discardAndReload(): Promise<void> {
        const projectId = store.projectId();
        if (projectId) await this.load(projectId, store.versionId());
      },

      /**
       * Conflict: keep these edits and save them over the other device's, part by part. Rooms deleted elsewhere
       * can't be brought back this way: the save says so and the house has to be reloaded.
       */
      async overwrite(): Promise<boolean> {
        const projectId = store.projectId();
        const versionId = store.versionId();
        const read = store.read();
        if (!projectId || !versionId || !read) return false;
        try {
          const [house, version] = await Promise.all([
            api.getHouse(projectId),
            api.getHouseVersion(versionId),
          ]);
          const latest = versionsOf(house, version);
          patchState(store, {
            read: {
              layout: latest.layout,
              finishes: latest.finishes,
              rooms: { ...read.rooms, ...latest.rooms },
              designs: { ...read.designs, ...latest.designs },
            },
            stale: null,
          });
          return await saveNow();
        } catch (error) {
          patchState(store, { error: message(error, 'The house could not be saved.') });
          return false;
        }
      },

      // ---- Versions (ADR-141) ----

      /** Saves, then opens another version. */
      async openVersion(versionId: string): Promise<boolean> {
        const projectId = store.projectId();
        if (!projectId || versionId === store.versionId()) return false;
        if (!(await this.flush())) return false;
        await this.load(projectId, versionId);
        return true;
      },

      /** A new version, blank or a copy of the open one; opens it. */
      async createVersion(name: string, copyOpen: boolean): Promise<boolean> {
        const projectId = store.projectId();
        if (!projectId || !(await this.flush())) return false;
        try {
          const created = await api.createHouseVersion(projectId, name, copyOpen ? store.versionId() : null);
          await this.load(projectId, created.id);
          return true;
        } catch (error) {
          patchState(store, { error: message(error, 'The version could not be made.') });
          return false;
        }
      },

      async renameVersion(versionId: string, name: string): Promise<boolean> {
        try {
          const renamed = await api.renameHouseVersion(versionId, name);
          patchState(store, {
            versions: store.versions().map((v) => (v.id === versionId ? renamed : v)),
            versionName: versionId === store.versionId() ? renamed.name : store.versionName(),
          });
          return true;
        } catch (error) {
          patchState(store, { error: message(error, 'The version could not be renamed.') });
          return false;
        }
      },

      /** Deletes a version other than the current state; deleting the open one opens the current state. */
      async deleteVersion(versionId: string): Promise<boolean> {
        const projectId = store.projectId();
        if (!projectId) return false;
        try {
          await api.deleteHouseVersion(versionId);
          if (versionId === store.versionId()) {
            await this.load(projectId, null);
          } else {
            patchState(store, { versions: store.versions().filter((v) => v.id !== versionId) });
          }
          return true;
        } catch (error) {
          patchState(store, { error: message(error, 'The version could not be deleted.') });
          return false;
        }
      },

      /** Stores a render as the open version's thumbnail; failures are quiet (the next save tries again). */
      async uploadThumbnail(image: Blob): Promise<void> {
        const versionId = store.versionId();
        if (!versionId) return;
        try {
          const summary = await api.uploadHouseVersionThumbnail(versionId, image);
          patchState(store, { versions: store.versions().map((v) => (v.id === versionId ? summary : v)) });
        } catch {
          // A thumbnail is a nicety.
        }
      },

      /** Fresh signed URLs for wall textures and models (they expire after a few minutes). */
      async refreshMedia(): Promise<void> {
        const versionId = store.versionId();
        if (!versionId) return;
        try {
          const rooms = (present()?.rooms ?? []).filter((r) => !isNewRoom(r.id));
          const [version, catalogue, lists] = await Promise.all([
            api.getHouseVersion(versionId),
            api.listWholeCatalogue(),
            Promise.all(rooms.map((r) => api.listWallTextures(r.id).catch(() => []))),
          ]);
          const textures: Record<string, readonly WallTextureResponse[]> = { ...store.textures() };
          rooms.forEach((r, i) => (textures[r.id] = lists[i]));
          patchState(store, { placed: version.catalogue, catalogue, textures });
        } catch {
          // Try again on the next failure.
        }
      },

      dismissNotice(): void {
        patchState(store, { notice: null });
      },

      say(text: string): void {
        patchState(store, { notice: text });
      },

      dismissError(): void {
        patchState(store, { error: null });
      },

      reportError(error: string): void {
        patchState(store, { error });
      },

      dispose(): void {
        clearTimeout(autosaveTimer);
        clearTimeout(coloursTimer);
      },
    };
  }),
  withHooks({
    onDestroy(store) {
      store.dispose();
    },
  }),
);
