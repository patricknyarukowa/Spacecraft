import { distance, type Point, segmentsIntersect } from '../geometry/math';
import { OUTDOOR_LIMITS } from './types';

/**
 * Rules for an outline drawn on the plot: the plot itself, a ground area, a garden surface or a drawn pool
 * (PLAN section 21). The server's `OutdoorJson.OutlineErrors` gives the same messages in the same order.
 */
export interface OutlineWords {
  /** "The plot", "A ground area", ... */
  readonly subject: string;
  /** "the plot", "a ground area", ... */
  readonly object: string;
  /** "The plot's", "A ground area's", ... */
  readonly possessive: string;
  readonly minSideMm: number;
}

export const PLOT_WORDS: OutlineWords = {
  subject: 'The plot',
  object: 'the plot',
  possessive: "The plot's",
  minSideMm: OUTDOOR_LIMITS.minPlotSideMm,
};
export const AREA_WORDS: OutlineWords = {
  subject: 'A ground area',
  object: 'a ground area',
  possessive: "A ground area's",
  minSideMm: 100,
};
export const SURFACE_WORDS: OutlineWords = {
  subject: 'A surface',
  object: 'a surface',
  possessive: "A surface's",
  minSideMm: 100,
};
export const POOL_OUTLINE_WORDS: OutlineWords = {
  subject: 'A drawn pool',
  object: 'a drawn pool',
  possessive: "A drawn pool's",
  minSideMm: 100,
};

const L = OUTDOOR_LIMITS;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export const isOutdoorCoordinate = (v: unknown): boolean =>
  isInt(v) && v >= -L.maxCoordinateMm && v <= L.maxCoordinateMm;

/** True when no two edges of the closed outline meet, other than neighbours at their shared corner. */
export function isSimpleOutline(points: readonly Point[]): boolean {
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a1 = points[i];
    const a2 = points[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (adjacent) {
        continue;
      }
      if (segmentsIntersect(a1, a2, points[j], points[(j + 1) % n])) {
        return false;
      }
    }
  }
  return true;
}

/** Every problem with the outline, first the corner count; empty when it is fine. */
export function outlineErrors(points: readonly Point[] | null | undefined, words: OutlineWords): string[] {
  const outline = points ?? [];
  if (outline.length < L.minPlotCorners || outline.length > L.maxPlotCorners) {
    return [`${words.subject} has ${L.minPlotCorners} to ${L.maxPlotCorners} corners.`];
  }
  if (outline.some((p) => !isOutdoorCoordinate(p?.x) || !isOutdoorCoordinate(p?.y))) {
    return [`${words.subject} is too far from the house.`];
  }
  const errors: string[] = [];
  if (outline.some((p, i) => distance(p, outline[(i + 1) % outline.length]) < words.minSideMm)) {
    errors.push(`Each side of ${words.object} is at least ${words.minSideMm} mm.`);
  } else if (!isSimpleOutline(outline)) {
    errors.push(`${words.possessive} sides can't cross.`);
  }
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  if (
    Math.max(...xs) - Math.min(...xs) > L.maxPlotSideMm ||
    Math.max(...ys) - Math.min(...ys) > L.maxPlotSideMm
  ) {
    errors.push(`${words.subject} fits in ${L.maxPlotSideMm / 1000} by ${L.maxPlotSideMm / 1000} m.`);
  }
  return errors;
}

/** The length of a line through the points. */
export function lineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distance(points[i - 1], points[i]);
  }
  return total;
}

/** The point `atMm` along the line, and the direction there (radians, anticlockwise from east). */
export function pointAlong(points: readonly Point[], atMm: number): { point: Point; angle: number } {
  let left = Math.max(0, atMm);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const length = distance(a, b);
    if (left <= length || i === points.length - 1) {
      const t = length === 0 ? 0 : Math.min(1, left / length);
      return {
        point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    left -= length;
  }
  return { point: points[0] ?? { x: 0, y: 0 }, angle: 0 };
}
