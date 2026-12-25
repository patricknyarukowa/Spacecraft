import type { GeometryCorner, RoomGeometry } from '@spacecraft/shared/models';
import { wallFrames, type WallFrame } from './edit';
import { GEOMETRY_LIMITS } from './limits';
import type { Point } from './math';
import { keepWallsOpen } from './open-wall';
import { validateGeometry } from './validate';

// Resizing a room (PLAN section 17.1, ADR-121): drag a whole wall, or type the room's width or length. Both keep
// every wall's angle, keep ids (so photo tags, textures and finishes stay put) and keep doors and windows where they
// are in the room. Callers check the result with validateGeometry(); `tryMoveWall` and `trySetRoomSize` do so.

const L = GEOMETRY_LIMITS;

/** Lines closer to parallel than this (sine of the angle) are treated as parallel. */
const PARALLEL = 1e-6;

/** The room's bounding box in millimetres: width along x (east), length along y (north). */
export interface RoomSize {
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly minX: number;
  readonly minY: number;
}

export function roomSize(geometry: RoomGeometry): RoomSize {
  const xs = geometry.corners.map((c) => c.x);
  const ys = geometry.corners.map((c) => c.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  return { widthMm: Math.max(...xs) - minX, lengthMm: Math.max(...ys) - minY, minX, minY };
}

/**
 * Moves a whole wall `offsetMm` along its outward normal (positive makes the room bigger). Its two corners slide
 * along the neighbouring walls, so every angle is kept: in a right-angled room the corners stay square. Where a
 * neighbour runs straight on (no corner to slide along), that corner moves straight out with the wall.
 */
export function moveWall(geometry: RoomGeometry, wallId: string, offsetMm: number): RoomGeometry {
  const frames = wallFrames(geometry);
  const index = frames.findIndex((f) => f.wall.id === wallId);
  if (index < 0 || offsetMm === 0) {
    return geometry;
  }
  const frame = frames[index];
  const previous = frames[(index - 1 + frames.length) % frames.length];
  const next = frames[(index + 1) % frames.length];
  const shift = { x: frame.nx * offsetMm, y: frame.ny * offsetMm };
  const lineStart = { x: frame.from.x + shift.x, y: frame.from.y + shift.y };
  const along = { x: frame.ux, y: frame.uy };

  const newFrom = intersect(lineStart, along, previous.from, { x: previous.ux, y: previous.uy }) ?? lineStart;
  const newTo =
    intersect(lineStart, along, next.to, { x: next.ux, y: next.uy }) ??
    ({ x: frame.to.x + shift.x, y: frame.to.y + shift.y } as Point);

  const moved = new Map<string, Point>([
    [frame.from.id, newFrom],
    [frame.to.id, newTo],
  ]);
  return withCorners(geometry, moved);
}

/**
 * Sets the room's width (x) or length (y) by moving every corner on the east-most (or north-most) edge. In a
 * right-angled room that moves the walls on that side out or in as a block, so an L keeps its notch.
 */
export function setRoomSize(geometry: RoomGeometry, axis: 'width' | 'length', sizeMm: number): RoomGeometry {
  const size = roomSize(geometry);
  const key = axis === 'width' ? 'x' : 'y';
  const current = axis === 'width' ? size.widthMm : size.lengthMm;
  const delta = Math.round(sizeMm) - current;
  if (delta === 0) {
    return geometry;
  }
  const edge = Math.max(...geometry.corners.map((c) => c[key]));
  const moved = new Map<string, Point>();
  for (const corner of geometry.corners) {
    if (Math.abs(corner[key] - edge) <= 1) {
      moved.set(
        corner.id,
        key === 'x' ? { x: corner.x + delta, y: corner.y } : { x: corner.x, y: corner.y + delta },
      );
    }
  }
  return withCorners(geometry, moved);
}

/**
 * {@link moveWall}, or null when the result would not be a valid room (a wall under 100 mm, crossing walls) or a
 * wall would turn round (dragging a wall past the opposite one turns the room inside out, which still validates).
 */
export function tryMoveWall(geometry: RoomGeometry, wallId: string, offsetMm: number): RoomGeometry | null {
  return acceptable(geometry, moveWall(geometry, wallId, offsetMm));
}

/** {@link setRoomSize}, or null when the result would not be a valid room or a wall would turn round. */
export function trySetRoomSize(
  geometry: RoomGeometry,
  axis: 'width' | 'length',
  sizeMm: number,
): RoomGeometry | null {
  return acceptable(geometry, setRoomSize(geometry, axis, sizeMm));
}

function acceptable(before: RoomGeometry, after: RoomGeometry): RoomGeometry | null {
  if (validateGeometry(after).length > 0) return null;
  const directions = new Map(wallFrames(before).map((f) => [f.wall.id, f]));
  const turned = wallFrames(after).some((a) => {
    const b = directions.get(a.wall.id);
    return !!b && a.ux * b.ux + a.uy * b.uy <= 0;
  });
  return turned ? null : after;
}

/**
 * How far each wall moved straight out of the room between two versions of the same room (positive: outwards).
 * Walls are matched by id; a wall that only got longer or shorter moved 0.
 */
export function wallShifts(before: RoomGeometry, after: RoomGeometry): Map<string, number> {
  const afterById = new Map(wallFrames(after).map((f) => [f.wall.id, f]));
  const shifts = new Map<string, number>();
  for (const b of wallFrames(before)) {
    const a = afterById.get(b.wall.id);
    if (!a) continue;
    const shift = normalShift(b, a);
    if (Math.abs(shift) >= 0.5) shifts.set(b.wall.id, shift);
  }
  return shifts;
}

/** Applies the corner moves, then keeps every opening where it was in the room. */
function withCorners(geometry: RoomGeometry, moved: ReadonlyMap<string, Point>): RoomGeometry {
  const clamp = (v: number): number =>
    Math.max(-L.maxCoordinateMm, Math.min(L.maxCoordinateMm, Math.round(v)));
  const corners: GeometryCorner[] = geometry.corners.map((c) => {
    const to = moved.get(c.id);
    return to ? { ...c, x: clamp(to.x), y: clamp(to.y) } : c;
  });
  const next: RoomGeometry = { ...geometry, corners };
  return keepWallsOpen(geometry, { ...next, openings: reanchorOpenings(geometry, next) });
}

/**
 * Openings keep their place in the room: each one's start point moves with its wall's sideways shift only, then is
 * measured again from the wall's (possibly moved) start, and kept within the wall. A wall that got shorter than an
 * opening shrinks it to fit.
 */
function reanchorOpenings(before: RoomGeometry, after: RoomGeometry): RoomGeometry['openings'] {
  const beforeFrames = new Map(wallFrames(before).map((f) => [f.wall.id, f]));
  const afterFrames = new Map(wallFrames(after).map((f) => [f.wall.id, f]));
  return after.openings.map((opening) => {
    const b = beforeFrames.get(opening.wallId);
    const a = afterFrames.get(opening.wallId);
    if (!b || !a) return opening;
    const shift = normalShift(b, a);
    const anchor = {
      x: b.from.x + b.ux * opening.offsetMm + b.nx * shift,
      y: b.from.y + b.uy * opening.offsetMm + b.ny * shift,
    };
    const length = Math.floor(a.length);
    const widthMm = Math.min(opening.widthMm, length);
    const offset = Math.round((anchor.x - a.from.x) * a.ux + (anchor.y - a.from.y) * a.uy);
    const offsetMm = Math.max(0, Math.min(length - widthMm, offset));
    return offsetMm === opening.offsetMm && widthMm === opening.widthMm
      ? opening
      : { ...opening, offsetMm, widthMm };
  });
}

/** The average of the wall's two corner moves, along its outward normal. */
function normalShift(b: WallFrame, a: WallFrame): number {
  const dFrom = (a.from.x - b.from.x) * b.nx + (a.from.y - b.from.y) * b.ny;
  const dTo = (a.to.x - b.to.x) * b.nx + (a.to.y - b.to.y) * b.ny;
  return (dFrom + dTo) / 2;
}

/** Where line p + t·d meets line q + s·e, or null when they are parallel. */
function intersect(p: Point, d: Point, q: Point, e: Point): Point | null {
  const denom = d.x * e.y - d.y * e.x;
  if (Math.abs(denom) < PARALLEL) return null;
  const t = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / denom;
  return { x: p.x + d.x * t, y: p.y + d.y * t };
}
