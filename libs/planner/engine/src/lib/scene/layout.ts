import type { RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { type Point, pointInPolygon, segmentsIntersect, signedArea2 } from '../geometry/math';
import { openWallOf } from '../geometry/open-wall';
import { normaliseDegrees } from './edit';

/**
 * Where items sit in the room (PLAN section 7.3): footprints, warnings for items outside the walls or overlapping
 * each other, snapping against walls and distances to the nearest walls. Corners are the walls' interior faces
 * (the slab extrudes outward, ADR-081), so the corner polygon is the floor.
 */

/** Items this low (rugs, mats) lie under furniture, so overlapping them is expected. */
export const FLOOR_COVERING_MAX_HEIGHT_MM = 30;
export const WALL_SNAP_DISTANCE_MM = 150;
export const WALL_SNAP_ANGLE_DEG = 10;
/**
 * While dragging, a wall takes hold of an item this close to it from inside the room, and lets go as soon: most
 * furniture stands against a wall, and at {@link WALL_SNAP_DISTANCE_MM} it stuck there and then jumped. Pushed past the
 * wall it is still held for the full distance, so shoving an item at a wall leaves it flat against it.
 */
export const WALL_DRAG_SNAP_MM = 60;

/** An item's footprint: centre, half sizes and unit axes (u along its width, v from front to back). */
export interface Footprint {
  readonly centre: Point;
  readonly halfW: number;
  readonly halfD: number;
  readonly u: Point;
  readonly v: Point;
}

export interface RoomWall {
  readonly id: string;
  readonly a: Point;
  readonly b: Point;
  /** Unit normal pointing out of the room. */
  readonly outward: Point;
  readonly length: number;
}

/** Where a room's walls are open because a neighbour's side was removed: by wall, in mm from its `from` corner. */
export type OpenStretches = ReadonlyMap<string, readonly { readonly from: number; readonly to: number }[]>;

export type LayoutWarning =
  | { readonly kind: 'outside'; readonly itemId: string }
  | { readonly kind: 'overlap'; readonly itemIds: readonly [string, string] };

export interface WallSnap {
  readonly position: Point;
  readonly rotationDeg: number;
  readonly wallIds: readonly string[];
}

export interface Clearances {
  readonly back: number | null;
  readonly front: number | null;
  readonly left: number | null;
  readonly right: number | null;
}

const RAD = Math.PI / 180;

export function footprint(position: Point, rotationDeg: number, widthMm: number, depthMm: number): Footprint {
  const r = rotationDeg * RAD;
  const u = { x: Math.cos(r), y: Math.sin(r) };
  return {
    centre: { x: position.x, y: position.y },
    halfW: widthMm / 2,
    halfD: depthMm / 2,
    u,
    v: { x: -u.y, y: u.x },
  };
}

export const itemFootprint = (item: SceneItem): Footprint =>
  footprint(item.position, item.rotationDeg, item.dimensionsMm.w, item.dimensionsMm.d);

/** Corners counter-clockwise from front-left: front-left, front-right, back-right, back-left. */
export function footprintCorners(f: Footprint, inset = 0): Point[] {
  const w = Math.max(0, f.halfW - inset);
  const d = Math.max(0, f.halfD - inset);
  const at = (sw: number, sd: number): Point => ({
    x: f.centre.x + f.u.x * w * sw + f.v.x * d * sd,
    y: f.centre.y + f.u.y * w * sw + f.v.y * d * sd,
  });
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}

/** The room's walls in counter-clockwise order, whatever order the geometry stores them in. */
export function roomWalls(geometry: RoomGeometry): RoomWall[] {
  const corners = new Map(geometry.corners.map((c) => [c.id, { x: c.x, y: c.y }]));
  let walls = geometry.walls
    .map((w) => ({ id: w.id, a: corners.get(w.from), b: corners.get(w.to) }))
    .filter((w): w is { id: string; a: Point; b: Point } => !!w.a && !!w.b);
  if (signedArea2(walls.map((w) => w.a)) < 0) {
    walls = walls.reverse().map((w) => ({ id: w.id, a: w.b, b: w.a }));
  }
  return walls.map(({ id, a, b }) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { id, a, b, length, outward: { x: (b.y - a.y) / length, y: -(b.x - a.x) / length } };
  });
}

/** The walls that are there: without those removed from this room, and only the rest of those a neighbour opened. */
function standingWalls(geometry: RoomGeometry, open?: OpenStretches): RoomWall[] {
  const walls = roomWalls(geometry);
  if (!open?.size && geometry.openings.length === 0) return walls;
  return walls.flatMap((w): RoomWall[] => {
    if (openWallOf(geometry, w.id)) return [];
    const stretches = open?.get(w.id);
    if (!stretches?.length) return [w];
    const from = geometry.corners.find((c) => c.id === geometry.walls.find((x) => x.id === w.id)?.from);
    const reversed = from?.x !== w.a.x || from.y !== w.a.y;
    const gaps = stretches
      .map((s) => (reversed ? { from: w.length - s.to, to: w.length - s.from } : s))
      .sort((p, q) => p.from - q.from);
    const at = (s: number): Point => ({
      x: w.a.x + ((w.b.x - w.a.x) * s) / w.length,
      y: w.a.y + ((w.b.y - w.a.y) * s) / w.length,
    });
    const parts: RoomWall[] = [];
    let cursor = 0;
    for (const gap of [...gaps, { from: w.length, to: w.length }]) {
      if (gap.from - cursor >= 1)
        parts.push({ ...w, a: at(cursor), b: at(gap.from), length: gap.from - cursor });
      cursor = Math.max(cursor, gap.to);
    }
    return parts;
  });
}

export function roomPolygon(geometry: RoomGeometry): Point[] {
  return roomWalls(geometry).map((w) => w.a);
}

/** A sensible drop point: the bounding-box centre, or the first corner nudged inwards when that is outside. */
export function roomCentre(geometry: RoomGeometry): Point {
  const polygon = roomPolygon(geometry);
  if (polygon.length === 0) {
    return { x: 0, y: 0 };
  }
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const centre = {
    x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2),
    y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2),
  };
  if (pointInPolygon(centre, polygon)) {
    return centre;
  }
  const [first, second, third] = polygon;
  return {
    x: Math.round((first.x + second.x + third.x) / 3),
    y: Math.round((first.y + second.y + third.y) / 3),
  };
}

/** True when the footprint lies inside the room (touching a wall counts as inside). */
export function insideRoom(f: Footprint, polygon: readonly Point[]): boolean {
  const corners = footprintCorners(f, 2);
  if (!corners.every((c) => pointInPolygon(c, polygon))) {
    return false;
  }
  // In an L-shaped room all four corners can be inside while an edge crosses the notch.
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i];
    const q = corners[(i + 1) % corners.length];
    for (let j = 0; j < polygon.length; j++) {
      if (segmentsIntersect(p, q, polygon[j], polygon[(j + 1) % polygon.length])) {
        return false;
      }
    }
  }
  return true;
}

/** Separating-axis test for two footprints; touching (within 1 mm) is not overlapping. */
export function footprintsOverlap(a: Footprint, b: Footprint): boolean {
  for (const axis of [a.u, a.v, b.u, b.v]) {
    const [aMin, aMax] = project(a, axis);
    const [bMin, bMax] = project(b, axis);
    if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= 1) {
      return false;
    }
  }
  return true;
}

/**
 * Items outside the walls, and pairs that overlap in plan and in height. Rugs under furniture are fine, and so is an
 * item in the room that reaches out where a wall was removed.
 */
export function layoutWarnings(
  scene: SceneDocument,
  geometry: RoomGeometry,
  open?: OpenStretches,
): LayoutWarning[] {
  const polygon = roomPolygon(geometry);
  const standing = standingWalls(geometry, open);
  const throughGap = (f: Footprint): boolean => {
    const corners = footprintCorners(f, 2);
    return (
      pointInPolygon(f.centre, polygon) &&
      !standing.some((w) =>
        corners.some((p, i) => segmentsIntersect(p, corners[(i + 1) % corners.length], w.a, w.b)),
      )
    );
  };
  const prints = scene.items.map((item) => ({ item, f: itemFootprint(item), box: box(itemFootprint(item)) }));
  const warnings: LayoutWarning[] = [];
  for (const { item, f } of prints) {
    if (polygon.length >= 3 && !insideRoom(f, polygon) && !throughGap(f)) {
      warnings.push({ kind: 'outside', itemId: item.id });
    }
  }
  for (let i = 0; i < prints.length; i++) {
    for (let j = i + 1; j < prints.length; j++) {
      const a = prints[i];
      const b = prints[j];
      if (
        isFloorCovering(a.item) ||
        isFloorCovering(b.item) ||
        !boxesOverlap(a.box, b.box) ||
        !heightsOverlap(a.item, b.item) ||
        !footprintsOverlap(a.f, b.f)
      ) {
        continue;
      }
      warnings.push({ kind: 'overlap', itemIds: [a.item.id, b.item.id] });
    }
  }
  return warnings;
}

/** Ids of items with any warning, for highlighting. */
export function warnedItemIds(warnings: readonly LayoutWarning[]): Set<string> {
  return new Set(warnings.flatMap((w) => (w.kind === 'outside' ? [w.itemId] : [...w.itemIds])));
}

/**
 * Where to put a new item: the nearest point to `preferred` (on a `stepMm` grid, searching outwards) where it fits
 * inside the room without overlapping what is already there, by the same rules as {@link layoutWarnings}. Falls
 * back to `preferred` when nothing fits, so the warning then explains the problem.
 */
export function freeSpot(
  scene: SceneDocument,
  geometry: RoomGeometry,
  item: Pick<SceneItem, 'rotationDeg' | 'dimensionsMm'> & { readonly elevationMm: number },
  preferred: Point,
  stepMm = 250,
): Point {
  const polygon = roomPolygon(geometry);
  if (polygon.length < 3) {
    return preferred;
  }
  const probe = (at: Point): SceneItem => ({
    id: '',
    catalogueItemId: '',
    variant: null,
    position: { x: at.x, y: at.y, elevationMm: item.elevationMm },
    rotationDeg: item.rotationDeg,
    dimensionsMm: item.dimensionsMm,
    locked: false,
  });
  const others = scene.items.map((other) => ({ other, f: itemFootprint(other) }));
  const fits = (at: Point): boolean => {
    const candidate = probe(at);
    const f = itemFootprint(candidate);
    if (!insideRoom(f, polygon)) {
      return false;
    }
    return isFloorCovering(candidate)
      ? true
      : others.every(
          ({ other, f: g }) =>
            isFloorCovering(other) || !heightsOverlap(candidate, other) || !footprintsOverlap(f, g),
        );
  };
  const xs = polygon.map((p) => p.x);
  const ys = polygon.map((p) => p.y);
  const rings = Math.ceil(
    Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / stepMm,
  );
  for (let ring = 0; ring <= rings; ring++) {
    // Each ring: the grid points at Chebyshev distance `ring`, nearest (Euclidean) first.
    const points: Point[] = [];
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) === ring) {
          points.push({ x: Math.round(preferred.x + i * stepMm), y: Math.round(preferred.y + j * stepMm) });
        }
      }
    }
    points.sort(
      (a, b) =>
        Math.hypot(a.x - preferred.x, a.y - preferred.y) - Math.hypot(b.x - preferred.x, b.y - preferred.y),
    );
    const found = points.find(fits);
    if (found) {
      return found;
    }
  }
  return preferred;
}

/**
 * Snaps a footprint flat against the nearest wall when one of its faces is nearly parallel to that wall
 * (within {@link WALL_SNAP_ANGLE_DEG}) and close to it (within `distanceMm` past the wall, and within `insideMm` short
 * of it: the same unless given, less while dragging). Then, keeping that rotation, it snaps against a second wall
 * too, so items settle into corners. Null when no wall is close; one that was removed isn't there to snap to.
 */
export function snapToWalls(
  position: Point,
  rotationDeg: number,
  widthMm: number,
  depthMm: number,
  geometry: RoomGeometry,
  distanceMm = WALL_SNAP_DISTANCE_MM,
  insideMm = distanceMm,
  open?: OpenStretches,
): WallSnap | null {
  const walls = standingWalls(geometry, open);
  const first = bestSnap(
    position,
    rotationDeg,
    widthMm,
    depthMm,
    walls,
    distanceMm,
    insideMm,
    WALL_SNAP_ANGLE_DEG,
    null,
  );
  if (!first) {
    return null;
  }
  const second = bestSnap(
    first.centre,
    first.rotation,
    widthMm,
    depthMm,
    walls,
    distanceMm,
    insideMm,
    0.5,
    first.wall.id,
  );
  const centre = second ? second.centre : first.centre;
  return {
    position: { x: Math.round(centre.x), y: Math.round(centre.y) },
    rotationDeg: normaliseDegrees(first.rotation),
    wallIds: second ? [first.wall.id, second.wall.id] : [first.wall.id],
  };
}

/** Distance from the middle of each face to the first wall straight ahead of it; null if none is hit. */
export function wallClearances(
  item: Pick<SceneItem, 'position' | 'rotationDeg' | 'dimensionsMm'>,
  geometry: RoomGeometry,
): Clearances {
  const f = footprint(item.position, item.rotationDeg, item.dimensionsMm.w, item.dimensionsMm.d);
  const walls = roomWalls(geometry);
  const ray = (dir: Point, half: number) => {
    const origin = { x: f.centre.x + dir.x * half, y: f.centre.y + dir.y * half };
    let best: number | null = null;
    for (const w of walls) {
      const t = rayHit(origin, dir, w.a, w.b);
      if (t !== null && (best === null || t < best)) {
        best = t;
      }
    }
    return best === null ? null : Math.round(best);
  };
  const neg = (p: Point): Point => ({ x: -p.x, y: -p.y });
  return {
    back: ray(f.v, f.halfD),
    front: ray(neg(f.v), f.halfD),
    right: ray(f.u, f.halfW),
    left: ray(neg(f.u), f.halfW),
  };
}

/**
 * Distance from the middle of each face to the nearest other item straight ahead of it (the gaps shown while
 * dragging, ADR-126's companion in PLAN 17.5); null where nothing is in the way. Items above or below this one
 * (a wall cabinet over a counter) and floor coverings such as rugs don't count.
 */
export function itemClearances(
  item: Pick<SceneItem, 'id' | 'position' | 'rotationDeg' | 'dimensionsMm'>,
  scene: SceneDocument,
): Clearances {
  const f = footprint(item.position, item.rotationDeg, item.dimensionsMm.w, item.dimensionsMm.d);
  const bottom = item.position.elevationMm;
  const top = bottom + item.dimensionsMm.h;
  const edges = scene.items
    .filter(
      (other) =>
        other.id !== item.id &&
        other.dimensionsMm.h > FLOOR_COVERING_MAX_HEIGHT_MM &&
        other.position.elevationMm < top &&
        other.position.elevationMm + other.dimensionsMm.h > bottom,
    )
    .flatMap((other) => {
      const c = footprintCorners(itemFootprint(other));
      return c.map((a, i) => [a, c[(i + 1) % c.length]] as const);
    });
  const ray = (dir: Point, half: number) => {
    const origin = { x: f.centre.x + dir.x * half, y: f.centre.y + dir.y * half };
    let best: number | null = null;
    for (const [a, b] of edges) {
      const t = rayHit(origin, dir, a, b);
      if (t !== null && t > 0 && (best === null || t < best)) {
        best = t;
      }
    }
    return best === null ? null : Math.round(best);
  };
  const neg = (p: Point): Point => ({ x: -p.x, y: -p.y });
  return {
    back: ray(f.v, f.halfD),
    front: ray(neg(f.v), f.halfD),
    right: ray(f.u, f.halfW),
    left: ray(neg(f.u), f.halfW),
  };
}

interface SnapCandidate {
  readonly centre: Point;
  readonly rotation: number;
  readonly wall: RoomWall;
  readonly gap: number;
  readonly turn: number;
}

function bestSnap(
  position: Point,
  rotationDeg: number,
  widthMm: number,
  depthMm: number,
  walls: readonly RoomWall[],
  distanceMm: number,
  insideMm: number,
  angleDeg: number,
  skipWallId: string | null,
): SnapCandidate | null {
  // Each face's outward normal relative to the item's rotation, and its distance from the centre.
  const faces = [
    { offset: 90, half: depthMm / 2 }, // back
    { offset: 0, half: widthMm / 2 }, // right
    { offset: -90, half: depthMm / 2 }, // front
    { offset: 180, half: widthMm / 2 }, // left
  ];
  let best: SnapCandidate | null = null;
  for (const wall of walls) {
    if (wall.id === skipWallId) {
      continue;
    }
    const wallAngle = Math.atan2(wall.outward.y, wall.outward.x) / RAD;
    // Only walls the item is alongside: its centre projects onto the wall.
    const along =
      ((position.x - wall.a.x) * (wall.b.x - wall.a.x)) / wall.length +
      ((position.y - wall.a.y) * (wall.b.y - wall.a.y)) / wall.length;
    if (along < 0 || along > wall.length) {
      continue;
    }
    for (const face of faces) {
      const turn = wrap(wallAngle - (rotationDeg + face.offset));
      if (Math.abs(turn) > angleDeg) {
        continue;
      }
      // Signed distance of the centre from the wall line (negative inside the room), then of the face.
      const s = (position.x - wall.a.x) * wall.outward.x + (position.y - wall.a.y) * wall.outward.y;
      const gap = -(s + face.half);
      if (gap > insideMm || gap < -distanceMm) {
        continue;
      }
      if (
        !best ||
        Math.abs(gap) < Math.abs(best.gap) ||
        (Math.abs(gap) === Math.abs(best.gap) && Math.abs(turn) < Math.abs(best.turn))
      ) {
        best = {
          centre: { x: position.x + wall.outward.x * gap, y: position.y + wall.outward.y * gap },
          rotation: rotationDeg + turn,
          wall,
          gap,
          turn,
        };
      }
    }
  }
  return best;
}

function project(f: Footprint, axis: Point): [number, number] {
  const c = f.centre.x * axis.x + f.centre.y * axis.y;
  const r =
    f.halfW * Math.abs(f.u.x * axis.x + f.u.y * axis.y) + f.halfD * Math.abs(f.v.x * axis.x + f.v.y * axis.y);
  return [c - r, c + r];
}

interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function box(f: Footprint): Box {
  const [minX, maxX] = project(f, { x: 1, y: 0 });
  const [minY, maxY] = project(f, { x: 0, y: 1 });
  return { minX, minY, maxX, maxY };
}

const boxesOverlap = (a: Box, b: Box): boolean =>
  a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;

const isFloorCovering = (item: SceneItem): boolean =>
  item.position.elevationMm === 0 && item.dimensionsMm.h <= FLOOR_COVERING_MAX_HEIGHT_MM;

function heightsOverlap(a: SceneItem, b: SceneItem): boolean {
  const top = Math.min(a.position.elevationMm + a.dimensionsMm.h, b.position.elevationMm + b.dimensionsMm.h);
  return top - Math.max(a.position.elevationMm, b.position.elevationMm) > 0;
}

/** Degrees wrapped into (-180, 180]. */
function wrap(degrees: number): number {
  const d = ((degrees % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}

/** Distance along a unit ray to segment ab, or null when it misses or points away. */
function rayHit(origin: Point, dir: Point, a: Point, b: Point): number | null {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const denom = dir.x * ey - dir.y * ex;
  if (Math.abs(denom) < 1e-9) {
    return null;
  }
  const ox = a.x - origin.x;
  const oy = a.y - origin.y;
  const t = (ox * ey - oy * ex) / denom;
  const s = (ox * dir.y - oy * dir.x) / denom;
  return t >= -1e-6 && s >= -1e-9 && s <= 1 + 1e-9 ? Math.max(0, t) : null;
}
