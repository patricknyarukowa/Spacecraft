import type {
  SceneDimensions,
  SceneDocument,
  SceneItem,
  SceneMeasure,
  WallFinish,
} from '@spacecraft/shared/models';
import type { Point } from '../geometry/math';
import { type CatalogueBounds, type LightingMode, SCENE_LIMITS } from './limits';
import { labelProblem, scaleRange } from './validate';

/**
 * Pure SceneDocument edits for the planner (PLAN section 7). Each returns a new document (or the same one when nothing
 * changes, so the undo history skips no-ops) and keeps values in range: whole millimetres and degrees, positions
 * within the validator's limits, sizes within the catalogue item's scale range. Locked items refuse to move, turn,
 * resize or be deleted until unlocked.
 */

/** A catalogue item as the planner places it. */
export interface PlaceableItem extends CatalogueBounds {
  readonly id: string;
  readonly elevationMm: number;
}

/** The lowest unused id of the form i1, i2, ... */
export function nextItemId(scene: SceneDocument): string {
  const used = new Set(scene.items.map((i) => i.id));
  let n = 1;
  while (used.has(`i${n}`)) {
    n++;
  }
  return `i${n}`;
}

export function findItem(scene: SceneDocument, id: string): SceneItem | undefined {
  return scene.items.find((i) => i.id === id);
}

/** Adds an item at its catalogue size and mounting height, centred on `at`. Null when the design is full. */
export function addItem(
  scene: SceneDocument,
  catalogue: PlaceableItem,
  at: Point,
  rotationDeg = 0,
): { scene: SceneDocument; id: string } | null {
  if (scene.items.length >= SCENE_LIMITS.maxItems) {
    return null;
  }
  const id = nextItemId(scene);
  const item: SceneItem = {
    id,
    catalogueItemId: catalogue.id,
    variant: catalogue.variants[0] ?? null,
    position: { ...clampPoint(at), elevationMm: clampElevation(catalogue.elevationMm) },
    rotationDeg: normaliseDegrees(rotationDeg),
    dimensionsMm: { w: catalogue.widthMm, d: catalogue.depthMm, h: catalogue.heightMm },
    locked: false,
  };
  return { scene: { ...scene, items: [...scene.items, item] }, id };
}

export function moveItem(scene: SceneDocument, id: string, to: Point): SceneDocument {
  return updateUnlocked(scene, id, (item) => {
    const p = clampPoint(to);
    return p.x === item.position.x && p.y === item.position.y
      ? item
      : { ...item, position: { ...item.position, ...p } };
  });
}

export function setElevation(scene: SceneDocument, id: string, elevationMm: number): SceneDocument {
  return updateUnlocked(scene, id, (item) => {
    const elevation = clampElevation(elevationMm);
    return elevation === item.position.elevationMm
      ? item
      : { ...item, position: { ...item.position, elevationMm: elevation } };
  });
}

export function rotateItem(scene: SceneDocument, id: string, rotationDeg: number): SceneDocument {
  return updateUnlocked(scene, id, (item) => {
    const rotation = normaliseDegrees(rotationDeg);
    return rotation === item.rotationDeg ? item : { ...item, rotationDeg: rotation };
  });
}

/** Resizes within the item's scale range, axis by axis. */
export function resizeItem(
  scene: SceneDocument,
  id: string,
  size: Partial<SceneDimensions>,
  bounds: CatalogueBounds,
): SceneDocument {
  return updateUnlocked(scene, id, (item) => {
    const next = {
      w: clampSize(size.w ?? item.dimensionsMm.w, bounds.widthMm, bounds),
      d: clampSize(size.d ?? item.dimensionsMm.d, bounds.depthMm, bounds),
      h: clampSize(size.h ?? item.dimensionsMm.h, bounds.heightMm, bounds),
    };
    const same =
      next.w === item.dimensionsMm.w && next.d === item.dimensionsMm.d && next.h === item.dimensionsMm.h;
    return same ? item : { ...item, dimensionsMm: next };
  });
}

/** Back to the catalogue size. */
export function resetItemSize(scene: SceneDocument, id: string, bounds: CatalogueBounds): SceneDocument {
  return resizeItem(scene, id, { w: bounds.widthMm, d: bounds.depthMm, h: bounds.heightMm }, bounds);
}

export function setVariant(scene: SceneDocument, id: string, variant: string | null): SceneDocument {
  return updateItem(scene, id, (item) => (item.variant === variant ? item : { ...item, variant }));
}

/**
 * Names an item, such as a labelled box (ADR-119). Surrounding spaces are dropped and an empty name removes the label.
 * Unchanged when the name can't be used (see `labelProblem`; the panel says why).
 */
export function setLabel(scene: SceneDocument, id: string, label: string | null): SceneDocument {
  const text = label?.trim() ?? '';
  if (text && labelProblem(text)) return scene;
  return updateItem(scene, id, (item) => {
    if ((item.label ?? '') === text) return item;
    return text ? { ...item, label: text } : withoutLabel(item);
  });
}

/**
 * Swaps an item for another catalogue model in the same spot and facing the same way, at the new model's size,
 * mounting height and first variant. The label goes: the model says what it is now. Locked items refuse.
 */
export function replaceItem(scene: SceneDocument, id: string, catalogue: PlaceableItem): SceneDocument {
  return updateUnlocked(scene, id, (item) => {
    if (item.catalogueItemId === catalogue.id) return item;
    return {
      ...withoutLabel(item),
      catalogueItemId: catalogue.id,
      variant: catalogue.variants[0] ?? null,
      position: { ...item.position, elevationMm: clampElevation(catalogue.elevationMm) },
      dimensionsMm: { w: catalogue.widthMm, d: catalogue.depthMm, h: catalogue.heightMm },
    };
  });
}

function withoutLabel(item: SceneItem): SceneItem {
  const copy = { ...item };
  delete copy.label;
  return copy;
}

export function setLocked(scene: SceneDocument, id: string, locked: boolean): SceneDocument {
  return updateItem(scene, id, (item) => (item.locked === locked ? item : { ...item, locked }));
}

/** A copy offset diagonally so it's visible; unlocked. Null when the design is full or the item is unknown. */
export function duplicateItem(
  scene: SceneDocument,
  id: string,
  offsetMm = 250,
): { scene: SceneDocument; id: string } | null {
  const item = findItem(scene, id);
  if (!item || scene.items.length >= SCENE_LIMITS.maxItems) {
    return null;
  }
  const copyId = nextItemId(scene);
  const copy: SceneItem = {
    ...item,
    id: copyId,
    locked: false,
    position: {
      ...item.position,
      ...clampPoint({ x: item.position.x + offsetMm, y: item.position.y - offsetMm }),
    },
  };
  return { scene: { ...scene, items: [...scene.items, copy] }, id: copyId };
}

export function removeItem(scene: SceneDocument, id: string): SceneDocument {
  const item = findItem(scene, id);
  return !item || item.locked ? scene : { ...scene, items: scene.items.filter((i) => i.id !== id) };
}

/** Paints one wall, or with `wallId` null every wall: the default changes and per-wall overrides are cleared. */
export function setWallFinish(
  scene: SceneDocument,
  wallId: string | null,
  finish: WallFinish,
): SceneDocument {
  const value: WallFinish = { ...finish, colour: finish.colour.toUpperCase() };
  const { finishes } = scene;
  if (wallId === null) {
    return { ...scene, finishes: { ...finishes, wallDefault: value, walls: {} } };
  }
  const current = finishes.walls[wallId];
  if (current && sameFinish(current, value)) {
    return scene;
  }
  return { ...scene, finishes: { ...finishes, walls: { ...finishes.walls, [wallId]: value } } };
}

/** The finish a wall shows: its own entry or the default. */
export function wallFinishFor(scene: SceneDocument, wallId: string): WallFinish {
  return scene.finishes.walls[wallId] ?? scene.finishes.wallDefault;
}

export function setFloor(
  scene: SceneDocument,
  materialId: string,
  rotationDeg = scene.finishes.floor.rotationDeg,
): SceneDocument {
  const floor = { materialId, rotationDeg: normaliseDegrees(rotationDeg) };
  const current = scene.finishes.floor;
  return current.materialId === floor.materialId && current.rotationDeg === floor.rotationDeg
    ? scene
    : { ...scene, finishes: { ...scene.finishes, floor } };
}

export function setCeilingColour(scene: SceneDocument, colour: string): SceneDocument {
  const value = colour.toUpperCase();
  return scene.finishes.ceiling.colour === value
    ? scene
    : { ...scene, finishes: { ...scene.finishes, ceiling: { colour: value } } };
}

export function setLighting(scene: SceneDocument, mode: LightingMode): SceneDocument {
  return scene.lighting.mode === mode ? scene : { ...scene, lighting: { mode } };
}

/** Puts `colour` first in a project's recent colours: upper case, no repeats, at most 16. */
export function pushRecentColour(colours: readonly string[], colour: string): string[] {
  const value = colour.toUpperCase();
  return [value, ...colours.map((c) => c.toUpperCase()).filter((c) => c !== value)].slice(
    0,
    SCENE_LIMITS.maxRecentColours,
  );
}

/** Whole degrees in 0..359. */
export function normaliseDegrees(degrees: number): number {
  return ((Math.round(degrees) % 360) + 360) % 360;
}

/** Rounds to the nearest multiple of `stepDeg` (15 degree snapping), in 0..359. */
export function snapDegrees(degrees: number, stepDeg = 15): number {
  return normaliseDegrees(Math.round(degrees / stepDeg) * stepDeg);
}

function clampPoint(p: Point): Point {
  const max = SCENE_LIMITS.maxCoordinateMm;
  return { x: clamp(Math.round(p.x), -max, max), y: clamp(Math.round(p.y), -max, max) };
}

const clampElevation = (mm: number): number => clamp(Math.round(mm), 0, SCENE_LIMITS.maxElevationMm);

function clampSize(value: number, baseMm: number, bounds: CatalogueBounds): number {
  const [min, max] = scaleRange(baseMm, bounds);
  return clamp(Math.round(value), min, max);
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const sameFinish = (a: WallFinish, b: WallFinish): boolean =>
  a.kind === b.kind && a.colour === b.colour && a.sheen === b.sheen;

function updateItem(scene: SceneDocument, id: string, change: (item: SceneItem) => SceneItem): SceneDocument {
  const index = scene.items.findIndex((i) => i.id === id);
  if (index < 0) {
    return scene;
  }
  const next = change(scene.items[index]);
  if (next === scene.items[index]) {
    return scene;
  }
  const items = [...scene.items];
  items[index] = next;
  return { ...scene, items };
}

function updateUnlocked(
  scene: SceneDocument,
  id: string,
  change: (item: SceneItem) => SceneItem,
): SceneDocument {
  return updateItem(scene, id, (item) => (item.locked ? item : change(item)));
}

/**
 * Adds a dimension line from `a` to `b` on the plan (ADR-126), in whole millimetres within the plan's limits. Null
 * when the design already has the most it can hold or the line is too short to mean anything.
 */
export function addMeasure(
  scene: SceneDocument,
  a: Point,
  b: Point,
): { scene: SceneDocument; id: string } | null {
  const measures = scene.measures ?? [];
  const from = clampPoint(a);
  const to = clampPoint(b);
  if (
    measures.length >= SCENE_LIMITS.maxMeasures ||
    Math.hypot(to.x - from.x, to.y - from.y) < SCENE_LIMITS.minMeasureLengthMm
  ) {
    return null;
  }
  const used = new Set(measures.map((m) => m.id));
  let n = 1;
  while (used.has(`m${n}`)) {
    n++;
  }
  const measure: SceneMeasure = { id: `m${n}`, a: from, b: to };
  return { scene: { ...scene, measures: [...measures, measure] }, id: measure.id };
}

/** Moves a dimension line's ends; the same document when it would get too short. */
export function updateMeasure(scene: SceneDocument, id: string, a: Point, b: Point): SceneDocument {
  const from = clampPoint(a);
  const to = clampPoint(b);
  if (Math.hypot(to.x - from.x, to.y - from.y) < SCENE_LIMITS.minMeasureLengthMm) {
    return scene;
  }
  const measures = scene.measures ?? [];
  const current = measures.find((m) => m.id === id);
  if (!current || (sameAs(current.a, from) && sameAs(current.b, to))) {
    return scene;
  }
  return { ...scene, measures: measures.map((m) => (m.id === id ? { id, a: from, b: to } : m)) };
}

export function removeMeasure(scene: SceneDocument, id: string): SceneDocument {
  const measures = scene.measures ?? [];
  if (!measures.some((m) => m.id === id)) {
    return scene;
  }
  const rest = measures.filter((m) => m.id !== id);
  if (rest.length) {
    return { ...scene, measures: rest };
  }
  // The last one gone: the field goes too, so the document reads as one that never had any.
  const without: SceneDocument = { ...scene };
  delete without.measures;
  return without;
}

function sameAs(p: { x: number; y: number }, q: { x: number; y: number }): boolean {
  return p.x === q.x && p.y === q.y;
}
