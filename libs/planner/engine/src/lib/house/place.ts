import type { GeometryOpening } from '@spacecraft/shared/models';
import { wallFrames } from '../geometry/edit';
import { type Point, pointInPolygon, segmentsIntersect, signedArea2 } from '../geometry/math';
import { roomPolygon } from '../scene/layout';
import { HOUSE_LIMITS, type HouseRoom, type QuarterTurn } from './types';

/** Placing rooms in the house (PLAN section 20.2, ADR-142): transforms, outlines, overlaps, auto-layout, snapping. */

export function rotatePoint(p: Point, deg: number): Point {
  switch (((deg % 360) + 360) % 360) {
    case 90:
      return { x: -p.y, y: p.x };
    case 180:
      return { x: -p.x, y: -p.y };
    case 270:
      return { x: p.y, y: -p.x };
    case 0:
      return { x: p.x, y: p.y };
    default: {
      const r = (deg * Math.PI) / 180;
      return { x: p.x * Math.cos(r) - p.y * Math.sin(r), y: p.x * Math.sin(r) + p.y * Math.cos(r) };
    }
  }
}

/** A room-local point in the house. */
export function toHouse(room: Pick<HouseRoom, 'x' | 'y' | 'rotationDeg'>, p: Point): Point {
  const r = rotatePoint(p, room.rotationDeg);
  return { x: r.x + room.x, y: r.y + room.y };
}

/** A house point in the room's own coordinates. */
export function toRoom(room: Pick<HouseRoom, 'x' | 'y' | 'rotationDeg'>, p: Point): Point {
  return rotatePoint({ x: p.x - room.x, y: p.y - room.y }, -room.rotationDeg);
}

/** The server stores the plan's top-left frame, y down (ADR-139). */
export const fromPlanPosition = (planXMm: number, planYMm: number): Point => ({
  x: planXMm,
  y: -planYMm || 0,
});
export const toPlanPosition = (p: Point): { planXMm: number; planYMm: number } => ({
  planXMm: Math.round(p.x),
  planYMm: Math.round(-p.y) || 0,
});

export function normaliseTurn(deg: number): QuarterTurn {
  const d = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return d as QuarterTurn;
}

/** The room's floor outline in the house, anticlockwise. */
export function placedPolygon(room: HouseRoom): Point[] {
  return roomPolygon(room.geometry).map((p) => toHouse(room, p));
}

/** A room wall in the house: its inside face from a to b, the unit direction, the outward normal and its openings. */
export interface PlacedWall {
  readonly roomId: string;
  readonly wallId: string;
  readonly a: Point;
  readonly b: Point;
  readonly u: Point;
  readonly n: Point;
  readonly length: number;
  readonly thicknessMm: number;
  readonly ceilingMm: number;
  /** Openings on this wall, their offsets measured from a (the wall's `from` corner). */
  readonly openings: readonly GeometryOpening[];
}

export function placedWalls(room: HouseRoom): PlacedWall[] {
  return wallFrames(room.geometry).map((f) => ({
    roomId: room.id,
    wallId: f.wall.id,
    a: toHouse(room, f.from),
    b: toHouse(room, f.to),
    u: rotatePoint({ x: f.ux, y: f.uy }, room.rotationDeg),
    n: rotatePoint({ x: f.nx, y: f.ny }, room.rotationDeg),
    length: f.length,
    thicknessMm: f.wall.thicknessMm,
    ceilingMm: room.geometry.ceilingHeightMm,
    openings: room.geometry.openings.filter((o) => o.wallId === f.wall.id),
  }));
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export function boundsOf(points: readonly Point[]): Bounds {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * The polygon moved out by `distanceMm` along each edge's normal (in, when negative), with mitred corners. Works for
 * any simple polygon whose corners aren't sharper than about 30 degrees, which room validation already ensures.
 */
export function offsetPolygon(points: readonly Point[], distanceMm: number): Point[] {
  const ccw = signedArea2(points) > 0 ? points : [...points].reverse();
  const n = ccw.length;
  const lines = ccw.map((a, i) => {
    const b = ccw[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const normal = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
    return {
      p: { x: a.x + normal.x * distanceMm, y: a.y + normal.y * distanceMm },
      d: { x: (b.x - a.x) / len, y: (b.y - a.y) / len },
      normal,
    };
  });
  return ccw.map((corner, i) => {
    const prev = lines[(i - 1 + n) % n];
    const next = lines[i];
    const denom = prev.d.x * next.d.y - prev.d.y * next.d.x;
    if (Math.abs(denom) < 1e-9) {
      return { x: corner.x + next.normal.x * distanceMm, y: corner.y + next.normal.y * distanceMm };
    }
    const t = ((next.p.x - prev.p.x) * next.d.y - (next.p.y - prev.p.y) * next.d.x) / denom;
    return { x: prev.p.x + prev.d.x * t, y: prev.p.y + prev.d.y * t };
  });
}

/** True when two outlines overlap by more than the tolerance; touching, or sharing a wall line, is fine. */
export function polygonsOverlap(a: readonly Point[], b: readonly Point[], toleranceMm: number): boolean {
  const pa = offsetPolygon(a, -toleranceMm);
  const pb = offsetPolygon(b, -toleranceMm);
  for (let i = 0; i < pa.length; i++) {
    for (let j = 0; j < pb.length; j++) {
      if (segmentsIntersect(pa[i], pa[(i + 1) % pa.length], pb[j], pb[(j + 1) % pb.length])) {
        return true;
      }
    }
  }
  return pa.some((p) => pointInPolygon(p, pb)) || pb.some((p) => pointInPolygon(p, pa));
}

/** The ids of rooms on the same floor as `room` that it overlaps. */
export function overlappingRooms(room: HouseRoom, others: readonly HouseRoom[]): string[] {
  const outline = placedPolygon(room);
  return others
    .filter((o) => o.id !== room.id && o.floorLevel === room.floorLevel)
    .filter((o) => polygonsOverlap(outline, placedPolygon(o), HOUSE_LIMITS.overlapToleranceMm))
    .map((o) => o.id);
}

/** The room whose floor contains the point, on that level. */
export function roomAt(rooms: readonly HouseRoom[], level: number, p: Point): HouseRoom | undefined {
  return rooms.find((r) => r.floorLevel === level && pointInPolygon(p, placedPolygon(r)));
}

/**
 * Rooms with no position yet (made before Phase 14, from scratch or with the wizard) are laid out left to right on
 * their floor, after any placed rooms, `autoLayoutGapMm` apart and lined up along the bottom. Placed rooms keep theirs.
 */
export function autoLayout(rooms: readonly HouseRoom[], placedIds: ReadonlySet<string>): HouseRoom[] {
  const cursorByLevel = new Map<number, { x: number; y: number }>();
  for (const level of new Set(rooms.map((r) => r.floorLevel))) {
    const placed = rooms.filter((r) => r.floorLevel === level && placedIds.has(r.id));
    if (placed.length === 0) {
      cursorByLevel.set(level, { x: 0, y: 0 });
    } else {
      const b = boundsOf(placed.flatMap((r) => offsetPolygon(placedPolygon(r), maxThickness(r))));
      cursorByLevel.set(level, { x: b.maxX + HOUSE_LIMITS.autoLayoutGapMm, y: b.minY });
    }
  }
  return rooms.map((room) => {
    if (placedIds.has(room.id)) {
      return room;
    }
    const cursor = cursorByLevel.get(room.floorLevel) ?? { x: 0, y: 0 };
    const local = boundsOf(offsetPolygon(roomPolygon(room.geometry), maxThickness(room)));
    const placed: HouseRoom = {
      ...room,
      rotationDeg: 0,
      x: Math.round(cursor.x - local.minX),
      y: Math.round(cursor.y - local.minY),
    };
    cursorByLevel.set(room.floorLevel, {
      x: cursor.x + (local.maxX - local.minX) + HOUSE_LIMITS.autoLayoutGapMm,
      y: cursor.y,
    });
    return placed;
  });
}

function maxThickness(room: HouseRoom): number {
  return Math.max(0, ...room.geometry.walls.map((w) => w.thicknessMm));
}

const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });

/** Walls facing each other: opposite directions to within about two degrees. */
export const facing = (a: PlacedWall, b: PlacedWall): boolean =>
  dot(a.u, b.u) < -Math.cos((2 * Math.PI) / 180);

/** How far along `wall` (from its a) the house point lies. */
export const along = (wall: PlacedWall, p: Point): number => dot(sub(p, wall.a), wall.u);

/** The gap from `wall`'s inside face to `other`'s inside face, measured along `wall`'s outward normal. */
export const gapBetween = (wall: PlacedWall, other: PlacedWall): number => dot(sub(other.a, wall.a), wall.n);

/** The stretch of `wall` (distances from its a) that `other` runs alongside, or null. */
export function overlapAlong(wall: PlacedWall, other: PlacedWall): readonly [number, number] | null {
  const s0 = along(wall, other.a);
  const s1 = along(wall, other.b);
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.min(wall.length, Math.max(s0, s1));
  return hi - lo >= HOUSE_LIMITS.minSharedMm ? [lo, hi] : null;
}

export interface RoomSnap {
  readonly x: number;
  readonly y: number;
  /** The walls it snapped against, for guides: [moving room's wall id, other room id, other wall id]. */
  readonly against: readonly (readonly [string, string, string])[];
}

/**
 * Snaps a room being moved (already at its raw position) against the outside of the walls of other rooms on its
 * floor, so the two walls become one: the gap between their inside faces is the thicker wall (ADR-142). Then lines
 * the wall ends up when they are close. Returns the raw position when nothing is near.
 */
export function snapRoom(moving: HouseRoom, others: readonly HouseRoom[]): RoomSnap {
  const near = others.filter((o) => o.id !== moving.id && o.floorLevel === moving.floorLevel);
  const otherWalls = near.flatMap(placedWalls);
  let best: {
    shift: Point;
    size: number;
    against: [string, string, string];
    wall: PlacedWall;
    other: PlacedWall;
  } | null = null;
  for (const wall of placedWalls(moving)) {
    for (const other of otherWalls) {
      if (!facing(wall, other) || !overlapAlong(wall, other)) {
        continue;
      }
      const wanted = Math.max(wall.thicknessMm, other.thicknessMm);
      const delta = gapBetween(wall, other) - wanted;
      if (Math.abs(delta) > HOUSE_LIMITS.roomSnapMm || (best && Math.abs(delta) >= best.size)) {
        continue;
      }
      best = {
        shift: { x: wall.n.x * delta, y: wall.n.y * delta },
        size: Math.abs(delta),
        against: [wall.wallId, other.roomId, other.wallId],
        wall,
        other,
      };
    }
  }
  if (!best) {
    return { x: moving.x, y: moving.y, against: [] };
  }
  // Line up the nearest pair of wall ends, along the wall.
  const { wall, other } = best;
  let slide = 0;
  let slideSize: number = HOUSE_LIMITS.roomAlignMm;
  for (const end of [0, wall.length]) {
    for (const otherEnd of [along(wall, other.a), along(wall, other.b)]) {
      const d = otherEnd - end;
      if (Math.abs(d) < slideSize) {
        slide = d;
        slideSize = Math.abs(d);
      }
    }
  }
  return {
    x: Math.round(moving.x + best.shift.x + wall.u.x * slide),
    y: Math.round(moving.y + best.shift.y + wall.u.y * slide),
    against: [best.against],
  };
}
