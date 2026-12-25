import { type Point, pointInPolygon, segmentsIntersect } from '../geometry/math';
import type { SceneDocument } from '@spacecraft/shared/models';
import { footprintCorners, itemFootprint } from '../scene/layout';
import { offsetPolygon, placedPolygon, rotatePoint, toHouse } from './place';
import { HOUSE_LIMITS, type HouseFloor, type HouseRoom, type HouseStair } from './types';

/**
 * Stairs (PLAN section 20.5, ADR-143). A stair climbs from its floor to the one above; its steps follow from that
 * floor's height. Everything here is worked out from the stored stair, so the hole in the floor above and its railing
 * are never stored.
 *
 * Local frame: the stair's bounding box is centred on (0, 0) and the first flight climbs towards +y. The house frame
 * turns that by `rotationDeg` anticlockwise about (x, y).
 */

export const STAIR_RULES = {
  minRiserMm: 150,
  maxRiserMm: 220,
  /** Risers are kept at or under this where the height allows. */
  targetRiserMm: 190,
  minGoingMm: 220,
  maxGoingMm: 300,
  /** 2 risers plus a going: the comfortable stride range. */
  minStrideMm: 550,
  maxStrideMm: 700,
  targetStrideMm: 630,
  /** Clear height above any tread, so the hole in the floor above is long enough. */
  headroomMm: 2000,
  /** The gap between a U stair's two flights. */
  wellMm: 100,
  /** A spiral's centre column. */
  spiralColumnMm: 200,
  /** Each spiral tread turns this far. */
  spiralTreadDeg: 30,
  railingHeightMm: 900,
} as const;

export interface StepRule {
  /** Risers from floor to floor; the last lands on the floor above. */
  readonly risers: number;
  readonly riserMm: number;
  readonly goingMm: number;
}

/** Risers of at most the target height, and a going that keeps the stride comfortable. */
export function stepRule(heightMm: number): StepRule {
  const R = STAIR_RULES;
  const risers = Math.max(1, Math.ceil(heightMm / R.targetRiserMm));
  const riserMm = heightMm / risers;
  const goingMm = Math.min(R.maxGoingMm, Math.max(R.minGoingMm, R.targetStrideMm - 2 * riserMm));
  return { risers, riserMm, goingMm };
}

/** Why a step rule is not allowed, or null. Used for heights the floors allow but stairs can't climb comfortably. */
export function stepRuleProblem(rule: StepRule): string | null {
  const R = STAIR_RULES;
  if (rule.riserMm < R.minRiserMm - 0.5 || rule.riserMm > R.maxRiserMm + 0.5) {
    return `Each step would rise ${Math.round(rule.riserMm)} mm; stairs rise ${R.minRiserMm} to ${R.maxRiserMm} mm a step.`;
  }
  const stride = 2 * rule.riserMm + rule.goingMm;
  if (stride < R.minStrideMm - 0.5 || stride > R.maxStrideMm + 0.5) {
    return `The steps would be uncomfortable (2 risers plus a tread is ${Math.round(stride)} mm).`;
  }
  return null;
}

/** One tread or landing: its outline in the house and the height of its top above the stair's floor. */
export interface StairTread {
  readonly outline: Point[];
  readonly topMm: number;
  readonly landing: boolean;
}

export interface StairPlan {
  readonly rule: StepRule;
  /** The bounding box's size in the stair's own frame: across the first flight, and along it. */
  readonly widthMm: number;
  readonly depthMm: number;
  /** What the stair covers on its floor, in the house. */
  readonly footprint: Point[];
  readonly treads: StairTread[];
  /** The opening in the floor above, in the house. */
  readonly hole: Point[];
  /** Where the stair arrives on the floor above: the hole's edge with no railing. */
  readonly arrival: readonly [Point, Point];
  /** Railing runs along the hole's other edges, in the house. */
  readonly railings: ReadonlyArray<readonly [Point, Point]>;
}

/** The way up a stair, as plans draw it: a line through its steps, and an arrowhead `sizeMm` long at the top. */
export function stairArrow(plan: StairPlan, sizeMm: number): { line: Point[]; head: Point[] } {
  const line = plan.treads.map((t) => ({
    x: t.outline.reduce((s, p) => s + p.x, 0) / t.outline.length,
    y: t.outline.reduce((s, p) => s + p.y, 0) / t.outline.length,
  }));
  return {
    line,
    head: line.length > 1 ? arrowHead(line[line.length - 2], line[line.length - 1], sizeMm) : [],
  };
}

/** An arrowhead just past `tip`, pointing away from `before`. */
export function arrowHead(before: Point, tip: Point, size: number): Point[] {
  const d = Math.hypot(tip.x - before.x, tip.y - before.y) || 1;
  const u = { x: (tip.x - before.x) / d, y: (tip.y - before.y) / d };
  return [
    { x: tip.x + u.x * size, y: tip.y + u.y * size },
    { x: tip.x - u.y * size * 0.5, y: tip.y + u.x * size * 0.5 },
    { x: tip.x + u.y * size * 0.5, y: tip.y - u.x * size * 0.5 },
  ];
}

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** Splits the treads that aren't the landing into two flights, the first at least as long. */
function flights(treads: number): [number, number] {
  const first = Math.ceil(treads / 2);
  return [first, treads - first];
}

/**
 * The stair laid out for a floor of `heightMm`. The last riser lands on the floor above, so there are risers - 1
 * treads; an L or U spends one of them on its landing.
 */
export function stairPlan(stair: HouseStair, heightMm: number): StairPlan {
  const rule = stepRule(heightMm);
  const { riserMm: r, goingMm: g } = rule;
  const w = stair.widthMm;
  const treadCount = rule.risers - 1;
  const local: StairTread[] = [];
  let width: number;
  let depth: number;
  let hole: Point[];
  let foot: Point[] = [];
  let arrival: [Point, Point];
  const headroom = heightMm - HOUSE_LIMITS.slabMm - STAIR_RULES.headroomMm;
  const sign = stair.turn === 'left' ? -1 : 1;

  switch (stair.type) {
    case 'straight': {
      width = w;
      depth = Math.max(g, treadCount * g);
      for (let i = 0; i < treadCount; i++) {
        local.push({ outline: rect(0, i * g, w, (i + 1) * g), topMm: (i + 1) * r, landing: false });
      }
      // The hole runs back from the top to the first tread without headroom under the slab above.
      const firstLow = Math.max(0, Math.floor(headroom / r));
      const holeStart = Math.min(depth - g, firstLow * g);
      hole = rect(0, holeStart, w, depth);
      foot = rect(0, 0, w, depth);
      arrival = [
        { x: w, y: depth },
        { x: 0, y: depth },
      ];
      break;
    }
    case 'l': {
      const [f1, f2] = flights(Math.max(0, treadCount - 1));
      width = w + f2 * g;
      depth = f1 * g + w;
      // First flight up the left side, landing at its top, second flight across towards +x (mirrored for a left turn).
      for (let i = 0; i < f1; i++) {
        local.push({ outline: rect(0, i * g, w, (i + 1) * g), topMm: (i + 1) * r, landing: false });
      }
      local.push({ outline: rect(0, f1 * g, w, depth), topMm: (f1 + 1) * r, landing: true });
      for (let j = 0; j < f2; j++) {
        local.push({
          outline: rect(w + j * g, f1 * g, w + (j + 1) * g, depth),
          topMm: (f1 + 2 + j) * r,
          landing: false,
        });
      }
      // An L: the corner past the first flight is floor, not stair.
      hole = outline([
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: f1 * g },
        { x: width, y: f1 * g },
        { x: width, y: depth },
        { x: 0, y: depth },
      ]);
      foot = hole;
      arrival = [
        { x: width, y: f1 * g },
        { x: width, y: depth },
      ];
      break;
    }
    case 'u': {
      const [f1, f2] = flights(Math.max(0, treadCount - 1));
      const well = STAIR_RULES.wellMm;
      width = 2 * w + well;
      depth = Math.max(f1, f2) * g + w;
      for (let i = 0; i < f1; i++) {
        local.push({ outline: rect(0, i * g, w, (i + 1) * g), topMm: (i + 1) * r, landing: false });
      }
      local.push({ outline: rect(0, depth - w, width, depth), topMm: (f1 + 1) * r, landing: true });
      // The second flight comes back down the other side, towards -y.
      const top = depth - w;
      for (let j = 0; j < f2; j++) {
        local.push({
          outline: rect(w + well, top - (j + 1) * g, width, top - j * g),
          topMm: (f1 + 2 + j) * r,
          landing: false,
        });
      }
      const end = top - f2 * g;
      // Under a shorter second flight, the floor is clear.
      hole = outline([
        { x: 0, y: 0 },
        { x: w + well, y: 0 },
        { x: w + well, y: end },
        { x: width, y: end },
        { x: width, y: depth },
        { x: 0, y: depth },
      ]);
      foot = hole;
      arrival = [
        { x: w + well, y: end },
        { x: width, y: end },
      ];
      break;
    }
    case 'spiral': {
      const radius = w + STAIR_RULES.spiralColumnMm / 2;
      width = 2 * radius;
      depth = 2 * radius;
      // Short of a full turn, so the top tread never sits over the first.
      const step = (Math.min(STAIR_RULES.spiralTreadDeg, 345 / Math.max(1, treadCount)) * Math.PI) / 180;
      for (let i = 0; i < treadCount; i++) {
        const a0 = -Math.PI / 2 + i * step;
        const a1 = a0 + step;
        const at = (a: number, d: number): Point => ({
          x: radius + d * Math.cos(a),
          y: radius + d * Math.sin(a),
        });
        const inner = STAIR_RULES.spiralColumnMm / 2;
        local.push({
          outline: [at(a0, inner), at(a0, radius), at(a1, radius), at(a1, inner)],
          topMm: (i + 1) * r,
          landing: false,
        });
      }
      hole = circle(radius, radius, radius, 16);
      foot = hole;
      const last = -Math.PI / 2 + treadCount * step;
      arrival = [
        {
          x: radius + (STAIR_RULES.spiralColumnMm / 2) * Math.cos(last),
          y: radius + (STAIR_RULES.spiralColumnMm / 2) * Math.sin(last),
        },
        { x: radius + radius * Math.cos(last), y: radius + radius * Math.sin(last) },
      ];
      break;
    }
  }

  // Centre the box on (0, 0), mirror a left turn, then place it in the house.
  const place = (p: Point): Point => {
    const centred = { x: p.x - width / 2, y: p.y - depth / 2 };
    const mirrored = stair.type !== 'straight' && sign < 0 ? { x: -centred.x, y: centred.y } : centred;
    const turned = rotatePoint(mirrored, stair.rotationDeg);
    return { x: turned.x + stair.x, y: turned.y + stair.y };
  };
  const ccw = (points: Point[]): Point[] =>
    stair.type !== 'straight' && sign < 0 ? [...points].reverse() : points;
  const placedHole = ccw(hole.map(place));
  const placedArrival: [Point, Point] = [place(arrival[0]), place(arrival[1])];
  return {
    rule,
    widthMm: width,
    depthMm: depth,
    footprint: ccw(foot.map(place)),
    treads: local.map((t) => ({ ...t, outline: ccw(t.outline.map(place)) })),
    hole: placedHole,
    arrival: placedArrival,
    railings: railingRuns(placedHole, placedArrival, stair.type === 'spiral'),
  };
}

/** A polygon round the circle (so it holds every point of it). */
function circle(cx: number, cy: number, radius: number, sides: number): Point[] {
  const r = radius / Math.cos(Math.PI / sides);
  return Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

/** Drops repeated corners (a flight of zero length leaves one). */
function outline(points: Point[]): Point[] {
  return points.filter((p, i) => !near(p, points[(i + 1) % points.length]));
}

const near = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

/** Every edge of the hole except the one the stair arrives on (for a spiral, the edge nearest the arrival). */
function railingRuns(
  hole: Point[],
  arrival: readonly [Point, Point],
  spiral: boolean,
): Array<readonly [Point, Point]> {
  const edges = hole.map((p, i) => [p, hole[(i + 1) % hole.length]] as const);
  if (spiral) {
    const outer = arrival[1];
    let skip = 0;
    let best = Infinity;
    edges.forEach(([a, b], i) => {
      const d = Math.hypot((a.x + b.x) / 2 - outer.x, (a.y + b.y) / 2 - outer.y);
      if (d < best) {
        best = d;
        skip = i;
      }
    });
    return edges.filter((_, i) => i !== skip);
  }
  return edges.filter(
    ([a, b]) =>
      !((near(a, arrival[0]) && near(b, arrival[1])) || (near(a, arrival[1]) && near(b, arrival[0]))),
  );
}

/**
 * True when `inner` (anticlockwise) lies inside `outer`, edges allowed to touch: inset by the tolerance, every corner is
 * inside and no edge of `outer` cuts through it.
 */
export function polygonInside(inner: readonly Point[], outer: readonly Point[], toleranceMm = 1): boolean {
  const shrunk = offsetPolygon(inner, -toleranceMm);
  if (!shrunk.every((p) => pointInPolygon(p, outer))) {
    return false;
  }
  for (let i = 0; i < shrunk.length; i++) {
    for (let j = 0; j < outer.length; j++) {
      if (
        segmentsIntersect(shrunk[i], shrunk[(i + 1) % shrunk.length], outer[j], outer[(j + 1) % outer.length])
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Why the stair can't go where it is, or null: its turn, its steps for the floor's height, its footprint inside one
 * room of its floor, a room above to arrive in that holds the whole hole, and no other stair in its way.
 */
export function stairProblem(
  stair: HouseStair,
  floors: readonly HouseFloor[],
  rooms: readonly HouseRoom[],
  stairs: readonly HouseStair[],
  /** `ignoreAbove`: only what is on its own floor, for a stair whose landing is still to be added. */
  options: { readonly ignoreAbove?: boolean } = {},
): string | null {
  const step = stair.type === 'spiral' ? 15 : 90;
  if (stair.rotationDeg % step !== 0) {
    return stair.type === 'spiral'
      ? 'A spiral stair turns in 15 degree steps.'
      : 'A stair turns in 90 degree steps.';
  }
  const floor = floors.find((f) => f.level === stair.level);
  if (!floor || (!options.ignoreAbove && !floors.some((f) => f.level === stair.level + 1))) {
    return 'Add a floor above first: a stair climbs to the floor above.';
  }
  const rule = stepRule(floor.heightMm);
  const ruleProblem = stepRuleProblem(rule);
  if (ruleProblem) {
    return ruleProblem;
  }
  const plan = stairPlan(stair, floor.heightMm);
  const below = rooms.filter((r) => r.floorLevel === stair.level);
  if (!below.some((room) => polygonInside(plan.footprint, placedPolygon(room)))) {
    return 'The stair has to fit inside one room.';
  }
  const above = rooms.filter((r) => r.floorLevel === stair.level + 1);
  if (!options.ignoreAbove && !above.some((room) => polygonInside(plan.hole, placedPolygon(room)))) {
    return 'The stair needs a room above it to arrive in, big enough for the opening.';
  }
  for (const other of stairs) {
    if (other.id === stair.id || other.level !== stair.level) {
      continue;
    }
    const otherFloor = floors.find((f) => f.level === other.level);
    if (otherFloor && footprintsOverlap(plan.footprint, stairPlan(other, otherFloor.heightMm).footprint)) {
      return 'The stair overlaps another stair.';
    }
  }
  return null;
}

function footprintsOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  const pa = offsetPolygon(a, -HOUSE_LIMITS.overlapToleranceMm);
  const pb = offsetPolygon(b, -HOUSE_LIMITS.overlapToleranceMm);
  for (let i = 0; i < pa.length; i++) {
    for (let j = 0; j < pb.length; j++) {
      if (segmentsIntersect(pa[i], pa[(i + 1) % pa.length], pb[j], pb[(j + 1) % pb.length])) {
        return true;
      }
    }
  }
  return pa.some((p) => pointInPolygon(p, pb)) || pb.some((p) => pointInPolygon(p, pa));
}

/**
 * The room's items standing on the floor (not hung on a wall) where a stair is: on a stair's footprint on the room's
 * floor, or over the hole a stair from the floor below comes up through. The planner warns about them, as it does for
 * items overlapping each other (PLAN section 20.5).
 */
export function itemsOnStairs(
  room: HouseRoom,
  scene: SceneDocument,
  floors: readonly HouseFloor[],
  stairs: readonly HouseStair[],
): string[] {
  const blocked: Point[][] = [...holesIn(room.floorLevel, floors, stairs)];
  for (const s of stairs) {
    const floor = floors.find((f) => f.level === s.level);
    if (s.level === room.floorLevel && floor) blocked.push(stairPlan(s, floor.heightMm).footprint);
  }
  if (!blocked.length) return [];
  return scene.items
    .filter((item) => item.position.elevationMm <= 0)
    .filter((item) => {
      const corners = footprintCorners(itemFootprint(item)).map((c) => toHouse(room, c));
      return blocked.some((b) => footprintsOverlap(corners, b));
    })
    .map((item) => item.id);
}

/** The holes cut in a floor's rooms by the stairs climbing to it, in the house. */
export function holesIn(
  level: number,
  floors: readonly HouseFloor[],
  stairs: readonly HouseStair[],
): Point[][] {
  return stairs
    .filter((s) => s.level === level - 1)
    .flatMap((s) => {
      const floor = floors.find((f) => f.level === s.level);
      return floor ? [stairPlan(s, floor.heightMm).hole] : [];
    });
}

export const DEFAULT_STAIR: Omit<HouseStair, 'id' | 'level' | 'x' | 'y'> = {
  type: 'straight',
  rotationDeg: 0,
  widthMm: 900,
  turn: 'right',
  handrails: 'both',
  colour: '#A47551',
};
