import { type Point, pointInPolygon, segmentsIntersect } from '../geometry/math';
import { footprint, insideRoom } from '../scene/layout';
import { floorElevations } from './floors';
import { placedPolygon, placedWalls } from './place';
import { holesIn, stairPlan } from './stairs';
import { HOUSE_LIMITS, type HouseLayout, type HouseRoom } from './types';

/**
 * Where the walkthrough can stand in a house (PLAN section 20.5): on a room's floor, in a doorway between rooms, or on
 * a stair's treads, never in a stair's hole or under a stair. The walker is a square of {@link WALKER_MM}; a room's
 * walls stop it, and only a door or doorway lets it through a wall.
 */

/** The walker's footprint, as in the room planner's walkthrough. */
export const WALKER_MM = 400;

/** The highest step the walker climbs without a stair: a riser at most (STAIR_RULES.maxRiserMm), plus a little. */
export const MAX_STEP_MM = 300;

/** Somewhere the walker could stand, and the height of the ground there above the ground floor. */
export interface Ground {
  readonly level: number;
  readonly heightMm: number;
}

export interface WalkArea {
  readonly rooms: readonly HouseRoom[];
  readonly layout: HouseLayout;
}

interface Doorway {
  readonly level: number;
  readonly polygon: Point[];
}

/** What {@link groundsAt} needs, worked out once per house. */
export interface WalkMap {
  readonly elevations: ReadonlyMap<number, number>;
  readonly rooms: ReadonlyArray<{ readonly level: number; readonly polygon: Point[] }>;
  readonly doorways: readonly Doorway[];
  readonly holes: ReadonlyArray<{ readonly level: number; readonly polygon: Point[] }>;
  readonly stairs: ReadonlyArray<{
    readonly level: number;
    readonly footprint: Point[];
    readonly treads: ReadonlyArray<{ readonly outline: Point[]; readonly topMm: number }>;
    /** The railings round its hole, at the height of the floor above. */
    readonly railings: ReadonlyArray<readonly [Point, Point]>;
    readonly railingHeightMm: number;
  }>;
}

export function walkMap(area: WalkArea): WalkMap {
  const { rooms, layout } = area;
  const doorways: Doorway[] = [];
  const reach = WALKER_MM / 2 + HOUSE_LIMITS.joinToleranceMm;
  for (const room of rooms) {
    for (const wall of placedWalls(room)) {
      for (const o of wall.openings) {
        if (o.type !== 'door' && o.type !== 'passage') continue;
        // Across the wall (and any gap to the room beyond) and far enough into both rooms for the walker to pass.
        const s0 = o.offsetMm + 50;
        const s1 = o.offsetMm + o.widthMm - 50;
        if (s1 <= s0) continue;
        const d0 = -reach;
        const d1 = 2 * wall.thicknessMm + reach;
        const at = (s: number, d: number): Point => ({
          x: wall.a.x + wall.u.x * s + wall.n.x * d,
          y: wall.a.y + wall.u.y * s + wall.n.y * d,
        });
        doorways.push({ level: room.floorLevel, polygon: [at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)] });
      }
    }
  }
  const levels = layout.floors.map((f) => f.level);
  return {
    elevations: floorElevations(layout.floors),
    rooms: rooms.map((r) => ({ level: r.floorLevel, polygon: placedPolygon(r) })),
    doorways,
    holes: levels.flatMap((level) =>
      holesIn(level, layout.floors, layout.stairs).map((polygon) => ({ level, polygon })),
    ),
    stairs: layout.stairs.flatMap((s) => {
      const floor = layout.floors.find((f) => f.level === s.level);
      if (!floor) return [];
      const plan = stairPlan(s, floor.heightMm);
      const base = floorElevations(layout.floors).get(s.level) ?? 0;
      return [
        {
          level: s.level,
          footprint: plan.footprint,
          treads: plan.treads,
          railings: plan.railings,
          railingHeightMm: base + floor.heightMm,
        },
      ];
    }),
  };
}

/**
 * Every place the walker could stand at `p` (house mm, its centre): one per floor at most. On a stair's footprint the
 * tread under the centre counts, not the floor beneath it.
 */
export function groundsAt(map: WalkMap, p: Point): Ground[] {
  const grounds: Ground[] = [];
  const walker = footprint(p, 0, WALKER_MM, WALKER_MM);
  for (const [level, elevation] of map.elevations) {
    const stairs = map.stairs.filter((s) => s.level === level && pointInPolygon(p, s.footprint));
    if (stairs.length) {
      for (const stair of stairs) {
        const tread = stair.treads.find((t) => pointInPolygon(p, t.outline));
        if (tread) grounds.push({ level, heightMm: elevation + tread.topMm });
      }
      continue;
    }
    if (map.holes.some((h) => h.level === level && pointInPolygon(p, h.polygon))) continue;
    const inRoom = map.rooms.some((r) => r.level === level && insideRoom(walker, r.polygon));
    const inDoorway = map.doorways.some((d) => d.level === level && pointInPolygon(p, d.polygon));
    if (inRoom || inDoorway) grounds.push({ level, heightMm: elevation });
  }
  return grounds;
}

/**
 * Where a walker standing at `from`, `fromHeightMm` up, ends up after stepping to `p`: the ground within a step of
 * where it is, the nearest if there are several; null when there's none (a wall, a stair's side, a hole) or a railing
 * round a stair's hole is in the way.
 */
export function stepTo(map: WalkMap, from: Point, p: Point, fromHeightMm: number): Ground | null {
  for (const stair of map.stairs) {
    if (Math.abs(fromHeightMm - stair.railingHeightMm) > 2 * MAX_STEP_MM) continue;
    if (stair.railings.some(([a, b]) => segmentsIntersect(from, p, a, b))) return null;
  }
  let best: Ground | null = null;
  for (const g of groundsAt(map, p)) {
    const rise = Math.abs(g.heightMm - fromHeightMm);
    if (rise <= MAX_STEP_MM && (!best || rise < Math.abs(best.heightMm - fromHeightMm))) best = g;
  }
  return best;
}
