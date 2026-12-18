import { area, type Point, pointInPolygon } from '../geometry/math';
import { offsetPolygon, placedPolygon } from './place';
import {
  type GroundMode,
  type HouseLayout,
  type HousePlot,
  type HouseRoom,
  OUTDOOR_LIMITS,
  type PlotPoint,
} from './types';

/** The plot (PLAN section 21.2, ADR-147): its first outline round the house and the edits to it. */

const O = OUTDOOR_LIMITS;

/** A plot with no outline yet and flat ground: what a house without one gets. */
export function emptyPlot(mode: GroundMode = 'flat'): HousePlot {
  return { outline: [], ground: { mode, points: [], cover: 'grass', areas: [] } };
}

/** The thickest wall of the rooms, so outlines round the house start outside its walls. */
const thickestWall = (rooms: readonly HouseRoom[]): number =>
  Math.max(0, ...rooms.flatMap((r) => r.geometry.walls.map((w) => w.thicknessMm)));

/**
 * The first outline: a rectangle `firstPlotMarginMm` past the outside of every room on every floor, or a square of
 * `emptyPlotSideMm` centred on the origin when the house has no rooms yet. Anticlockwise, on 100 mm.
 */
export function firstPlotOutline(rooms: readonly HouseRoom[]): PlotPoint[] {
  if (rooms.length === 0) {
    const h = O.emptyPlotSideMm / 2;
    return rectangle(-h, -h, h, h);
  }
  const corners = rooms.flatMap(placedPolygon);
  const margin = O.firstPlotMarginMm + thickestWall(rooms);
  const snapDown = (v: number) => Math.floor(v / 100) * 100;
  const snapUp = (v: number) => Math.ceil(v / 100) * 100;
  return rectangle(
    snapDown(Math.min(...corners.map((p) => p.x)) - margin),
    snapDown(Math.min(...corners.map((p) => p.y)) - margin),
    snapUp(Math.max(...corners.map((p) => p.x)) + margin),
    snapUp(Math.max(...corners.map((p) => p.y)) + margin),
  );
}

export function rectangle(minX: number, minY: number, maxX: number, maxY: number): PlotPoint[] {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

/** The layout with a plot whose outline is set: a missing plot or empty outline is made round the house (v2). */
export function withPlot(layout: HouseLayout, rooms: readonly HouseRoom[]): HouseLayout {
  const plot = layout.plot ?? emptyPlot();
  const outline = plot.outline.length > 0 ? plot.outline : firstPlotOutline(rooms);
  return { ...layout, schemaVersion: O.layoutSchemaVersion, plot: { ...plot, outline } };
}

/** The plot's area in square metres. */
export const plotAreaM2 = (outline: readonly Point[]): number => area(outline) / 1_000_000;

/** The lengths of the plot's sides, the side from corner i to corner i + 1 first. */
export function sideLengths(outline: readonly Point[]): number[] {
  return outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return Math.hypot(q.x - p.x, q.y - p.y);
  });
}

/** True when the point lies on the plot; anywhere does when it has no outline. */
export const onPlot = (plot: HousePlot | null | undefined, p: Point): boolean =>
  !plot || plot.outline.length < 3 || pointInPolygon(p, plot.outline);

const snap = (v: number, step: number) => Math.round(v / step) * step;

/** Moves corner `index` to `to` (on 100 mm), squaring it up with its neighbours when within 300 mm of square. */
export function movePlotCorner(outline: readonly PlotPoint[], index: number, to: Point): PlotPoint[] {
  const n = outline.length;
  const prev = outline[(index - 1 + n) % n];
  const next = outline[(index + 1) % n];
  let x = snap(to.x, 100);
  let y = snap(to.y, 100);
  for (const neighbour of [prev, next]) {
    if (Math.abs(x - neighbour.x) <= 300) x = neighbour.x;
    if (Math.abs(y - neighbour.y) <= 300) y = neighbour.y;
  }
  return outline.map((p, i) => (i === index ? { x, y } : p));
}

/** A new corner halfway along side `index` (from corner index to index + 1). */
export function addPlotCorner(outline: readonly PlotPoint[], index: number): PlotPoint[] {
  const a = outline[index];
  const b = outline[(index + 1) % outline.length];
  const mid = { x: snap((a.x + b.x) / 2, 100), y: snap((a.y + b.y) / 2, 100) };
  return [...outline.slice(0, index + 1), mid, ...outline.slice(index + 1)];
}

export function removePlotCorner(outline: readonly PlotPoint[], index: number): PlotPoint[] {
  return outline.filter((_, i) => i !== index);
}

/** Moves side `index` out (or in, negative) along its normal by `byMm`, keeping it parallel. */
export function movePlotSide(outline: readonly PlotPoint[], index: number, byMm: number): PlotPoint[] {
  const n = outline.length;
  const a = outline[index];
  const b = outline[(index + 1) % n];
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  // Outward for an anticlockwise outline: the right of the side's direction.
  const sign = signedArea(outline) > 0 ? 1 : -1;
  const nx = (sign * (b.y - a.y)) / length;
  const ny = (sign * -(b.x - a.x)) / length;
  const dx = Math.round(nx * byMm);
  const dy = Math.round(ny * byMm);
  return outline.map((p, i) => (i === index || i === (index + 1) % n ? { x: p.x + dx, y: p.y + dy } : p));
}

const signedArea = (points: readonly Point[]): number =>
  points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + p.x * q.y - q.x * p.y;
  }, 0);

/** A rectangular plot of the typed size, centred where the current outline's bounds are centred. */
export function resizePlotRectangle(
  outline: readonly PlotPoint[],
  widthMm: number,
  depthMm: number,
): PlotPoint[] {
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const cx = outline.length > 0 ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
  const cy = outline.length > 0 ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
  const w = snap(widthMm, 100) / 2;
  const d = snap(depthMm, 100) / 2;
  return rectangle(snap(cx - w, 100), snap(cy - d, 100), snap(cx + w, 100), snap(cy + d, 100));
}

/** True when the outline is a rectangle with sides along x and y (so its size can be typed). */
export function isAxisRectangle(outline: readonly Point[]): boolean {
  if (outline.length !== 4) return false;
  const xs = new Set(outline.map((p) => p.x));
  const ys = new Set(outline.map((p) => p.y));
  return xs.size === 2 && ys.size === 2;
}

/**
 * The ground the house stands on, levelled at the ground floor's base (ADR-148): each ground-floor room's outline
 * moved out past its walls by `padMarginMm`.
 */
export function housePad(rooms: readonly HouseRoom[]): Point[][] {
  return rooms
    .filter((r) => r.floorLevel === 0)
    .map((r) => offsetPolygon(placedPolygon(r), thickestWall([r]) + O.padMarginMm));
}
