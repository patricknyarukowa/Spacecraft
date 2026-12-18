import { type Point, pointInPolygon, segmentsIntersect } from '../geometry/math';
import { footprint, footprintCorners, insideRoom } from '../scene/layout';
import { floorElevations } from './floors';
import { poolOutline } from './garden';
import { groundGrid, type GroundGrid, heightAt, slopeAt } from './ground';
import { lineLength, pointAlong } from './outline';
import { offsetPolygon, placedPolygon, placedWalls } from './place';
import { housePad } from './plot';
import { holesIn, stairPlan } from './stairs';
import { HOUSE_LIMITS, type HouseGarden, type HouseLayout, type HouseRoom } from './types';

/**
 * Where the walkthrough can stand in a house (PLAN section 20.5): on a room's floor, in a doorway between rooms, or on
 * a stair's treads, never in a stair's hole or under a stair. The walker is a square of {@link WALKER_MM}; a room's
 * walls stop it, and only a door or doorway lets it through a wall.
 */

/** The walker's footprint, as in the room planner's walkthrough. */
export const WALKER_MM = 400;

/** The highest step the walker climbs without a stair: a riser at most (STAIR_RULES.maxRiserMm), plus a little. */
export const MAX_STEP_MM = 300;

/** Outdoors (PLAN section 21.7): the highest step up or down, and no slope steeper than 45 degrees. */
export const MAX_OUTDOOR_STEP_MM = 200;

/** Somewhere the walker could stand, and the height of the ground there above the ground floor. */
export interface Ground {
  readonly level: number;
  readonly heightMm: number;
  /** On the plot, outside the house. */
  readonly outdoors?: boolean;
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
  /** The plot, when the house has one: null keeps the walker indoors (as before Phase 15). */
  readonly outdoors: OutdoorWalk | null;
}

/** Where the walker can go outside (PLAN section 21.7). */
export interface OutdoorWalk {
  readonly plot: readonly Point[];
  readonly grid: GroundGrid;
  readonly pad: readonly (readonly Point[])[];
  /** Ground-floor rooms to the outside of their walls: the walker only comes in through a doorway. */
  readonly buildings: readonly (readonly Point[])[];
  /** Fences, walls and hedges, with the gates left open. */
  readonly barriers: ReadonlyArray<readonly [Point, Point]>;
  readonly water: readonly (readonly Point[])[];
  /** Raised decks: their outline and the height of their boards. */
  readonly decks: ReadonlyArray<{ readonly outline: readonly Point[]; readonly heightMm: number }>;
}

export function walkMap(area: WalkArea, garden: HouseGarden | null = null): WalkMap {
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
    outdoors: outdoorWalk(rooms, layout, garden),
  };
}

function outdoorWalk(
  rooms: readonly HouseRoom[],
  layout: HouseLayout,
  garden: HouseGarden | null,
): OutdoorWalk | null {
  const plot = layout.plot;
  if (!plot || plot.outline.length < 3) return null;
  const pad = housePad(rooms);
  const ground = rooms.filter((r) => r.floorLevel === 0);
  return {
    plot: plot.outline,
    grid: groundGrid(plot, pad),
    pad,
    buildings: ground.map((r) =>
      offsetPolygon(placedPolygon(r), Math.max(0, ...r.geometry.walls.map((w) => w.thicknessMm))),
    ),
    barriers: (garden?.fences ?? []).flatMap((f) =>
      openStretches(
        f.points,
        f.gates.map((g) => [g.atMm - g.widthMm / 2, g.atMm + g.widthMm / 2] as const),
      ),
    ),
    water: (garden?.pools ?? []).map(poolOutline),
    decks: (garden?.surfaces ?? [])
      .filter((s) => s.material === 'decking' && s.raisedMm > 0)
      .map((s) => ({ outline: s.outline, heightMm: s.raisedMm })),
  };
}

/** The pieces of a line that aren't in any of the `gaps` (distances along it), as segments. */
export function openStretches(
  points: readonly Point[],
  gaps: ReadonlyArray<readonly [number, number]>,
): Array<readonly [Point, Point]> {
  const total = lineLength(points);
  const sorted = [...gaps].sort((a, b) => a[0] - b[0]);
  const open: Array<[number, number]> = [];
  let from = 0;
  for (const [a, b] of sorted) {
    if (a > from) open.push([from, Math.min(a, total)]);
    from = Math.max(from, b);
  }
  if (from < total) open.push([from, total]);
  // Each open stretch, split at the line's corners.
  const corners: number[] = [0];
  for (let i = 1; i < points.length; i++) {
    corners.push(corners[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const pieces: Array<readonly [Point, Point]> = [];
  for (const [a, b] of open) {
    if (b - a < 1) continue;
    const cuts = [a, ...corners.filter((c) => c > a && c < b), b];
    for (let i = 1; i < cuts.length; i++) {
      pieces.push([pointAlong(points, cuts[i - 1]).point, pointAlong(points, cuts[i]).point]);
    }
  }
  return pieces;
}

/** The plot's ground under the walker at `p`, or null where it can't stand outside. */
function outdoorGround(out: OutdoorWalk, p: Point, walker: readonly Point[]): Ground | null {
  if (!walker.every((c) => pointInPolygon(c, out.plot))) return null;
  if (out.water.some((w) => pointInPolygon(p, w) || walker.some((c) => pointInPolygon(c, w)))) return null;
  for (const b of out.buildings) {
    if (pointInPolygon(p, b) || walker.some((c) => pointInPolygon(c, b))) return null;
    // A wall thinner than the walker can pass between its corners.
    for (let i = 0; i < b.length; i++) {
      const a = b[i];
      const c = b[(i + 1) % b.length];
      for (let k = 0; k < walker.length; k++) {
        if (segmentsIntersect(a, c, walker[k], walker[(k + 1) % walker.length])) return null;
      }
    }
  }
  const deck = out.decks.find((d) => pointInPolygon(p, d.outline));
  if (deck) return { level: 0, heightMm: deck.heightMm, outdoors: true };
  // Ground steeper than 45 degrees can't be walked on (the bank where a slope meets the house's level pad, a cliff).
  if (slopeAt(out.grid, p, out.pad) > 1) return null;
  return { level: 0, heightMm: heightAt(out.grid, p, out.pad), outdoors: true };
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
    if (inRoom || inDoorway) {
      grounds.push({ level, heightMm: elevation });
    } else if (level === 0 && map.outdoors) {
      const outside = outdoorGround(map.outdoors, p, footprintCorners(walker));
      if (outside) grounds.push(outside);
    }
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
  const out = map.outdoors;
  if (
    out &&
    Math.abs(fromHeightMm) < 50_000 &&
    out.barriers.some(([a, b]) => segmentsIntersect(from, p, a, b))
  ) {
    return null;
  }
  let best: Ground | null = null;
  for (const g of groundsAt(map, p)) {
    const rise = Math.abs(g.heightMm - fromHeightMm);
    // Outside, steps are smaller: a kerb or a low deck, not a high deck's edge.
    const fits = rise <= (g.outdoors ? MAX_OUTDOOR_STEP_MM : MAX_STEP_MM);
    if (fits && (!best || rise < Math.abs(best.heightMm - fromHeightMm))) best = g;
  }
  return best;
}
