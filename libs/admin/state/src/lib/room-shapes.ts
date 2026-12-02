import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';

/** Mirrors server RoomGeometryLimits and RoomShapes (ADR-061); the server still validates everything. */
export const GEOMETRY_LIMITS = {
  schemaVersion: 1,
  minWallLengthMm: 100,
  minCeilingHeightMm: 1800,
  maxCeilingHeightMm: 6000,
  maxCoordinateMm: 100_000,
  minOpeningSizeMm: 100,
  wallThicknessMm: 100,
  defaultCeilingMm: 2500,
} as const;

export type TemplateShape =
  | { readonly kind: 'rectangle'; readonly widthMm: number; readonly depthMm: number }
  | {
      readonly kind: 'l-shape';
      readonly widthMm: number;
      readonly depthMm: number;
      readonly cutWidthMm: number;
      readonly cutDepthMm: number;
    };

type Point = readonly [number, number];

function shapePoints(shape: TemplateShape): Point[] {
  const w = shape.widthMm;
  const d = shape.depthMm;
  if (shape.kind === 'rectangle') {
    return [
      [0, 0],
      [w, 0],
      [w, d],
      [0, d],
    ];
  }
  const cw = shape.cutWidthMm;
  const cd = shape.cutDepthMm;
  return [
    [0, 0],
    [w, 0],
    [w, d - cd],
    [w - cw, d - cd],
    [w - cw, d],
    [0, d],
  ];
}

/** Problems with the shape parameters, in plain words (null when valid). */
export function shapeProblem(shape: TemplateShape): string | null {
  const sizes =
    shape.kind === 'rectangle'
      ? [shape.widthMm, shape.depthMm]
      : [shape.widthMm, shape.depthMm, shape.cutWidthMm, shape.cutDepthMm];
  if (sizes.some((v) => !Number.isInteger(v) || v <= 0)) {
    return 'Use whole, positive millimetres.';
  }
  if (shape.widthMm > GEOMETRY_LIMITS.maxCoordinateMm || shape.depthMm > GEOMETRY_LIMITS.maxCoordinateMm) {
    return 'Rooms can be at most 100 m across.';
  }
  if (shape.kind === 'l-shape' && (shape.cutWidthMm >= shape.widthMm || shape.cutDepthMm >= shape.depthMm)) {
    return 'The cut-out must be smaller than the room on both sides.';
  }
  const corners = shapePoints(shape);
  const shortest = Math.min(...corners.map((p, i) => distance(p, corners[(i + 1) % corners.length])));
  if (shortest < GEOMETRY_LIMITS.minWallLengthMm) {
    return `Every wall must be at least ${GEOMETRY_LIMITS.minWallLengthMm} mm long.`;
  }
  return null;
}

/** The RoomGeometry for a parametric shape: corners c1..cN, wall i joins corner i to corner i+1. */
export function buildGeometry(
  shape: TemplateShape,
  ceilingHeightMm: number = GEOMETRY_LIMITS.defaultCeilingMm,
  openings: readonly GeometryOpening[] = [],
): RoomGeometry {
  const corners = shapePoints(shape).map(([x, y], i) => ({ id: `c${i + 1}`, x, y }));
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
    openings: [...openings],
  };
}

/**
 * Recognises geometry made by {@link buildGeometry} (in either winding), so an existing template opens in the
 * parametric editor. Anything else returns null.
 */
export function detectShape(geometry: RoomGeometry): TemplateShape | null {
  if (geometry.corners.length < 3) {
    return null;
  }
  const xs = geometry.corners.map((c) => c.x);
  const ys = geometry.corners.map((c) => c.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX;
  const d = Math.max(...ys) - minY;
  const actual = new Set(geometry.corners.map((c) => `${c.x - minX},${c.y - minY}`));
  const matches = (shape: TemplateShape): boolean => {
    const expected = shapePoints(shape).map(([x, y]) => `${x},${y}`);
    return (
      expected.length === geometry.corners.length &&
      actual.size === expected.length &&
      expected.every((p) => actual.has(p))
    );
  };

  const rectangle: TemplateShape = { kind: 'rectangle', widthMm: w, depthMm: d };
  if (matches(rectangle)) {
    return rectangle;
  }
  if (geometry.corners.length === 6) {
    // The notch corner is the only one strictly inside the bounding box.
    const inner = geometry.corners.find(
      (c) => c.x - minX > 0 && c.x - minX < w && c.y - minY > 0 && c.y - minY < d,
    );
    if (inner) {
      const shape: TemplateShape = {
        kind: 'l-shape',
        widthMm: w,
        depthMm: d,
        cutWidthMm: w - (inner.x - minX),
        cutDepthMm: d - (inner.y - minY),
      };
      if (matches(shape)) {
        return shape;
      }
    }
  }
  return null;
}

/**
 * The parametric shape only when {@link buildGeometry} would reproduce this geometry exactly (same corner ids,
 * order and walls, up to a shift of origin). Editing anything else parametrically could re-number walls and move
 * openings, so callers treat it as custom geometry.
 */
export function parametricShape(geometry: RoomGeometry): TemplateShape | null {
  const shape = detectShape(geometry);
  if (!shape) {
    return null;
  }
  const rebuilt = buildGeometry(shape, geometry.ceilingHeightMm);
  const minX = Math.min(...geometry.corners.map((c) => c.x));
  const minY = Math.min(...geometry.corners.map((c) => c.y));
  const sameCorners = rebuilt.corners.every((c, i) => {
    const actual = geometry.corners[i];
    return actual?.id === c.id && actual.x - minX === c.x && actual.y - minY === c.y;
  });
  const sameWalls =
    rebuilt.walls.length === geometry.walls.length &&
    rebuilt.walls.every((w, i) => {
      const actual = geometry.walls[i];
      return actual?.id === w.id && actual.from === w.from && actual.to === w.to;
    });
  return sameCorners && sameWalls ? shape : null;
}

export function wallLengthMm(geometry: RoomGeometry, wallId: string): number | null {
  const wall = geometry.walls.find((w) => w.id === wallId);
  const from = geometry.corners.find((c) => c.id === wall?.from);
  const to = geometry.corners.find((c) => c.id === wall?.to);
  return from && to ? Math.round(distance([from.x, from.y], [to.x, to.y])) : null;
}

/** Problems with one opening against its wall (null when it fits). */
export function openingProblem(geometry: RoomGeometry, opening: GeometryOpening): string | null {
  const length = wallLengthMm(geometry, opening.wallId);
  if (length === null) {
    return `Wall ${opening.wallId} does not exist in this shape.`;
  }
  if (
    opening.widthMm < GEOMETRY_LIMITS.minOpeningSizeMm ||
    opening.heightMm < GEOMETRY_LIMITS.minOpeningSizeMm
  ) {
    return `Openings must be at least ${GEOMETRY_LIMITS.minOpeningSizeMm} mm wide and high.`;
  }
  if (opening.offsetMm < 0 || opening.offsetMm + opening.widthMm > length) {
    return `It runs past the end of wall ${opening.wallId} (${length} mm long).`;
  }
  if (opening.sillMm < 0 || opening.sillMm + opening.heightMm > geometry.ceilingHeightMm) {
    return 'It is taller than the ceiling.';
  }
  return null;
}

export interface PlanSegment {
  readonly id: string;
  readonly type: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface PlanOutline {
  readonly viewBox: string;
  readonly path: string;
  readonly openings: readonly PlanSegment[];
  readonly widthMm: number;
  readonly depthMm: number;
}

/** A top-down outline for an SVG preview, in millimetres with a margin. Pure data that a template binds. */
export function planOutline(geometry: RoomGeometry): PlanOutline | null {
  if (geometry.corners.length < 3) {
    return null;
  }
  const byId = new Map(geometry.corners.map((c) => [c.id, c]));
  const xs = geometry.corners.map((c) => c.x);
  const ys = geometry.corners.map((c) => c.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const widthMm = Math.max(...xs) - minX;
  const depthMm = Math.max(...ys) - minY;
  const margin = Math.max(widthMm, depthMm) * 0.08;
  const path = `${geometry.corners.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x - minX} ${c.y - minY}`).join(' ')} Z`;
  const openings = geometry.openings.flatMap((o): PlanSegment[] => {
    const wall = geometry.walls.find((w) => w.id === o.wallId);
    const from = wall ? byId.get(wall.from) : undefined;
    const to = wall ? byId.get(wall.to) : undefined;
    if (!from || !to) {
      return [];
    }
    const length = distance([from.x, from.y], [to.x, to.y]);
    if (length === 0) {
      return [];
    }
    const ux = (to.x - from.x) / length;
    const uy = (to.y - from.y) / length;
    return [
      {
        id: o.id,
        type: o.type,
        x1: from.x - minX + ux * o.offsetMm,
        y1: from.y - minY + uy * o.offsetMm,
        x2: from.x - minX + ux * (o.offsetMm + o.widthMm),
        y2: from.y - minY + uy * (o.offsetMm + o.widthMm),
      },
    ];
  });
  return {
    viewBox: `${-margin} ${-margin} ${widthMm + 2 * margin} ${depthMm + 2 * margin}`,
    path,
    openings,
    widthMm,
    depthMm,
  };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}
