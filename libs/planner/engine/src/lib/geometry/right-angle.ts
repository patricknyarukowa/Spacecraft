import type { RoomGeometry } from '@spacecraft/shared/models';
import { GEOMETRY_LIMITS } from './limits';
import { type LengthUnits, formatLength } from './units';
import { normaliseCounterClockwise, validateGeometry } from './validate';

/**
 * Rooms whose corners are all right angles, described wall by wall (ADR-120): what someone with a tape measure
 * records. Walls run counter-clockwise (the room on the left, y up). A heading is the wall's direction:
 * 0 = +x, 1 = +y, 2 = -x, 3 = -y.
 *
 * Two walls are always worked out from the others so the shape closes: the last wall running across (heading 0 or 2)
 * and the last running up or down (1 or 3). Everything else is typed by the user.
 */
export type Heading = 0 | 1 | 2 | 3;

export interface RightAngleWall {
  readonly heading: Heading;
  readonly lengthMm: number;
}

export type RightAngleShape = readonly RightAngleWall[];

/** A recess (the wall goes back, away from the room) or a box-out (it comes into the room), on one wall. */
export interface WallFeature {
  readonly kind: 'recess' | 'box-out';
  /** From the wall's start corner to where the feature begins; 0 starts it at the corner. */
  readonly offsetMm: number;
  readonly widthMm: number;
  readonly depthMm: number;
}

export interface ShapeProblem {
  /** The wall the problem is about (0-based), when there is one. */
  readonly wallIndex: number | null;
  readonly message: string;
}

const isAcross = (heading: Heading): boolean => heading % 2 === 0;
const sign = (heading: Heading): 1 | -1 => (heading === 0 || heading === 1 ? 1 : -1);
const turn = (heading: Heading, quarterTurns: number): Heading =>
  ((((heading + quarterTurns) % 4) + 4) % 4) as Heading;

export function rectangleWalls(lengthMm: number, widthMm: number): RightAngleShape {
  return [
    { heading: 0, lengthMm },
    { heading: 1, lengthMm: widthMm },
    { heading: 2, lengthMm },
    { heading: 3, lengthMm: widthMm },
  ];
}

/** The L-shape of `buildGeometry` (the cut-out at the far corner), wall by wall. */
export function lShapeWalls(
  lengthMm: number,
  widthMm: number,
  cutLengthMm: number,
  cutWidthMm: number,
): RightAngleShape {
  return [
    { heading: 0, lengthMm },
    { heading: 1, lengthMm: widthMm - cutWidthMm },
    { heading: 2, lengthMm: cutLengthMm },
    { heading: 1, lengthMm: cutWidthMm },
    { heading: 2, lengthMm: lengthMm - cutLengthMm },
    { heading: 3, lengthMm: widthMm },
  ];
}

/** Indexes of the two walls worked out from the others: [across, up or down]. */
export function workedOutWalls(shape: RightAngleShape): readonly [number, number] {
  let across = -1;
  let upDown = -1;
  shape.forEach((wall, i) => {
    if (isAcross(wall.heading)) across = i;
    else upDown = i;
  });
  return [across, upDown];
}

/** Recomputes the worked-out walls so the shape closes. Their lengths may come out zero or negative: see {@link shapeProblems}. */
export function closeShape(shape: RightAngleShape): RightAngleShape {
  const [across, upDown] = workedOutWalls(shape);
  if (across < 0 || upDown < 0) return shape;
  const solve = (index: number): number => {
    const target = shape[index];
    const others = shape.reduce(
      (sum, wall, i) =>
        i !== index && isAcross(wall.heading) === isAcross(target.heading)
          ? sum + sign(wall.heading) * wall.lengthMm
          : sum,
      0,
    );
    return -others * sign(target.heading);
  };
  return shape.map((wall, i) => (i === across || i === upDown ? { ...wall, lengthMm: solve(i) } : wall));
}

/** Sets a typed wall's length and closes the shape again. Worked-out walls can't be set. */
export function setRightAngleWallLength(
  shape: RightAngleShape,
  index: number,
  lengthMm: number,
): RightAngleShape {
  if (workedOutWalls(shape).includes(index) || index < 0 || index >= shape.length) return shape;
  return closeShape(
    shape.map((wall, i) => (i === index ? { ...wall, lengthMm: Math.round(lengthMm) } : wall)),
  );
}

/**
 * Adds a recess or box-out to wall `index`: the wall becomes five (before, side, across, side, after). A feature
 * touching a corner merges with the next wall, so a recess at a corner lengthens it and a box-out shortens it.
 * Returns a problem instead when the feature doesn't fit the wall.
 */
export function addWallFeature(
  shape: RightAngleShape,
  index: number,
  feature: WallFeature,
  units: LengthUnits = 'metric',
): RightAngleShape | ShapeProblem {
  const wall = shape[index];
  if (!wall) return { wallIndex: null, message: 'Choose a wall.' };
  const { offsetMm, widthMm, depthMm } = feature;
  if (
    [offsetMm, widthMm, depthMm].some((v) => !Number.isFinite(v) || v < 0) ||
    widthMm <= 0 ||
    depthMm <= 0
  ) {
    return { wallIndex: index, message: 'Enter a width and depth, and where it starts along the wall.' };
  }
  const after = wall.lengthMm - offsetMm - widthMm;
  if (after < 0) {
    return {
      wallIndex: index,
      message: `It doesn't fit: wall ${index + 1} is ${formatLength(wall.lengthMm, units)} long.`,
    };
  }
  const h = wall.heading;
  const side = feature.kind === 'box-out' ? turn(h, 1) : turn(h, 3);
  const back = turn(side, 2);
  const replacement: RightAngleWall[] = [
    { heading: h, lengthMm: Math.round(offsetMm) },
    { heading: side, lengthMm: Math.round(depthMm) },
    { heading: h, lengthMm: Math.round(widthMm) },
    { heading: back, lengthMm: Math.round(depthMm) },
    { heading: h, lengthMm: Math.round(after) },
  ];
  // The feature's two sides cancel out, so the shape still closes; problems such as walls crossing are left for
  // shapeProblems to report, so the user sees the shape and can undo or change it.
  const next = simplify([...shape.slice(0, index), ...replacement, ...shape.slice(index + 1)]);
  return next.length < 4
    ? { wallIndex: index, message: 'That would leave too few walls.' }
    : closeShape(next);
}

/**
 * Drops zero-length walls and merges walls that run along the same line (adding or cancelling lengths), going round
 * the room until nothing changes. A feature placed at a corner ends up as a longer or shorter neighbouring wall.
 */
function simplify(walls: readonly RightAngleWall[]): RightAngleWall[] {
  let list = walls.filter((w) => w.lengthMm !== 0).map((w) => ({ ...w }));
  for (let changed = true; changed && list.length > 1;) {
    changed = false;
    for (let i = 0; i < list.length && list.length > 1; i++) {
      const j = (i + 1) % list.length;
      const a = list[i];
      const b = list[j];
      if (isAcross(a.heading) !== isAcross(b.heading)) continue;
      const total = sign(a.heading) * a.lengthMm + sign(b.heading) * b.lengthMm;
      const merged: RightAngleWall[] =
        total === 0
          ? []
          : [
              {
                heading: (isAcross(a.heading) ? (total > 0 ? 0 : 2) : total > 0 ? 1 : 3) as Heading,
                lengthMm: Math.abs(total),
              },
            ];
      list =
        j === 0 ? [...merged, ...list.slice(1, i)] : [...list.slice(0, i), ...merged, ...list.slice(j + 1)];
      changed = true;
      break;
    }
  }
  return list;
}

/** Problems with the shape in plain words, first the ones about a wall. Empty when it can be built. */
export function shapeProblems(shape: RightAngleShape, units: LengthUnits = 'metric'): ShapeProblem[] {
  if (shape.length < 4) return [{ wallIndex: null, message: 'A room needs at least four walls.' }];
  const turns = shape.reduce((sum, wall, i) => {
    const next = shape[(i + 1) % shape.length];
    const step = (((next.heading - wall.heading) % 4) + 4) % 4;
    return sum + (step === 1 ? 1 : step === 3 ? -1 : 99);
  }, 0);
  if (turns !== 4)
    return [{ wallIndex: null, message: "These walls don't make a room. Start again from a rectangle." }];

  const problems: ShapeProblem[] = [];
  const worked = workedOutWalls(shape);
  shape.forEach((wall, i) => {
    if (!Number.isInteger(wall.lengthMm)) {
      problems.push({ wallIndex: i, message: `Wall ${i + 1} needs a length in whole millimetres.` });
    } else if (wall.lengthMm < GEOMETRY_LIMITS.minWallLengthMm) {
      const parallel = shape
        .map((w, k) => (k !== i && isAcross(w.heading) === isAcross(wall.heading) ? k + 1 : 0))
        .filter((k) => k > 0);
      problems.push({
        wallIndex: i,
        message: worked.includes(i)
          ? `Wall ${i + 1} would be ${formatLength(wall.lengthMm, units)} long, so the walls don't meet. Check walls ${listWalls(parallel)}, which run the same way.`
          : `Wall ${i + 1} must be at least ${formatLength(GEOMETRY_LIMITS.minWallLengthMm, units)} long.`,
      });
    }
  });
  if (problems.length > 0) return problems;
  if (validateGeometry(rightAngleGeometry(shape)).length > 0) {
    return [{ wallIndex: null, message: 'Some walls cross each other. Check the lengths.' }];
  }
  return [];
}

function listWalls(numbers: readonly number[]): string {
  return numbers.length <= 1
    ? numbers.join('')
    : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
}

/** The RoomGeometry: corners c1..cN from wall 1's start, wall i from corner i to corner i + 1, moved to start at 0, 0. */
export function rightAngleGeometry(
  shape: RightAngleShape,
  ceilingHeightMm: number = GEOMETRY_LIMITS.defaultCeilingMm,
): RoomGeometry {
  const points: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (const wall of shape) {
    points.push([x, y]);
    x += [1, 0, -1, 0][wall.heading] * wall.lengthMm;
    y += [0, 1, 0, -1][wall.heading] * wall.lengthMm;
  }
  const minX = Math.min(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  const corners = points.map(([px, py], i) => ({ id: `c${i + 1}`, x: px - minX, y: py - minY }));
  return {
    schemaVersion: GEOMETRY_LIMITS.schemaVersion,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm,
    corners,
    walls: corners.map((corner, i) => ({
      id: `w${i + 1}`,
      from: corner.id,
      to: corners[(i + 1) % corners.length].id,
      thicknessMm: GEOMETRY_LIMITS.wallThicknessMm,
    })),
    openings: [],
  };
}

/** The wall-by-wall description of an existing plan whose corners are all right angles, or null. */
export function rightAngleShapeOf(geometry: RoomGeometry): RightAngleShape | null {
  const ccw = normaliseCounterClockwise(geometry);
  const byId = new Map(ccw.corners.map((c) => [c.id, c]));
  const walls: RightAngleWall[] = [];
  for (const wall of ccw.walls) {
    const from = byId.get(wall.from);
    const to = byId.get(wall.to);
    if (!from || !to) return null;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if ((dx !== 0) === (dy !== 0)) return null;
    walls.push({
      heading: (dx > 0 ? 0 : dx < 0 ? 2 : dy > 0 ? 1 : 3) as Heading,
      lengthMm: Math.abs(dx + dy),
    });
  }
  const shape = simplify(walls);
  return shapeProblems(shape).length === 0 ? shape : null;
}
