import type { SceneDocument } from '@spacecraft/shared/models';
import { interiorWallOutline } from '../geometry/build';
import { area, distance, type Point, pointInPolygon, segmentsIntersect } from '../geometry/math';
import type { HouseDocument } from '../house/document';
import { wallPieces } from '../house/join';
import type { HouseRoom } from '../house/types';
import {
  FLOOR_COVERING_MAX_HEIGHT_MM,
  footprintCorners,
  itemFootprint,
  roomCentre,
  roomPolygon,
} from '../scene/layout';

/** How many rooms an export shows inside unless the user picks others. */
export const STANDOUT_ROOMS = 4;

/**
 * The rooms worth showing first (PLAN section 27): the most furnished, then the largest. Four square metres count as
 * much as one piece of furniture, so an empty hall doesn't beat a finished bedroom.
 */
export function standoutRooms(doc: HouseDocument, count = STANDOUT_ROOMS): HouseRoom[] {
  const score = (room: HouseRoom) =>
    (doc.scenes[room.id]?.items.length ?? 0) + area(room.geometry.corners) / 4_000_000;
  return doc.rooms
    .map((room, order) => ({ room, order, score: score(room) }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, count)
    .map((r) => r.room);
}

/** Where to stand in a room, and what to look at, in the room's own millimetres. */
export interface RoomViewpoint {
  readonly eye: Point;
  readonly target: Point;
}

/** How far a camera stands from both walls of its corner. */
const CORNER_MM = 350;
/** Furniture this tall next to the camera fills the picture. */
const TALL_MM = 1100;
/** Half of what the camera sees from side to side. */
const HALF_VIEW = Math.cos((40 * Math.PI) / 180);

/**
 * The corner of a room its picture is taken from: one with a long view across the room, the most furniture in front of
 * it, nothing tall beside the camera and no inside wall in the way.
 */
export function roomViewpoint(room: HouseRoom, scene: SceneDocument | undefined): RoomViewpoint {
  const polygon = roomPolygon(room.geometry);
  const items = (scene?.items ?? []).filter((i) => i.dimensionsMm.h > FLOOR_COVERING_MAX_HEIGHT_MM);
  const middle = roomCentre(room.geometry);
  const walls = (room.geometry.interiorWalls ?? []).map(interiorWallOutline);
  let best: { view: RoomViewpoint; score: number } | null = null;
  polygon.forEach((corner, i) => {
    const eye = intoRoom(polygon, i);
    if (!eye || !pointInPolygon(eye, polygon)) return;
    const reach = distance(eye, middle);
    if (reach < 1) return;
    const look = { x: (middle.x - eye.x) / reach, y: (middle.y - eye.y) / reach };
    let score = distance(corner, middle) / 1000;
    for (const item of items) {
      const to = { x: item.position.x - eye.x, y: item.position.y - eye.y };
      const d = Math.hypot(to.x, to.y) || 1;
      if ((to.x * look.x + to.y * look.y) / d > HALF_VIEW) {
        score += 1;
        // Something tall and near hides the room behind it, by how wide it looks from here.
        const looks = Math.max(item.dimensionsMm.w, item.dimensionsMm.d) / d;
        if (item.dimensionsMm.h >= TALL_MM) score -= Math.min(8, looks * 5);
      }
      const near = footprintCorners(itemFootprint(item));
      const over = pointInPolygon(eye, near) || near.some((p) => distance(p, eye) < 450);
      if (over) score -= item.dimensionsMm.h >= TALL_MM ? 8 : 1;
    }
    for (const wall of walls) {
      if (wall.some((p, j) => segmentsIntersect(eye, middle, p, wall[(j + 1) % wall.length]))) score -= 6;
    }
    if (!best || score > best.score) best = { view: { eye, target: middle }, score };
  });
  return (best as { view: RoomViewpoint } | null)?.view ?? { eye: polygon[0], target: middle };
}

/** A point off a corner by the same distance from both of its walls; null at a corner that points into the room. */
function intoRoom(polygon: readonly Point[], i: number): Point | null {
  const c = polygon[i];
  const unit = (p: Point): Point => {
    const d = distance(p, c) || 1;
    return { x: (p.x - c.x) / d, y: (p.y - c.y) / d };
  };
  const a = unit(polygon[(i + polygon.length - 1) % polygon.length]);
  const b = unit(polygon[(i + 1) % polygon.length]);
  const sine = Math.abs(a.x * b.y - a.y * b.x);
  if (sine < 0.3) return null;
  const far = CORNER_MM / sine;
  return { x: c.x + (a.x + b.x) * far, y: c.y + (a.y + b.y) * far };
}

/**
 * The way the front of the house faces, in the house (y north): the side with an outside door on the ground floor, a
 * front door before a sliding or garage one. South when there is none.
 */
export function frontDirection(doc: HouseDocument): Point {
  const doors = wallPieces(doc.rooms.filter((r) => r.floorLevel === 0))
    .filter((p) => p.kind === 'outside' && !p.open)
    .flatMap((p) => p.openings.filter((o) => o.type === 'door').map((o) => ({ n: p.n, style: o.style })));
  const front = doors.find((d) => d.style !== 'sliding' && d.style !== 'garage') ?? doors[0];
  return front?.n ?? { x: 0, y: -1 };
}
