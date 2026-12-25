import {
  distance,
  type HouseRoom,
  placedPolygon,
  type Point,
  pointInPolygon,
  snapDrawPoint,
  toHouse,
  toRoom,
} from '@spacecraft/planner/engine';

/**
 * Walls drawn inside a room of the house (PLAN section 24.2, ADR-158). They are the room's own interior walls
 * (ADR-130), so a drawn wall belongs to one room: these find which, and keep both ends in it.
 */

/** How far past a wall's inside face an end may be from rounding, in mm. */
const EDGE_MM = 2;

function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const k = Math.max(0, Math.min(1, t));
  return distance(p, { x: a.x + dx * k, y: a.y + dy * k });
}

function within(polygon: readonly Point[], p: Point): boolean {
  return (
    pointInPolygon(p, polygon) ||
    polygon.some((a, i) => toSegment(p, a, polygon[(i + 1) % polygon.length]) <= EDGE_MM)
  );
}

/** Whether the whole line from `a` to `b` (house mm) lies in the room or along its walls. */
export function lineInRoom(room: HouseRoom, a: Point, b: Point): boolean {
  const polygon = placedPolygon(room);
  const steps = Math.max(1, Math.ceil(distance(a, b) / 100));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    if (!within(polygon, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) return false;
  }
  return true;
}

/**
 * The room a wall belongs to. A first point is in the room under it. After that it is the room the line sets off
 * into, as a start on a shared wall lies on the edge of two.
 */
export function roomForWall(rooms: readonly HouseRoom[], from: Point | null, p: Point): HouseRoom | null {
  const inside = (q: Point) => rooms.find((r) => pointInPolygon(q, placedPolygon(r)));
  if (!from) return inside(p) ?? rooms.find((r) => within(placedPolygon(r), p)) ?? null;
  const length = distance(from, p) || 1;
  const step = Math.min(100, length / 2) / length;
  const off = { x: from.x + (p.x - from.x) * step, y: from.y + (p.y - from.y) * step };
  return inside(off) ?? rooms.find((r) => within(placedPolygon(r), off)) ?? null;
}

/** A drawing point in house mm, caught by its room's corners, walls, 15 degree steps or the 10 mm grid. */
export function snapWallPoint(
  rooms: readonly HouseRoom[],
  from: Point | null,
  p: Point,
  toleranceMm: number,
  free = false,
): Point {
  const room = roomForWall(rooms, from, p);
  if (!room) return { x: Math.round(p.x / 10) * 10, y: Math.round(p.y / 10) * 10 };
  const { point } = snapDrawPoint(
    room.geometry,
    toRoom(room, p),
    from ? toRoom(room, from) : null,
    toleranceMm,
    free,
  );
  return toHouse(room, point);
}
