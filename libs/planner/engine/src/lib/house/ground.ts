import { type Point, pointInPolygon } from '../geometry/math';
import { type HeightPoint, type HousePlot, OUTDOOR_LIMITS, type PlotPoint } from './types';

/**
 * The ground's shape (PLAN section 21.3, ADR-148). A flat plot is level with the ground floor's base (0). A sloped
 * one follows its height points: between them, heights are weighted by the inverse square of the distance, worked
 * out on a grid of at most `maxGroundCells` cells a side. The house's pad is level at 0. The same code runs on the
 * web and Android, so both draw the same ground.
 */

const O = OUTDOOR_LIMITS;

/** A regular grid of heights over the plot's bounds: (cols + 1) x (rows + 1) nodes, row by row from minY. */
export interface GroundGrid {
  readonly minX: number;
  readonly minY: number;
  readonly cellMm: number;
  readonly cols: number;
  readonly rows: number;
  readonly heights: Float64Array;
  /** False for a flat plot: every height is 0. */
  readonly sloped: boolean;
}

/** The cell size for a plot whose longer side is `spanMm`: at least 500 mm, on 100 mm, at most 128 cells a side. */
export function groundCellMm(spanMm: number): number {
  return Math.max(O.minGroundCellMm, Math.ceil(spanMm / O.maxGroundCells / 100) * 100);
}

/** The ground's height where its points say, ignoring the house's pad. */
export function naturalHeight(points: readonly HeightPoint[], p: Point): number {
  if (points.length === 0) {
    return 0;
  }
  let weights = 0;
  let sum = 0;
  for (const h of points) {
    const dx = (h.x - p.x) / 1000;
    const dy = (h.y - p.y) / 1000;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-6) {
      return h.heightMm;
    }
    const w = 1 / d2;
    weights += w;
    sum += w * h.heightMm;
  }
  return sum / weights;
}

const inPad = (pad: readonly (readonly Point[])[], p: Point): boolean =>
  pad.some((poly) => pointInPolygon(p, poly));

/**
 * The grid for the plot: the natural ground at every node. The house's pad (see `housePad`) is applied by
 * {@link heightAt}, so where the slope meets it the ground steps (a retaining edge or a plinth, PLAN section 21.3)
 * rather than ramping across a cell.
 */
export function groundGrid(plot: HousePlot): GroundGrid {
  const outline = plot.outline.length >= 3 ? plot.outline : [{ x: 0, y: 0 }];
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY, O.minGroundCellMm);
  const cellMm = groundCellMm(span);
  const cols = Math.max(1, Math.ceil((Math.max(...xs) - minX) / cellMm));
  const rows = Math.max(1, Math.ceil((Math.max(...ys) - minY) / cellMm));
  const heights = new Float64Array((cols + 1) * (rows + 1));
  const sloped = plot.ground.mode === 'sloped' && plot.ground.points.length > 0;
  if (sloped) {
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const p = { x: minX + c * cellMm, y: minY + r * cellMm };
        heights[r * (cols + 1) + c] = naturalHeight(plot.ground.points, p);
      }
    }
  }
  return { minX, minY, cellMm, cols, rows, heights, sloped };
}

/** The ground's height at a point: bilinear between the grid's nodes, 0 on the pad and on a flat plot. */
export function heightAt(grid: GroundGrid, p: Point, pad: readonly (readonly Point[])[] = []): number {
  if (!grid.sloped || inPad(pad, p)) {
    return 0;
  }
  const fx = Math.min(grid.cols, Math.max(0, (p.x - grid.minX) / grid.cellMm));
  const fy = Math.min(grid.rows, Math.max(0, (p.y - grid.minY) / grid.cellMm));
  const c = Math.min(grid.cols - 1, Math.floor(fx));
  const r = Math.min(grid.rows - 1, Math.floor(fy));
  const tx = fx - c;
  const ty = fy - r;
  const at = (rr: number, cc: number) => grid.heights[rr * (grid.cols + 1) + cc];
  const bottom = at(r, c) * (1 - tx) + at(r, c + 1) * tx;
  const top = at(r + 1, c) * (1 - tx) + at(r + 1, c + 1) * tx;
  return bottom * (1 - ty) + top * ty;
}

/** The steepest slope round a point, as rise over run (1 is 45 degrees). */
export function slopeAt(grid: GroundGrid, p: Point, pad: readonly (readonly Point[])[] = []): number {
  const step = grid.cellMm / 2;
  const dx =
    (heightAt(grid, { x: p.x + step, y: p.y }, pad) - heightAt(grid, { x: p.x - step, y: p.y }, pad)) /
    (2 * step);
  const dy =
    (heightAt(grid, { x: p.x, y: p.y + step }, pad) - heightAt(grid, { x: p.x, y: p.y - step }, pad)) /
    (2 * step);
  return Math.hypot(dx, dy);
}

// ---- Tools: each adds or moves height points, so the result can be adjusted point by point ----

export type GroundEdit =
  { readonly ok: true; readonly points: HeightPoint[] } | { readonly ok: false; readonly reason: string };

const clampHeight = (h: number) => Math.round(Math.min(O.maxHeightMm, Math.max(O.minHeightMm, h)));

function nextIds(points: readonly HeightPoint[]): () => string {
  const used = new Set(points.map((p) => p.id));
  let n = 1;
  return () => {
    while (used.has(`h${n}`)) n++;
    used.add(`h${n}`);
    return `h${n}`;
  };
}

function capped(points: HeightPoint[]): GroundEdit {
  return points.length > O.maxHeightPoints
    ? { ok: false, reason: `A plot has at most ${O.maxHeightPoints} height points.` }
    : { ok: true, points };
}

/** One point placed (or an existing one within 300 mm moved) at a height. */
export function setHeightPoint(points: readonly HeightPoint[], at: Point, heightMm: number): GroundEdit {
  const near = points.find((p) => Math.hypot(p.x - at.x, p.y - at.y) <= 300);
  if (near) {
    return {
      ok: true,
      points: points.map((p) => (p === near ? { ...p, heightMm: clampHeight(heightMm) } : p)),
    };
  }
  const id = nextIds(points)();
  return capped([
    ...points,
    { id, x: Math.round(at.x), y: Math.round(at.y), heightMm: clampHeight(heightMm) },
  ]);
}

/** Adds points at the plot's corners that have none (at the ground's height there), so a tilt reaches the edges. */
function withCorners(plot: HousePlot): HeightPoint[] {
  const points = [...plot.ground.points];
  const id = nextIds(points);
  for (const corner of plot.outline) {
    if (!points.some((p) => Math.hypot(p.x - corner.x, p.y - corner.y) <= 500)) {
      points.push({
        id: id(),
        x: corner.x,
        y: corner.y,
        heightMm: clampHeight(naturalHeight(plot.ground.points, corner)),
      });
    }
  }
  return points;
}

/**
 * Tilts the whole plot: the ground falls by `gradient` (rise over run, 0.1 is 1 in 10) towards `towardsDeg`
 * (anticlockwise from east), level through `through` (usually the house).
 */
export function tiltPlot(plot: HousePlot, towardsDeg: number, gradient: number, through: Point): GroundEdit {
  const a = (towardsDeg * Math.PI) / 180;
  const ux = Math.cos(a);
  const uy = Math.sin(a);
  const points = withCorners(plot).map((p) => ({
    ...p,
    heightMm: clampHeight(p.heightMm - gradient * ((p.x - through.x) * ux + (p.y - through.y) * uy)),
  }));
  return capped(points);
}

/** A hill (positive) or a hollow (negative) of `heightMm` at `centre`, fading out over `radiusMm`. */
export function addHill(plot: HousePlot, centre: Point, radiusMm: number, heightMm: number): GroundEdit {
  if (radiusMm < 1000) {
    return { ok: false, reason: 'A hill or hollow is at least 1 m across.' };
  }
  const base = plot.ground.points;
  const points = [...withCorners(plot)];
  const id = nextIds(points);
  // The rim keeps today's ground; the top (or bottom) is raised (or lowered) from it.
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const p = {
      x: Math.round(centre.x + radiusMm * Math.cos(a)),
      y: Math.round(centre.y + radiusMm * Math.sin(a)),
    };
    if (!points.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= 300)) {
      points.push({ id: id(), ...p, heightMm: clampHeight(naturalHeight(base, p)) });
    }
  }
  const top = { x: Math.round(centre.x), y: Math.round(centre.y) };
  const rest = points.filter((q) => Math.hypot(q.x - top.x, q.y - top.y) > 300);
  rest.push({ id: id(), ...top, heightMm: clampHeight(naturalHeight(base, top) + heightMm) });
  return capped(rest);
}

/** Levels a round area at `heightMm`: points inside go, and a ring of points at that height takes their place. */
export function flattenArea(plot: HousePlot, centre: Point, radiusMm: number, heightMm: number): GroundEdit {
  if (radiusMm < 500) {
    return { ok: false, reason: 'An area to flatten is at least 1 m across.' };
  }
  const kept = plot.ground.points.filter((p) => Math.hypot(p.x - centre.x, p.y - centre.y) > radiusMm);
  const id = nextIds(plot.ground.points);
  const ring: HeightPoint[] = [
    { id: id(), x: Math.round(centre.x), y: Math.round(centre.y), heightMm: clampHeight(heightMm) },
  ];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ring.push({
      id: id(),
      x: Math.round(centre.x + radiusMm * Math.cos(a)),
      y: Math.round(centre.y + radiusMm * Math.sin(a)),
      heightMm: clampHeight(heightMm),
    });
  }
  return capped([...kept, ...ring]);
}

/** Moves every point halfway towards what the others say about its place: sharp bumps soften. */
export function smoothGround(points: readonly HeightPoint[]): GroundEdit {
  if (points.length < 3) {
    return { ok: true, points: [...points] };
  }
  return {
    ok: true,
    points: points.map((p) => {
      const others = points.filter((q) => q !== p);
      return { ...p, heightMm: clampHeight((p.heightMm + naturalHeight(others, p)) / 2) };
    }),
  };
}

/** Removes the point nearest `at` (within 500 mm). */
export function removeHeightPoint(points: readonly HeightPoint[], at: PlotPoint): HeightPoint[] {
  let best: HeightPoint | null = null;
  let bestD = 500;
  for (const p of points) {
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return points.filter((p) => p !== best);
}
