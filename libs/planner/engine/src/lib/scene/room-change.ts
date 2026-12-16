import type { RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { wallShifts } from '../geometry/resize';
import type { Point } from '../geometry/math';
import {
  footprintCorners,
  freeSpot,
  insideRoom,
  itemFootprint,
  roomPolygon,
  roomWalls,
  type RoomWall,
} from './layout';

// What happens to furniture when the room's shape changes (PLAN section 17.1, ADR-121). Items never change size:
// those standing against a wall that moved go with it, and anything then outside the walls is moved just inside.

/** An item whose back (or any face) is this close to a wall's face counts as standing against it. */
export const AGAINST_WALL_MM = 50;

/** Same-model items whose centres are this close are probably one object found twice (PLAN section 17.4). */
export const DUPLICATE_DISTANCE_MM = 300;

export interface RoomChangeResult {
  readonly scene: SceneDocument;
  /** Items that moved with a wall. */
  readonly followed: readonly string[];
  /** Items that were outside the new walls and were moved inside. */
  readonly movedInside: readonly string[];
}

/** Moves the furniture of `scene` for a room that changed from `before` to `after`. */
export function followRoomChange(
  scene: SceneDocument,
  before: RoomGeometry,
  after: RoomGeometry,
): RoomChangeResult {
  const shifts = wallShifts(before, after);
  const walls = roomWalls(before).filter((w) => shifts.has(w.id));
  const followed: string[] = [];
  const items = scene.items.map((item) => {
    let dx = 0;
    let dy = 0;
    for (const wall of walls) {
      if (againstWall(item, wall)) {
        const shift = shifts.get(wall.id) ?? 0;
        dx += wall.outward.x * shift;
        dy += wall.outward.y * shift;
      }
    }
    if (Math.round(dx) === 0 && Math.round(dy) === 0) {
      return item;
    }
    followed.push(item.id);
    return at(item, { x: item.position.x + dx, y: item.position.y + dy });
  });
  const inside = moveInside({ ...scene, items }, after);
  return { scene: inside.scene, followed, movedInside: inside.moved };
}

/**
 * Moves every item that is outside the walls (or only the listed ones) just inside them, by the shortest push
 * away from the walls it crosses; failing that, to the nearest free spot. Items too big for the room stay put, so
 * the planner's warning still shows them.
 */
export function moveInside(
  scene: SceneDocument,
  geometry: RoomGeometry,
  ids?: ReadonlySet<string>,
): { scene: SceneDocument; moved: string[] } {
  const polygon = roomPolygon(geometry);
  if (polygon.length < 3) {
    return { scene, moved: [] };
  }
  const walls = roomWalls(geometry);
  const moved: string[] = [];
  let items = [...scene.items];
  items.forEach((item, index) => {
    if ((ids && !ids.has(item.id)) || insideRoom(itemFootprint(item), polygon)) {
      return;
    }
    let candidate = item;
    for (let round = 0; round < 4 && !insideRoom(itemFootprint(candidate), polygon); round++) {
      candidate = pushAwayFromWalls(candidate, walls);
    }
    if (!insideRoom(itemFootprint(candidate), polygon)) {
      const others = { ...scene, items: items.filter((_, i) => i !== index) };
      const spot = freeSpot(
        others,
        geometry,
        { ...item, elevationMm: item.position.elevationMm },
        item.position,
        50,
      );
      candidate = at(item, spot);
    }
    if (insideRoom(itemFootprint(candidate), polygon)) {
      items = items.map((other, i) => (i === index ? candidate : other));
      moved.push(item.id);
    }
  });
  return { scene: moved.length ? { ...scene, items } : scene, moved };
}

/**
 * Groups of items that look like one object placed more than once: the same catalogue model (and label), centres
 * within {@link DUPLICATE_DISTANCE_MM} and overlapping heights. The first id of each group is the one to keep.
 */
export function duplicateGroups(scene: SceneDocument, maxDistanceMm = DUPLICATE_DISTANCE_MM): string[][] {
  const items = scene.items;
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (
        a.catalogueItemId === b.catalogueItemId &&
        (a.label ?? null) === (b.label ?? null) &&
        Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) <= maxDistanceMm &&
        heightsOverlap(a, b)
      ) {
        parent[find(j)] = find(i);
      }
    }
  }
  const groups = new Map<number, string[]>();
  items.forEach((item, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), item.id]));
  return [...groups.values()].filter((g) => g.length > 1);
}

/** True when one of the item's faces is within {@link AGAINST_WALL_MM} of the wall and the item is alongside it. */
function againstWall(item: SceneItem, wall: RoomWall): boolean {
  const corners = footprintCorners(itemFootprint(item));
  const dir = { x: (wall.b.x - wall.a.x) / wall.length, y: (wall.b.y - wall.a.y) / wall.length };
  const out = corners.map((c) => (c.x - wall.a.x) * wall.outward.x + (c.y - wall.a.y) * wall.outward.y);
  const along = corners.map((c) => (c.x - wall.a.x) * dir.x + (c.y - wall.a.y) * dir.y);
  const gap = -Math.max(...out);
  const overlapsWall = Math.min(...along) < wall.length - 1 && Math.max(...along) > 1;
  return gap >= -AGAINST_WALL_MM && gap <= AGAINST_WALL_MM && overlapsWall;
}

/** Pushes the item straight back from every wall it pokes through (that it is alongside), by how far it pokes. */
function pushAwayFromWalls(item: SceneItem, walls: readonly RoomWall[]): SceneItem {
  const corners = footprintCorners(itemFootprint(item));
  let dx = 0;
  let dy = 0;
  for (const wall of walls) {
    const dir = { x: (wall.b.x - wall.a.x) / wall.length, y: (wall.b.y - wall.a.y) / wall.length };
    const along = corners.map((c) => (c.x - wall.a.x) * dir.x + (c.y - wall.a.y) * dir.y);
    if (Math.min(...along) >= wall.length || Math.max(...along) <= 0) continue;
    const poke = Math.max(
      ...corners.map((c) => (c.x - wall.a.x) * wall.outward.x + (c.y - wall.a.y) * wall.outward.y),
    );
    // Only walls the item crosses from the inside: its centre must be on the room side.
    const centre =
      (item.position.x - wall.a.x) * wall.outward.x + (item.position.y - wall.a.y) * wall.outward.y;
    if (poke > 0 && centre < 0) {
      dx -= wall.outward.x * Math.ceil(poke);
      dy -= wall.outward.y * Math.ceil(poke);
    }
  }
  return at(item, { x: item.position.x + dx, y: item.position.y + dy });
}

function at(item: SceneItem, p: Point): SceneItem {
  return { ...item, position: { ...item.position, x: Math.round(p.x), y: Math.round(p.y) } };
}

function heightsOverlap(a: SceneItem, b: SceneItem): boolean {
  const top = Math.min(a.position.elevationMm + a.dimensionsMm.h, b.position.elevationMm + b.dimensionsMm.h);
  return top - Math.max(a.position.elevationMm, b.position.elevationMm) > 0;
}
