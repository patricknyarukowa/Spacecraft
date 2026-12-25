import type { SceneItem } from '@spacecraft/shared/models';
import { interiorWallOutline } from '../geometry/build';
import type { WallFrame } from '../geometry/edit';
import { area, distance, type Point, signedArea2 } from '../geometry/math';
import { openingSymbol, type PlanArc } from '../geometry/opening-symbols';
import { formatArea, formatLength, type LengthUnits } from '../geometry/units';
import type { HouseDocument } from '../house/document';
import { poolOutline } from '../house/garden';
import { wallPieces, type WallPiece } from '../house/join';
import { boundsOf, offsetPolygon, placedPolygon, placedWalls, toHouse } from '../house/place';
import { arrowHead, stairArrow, stairPlan } from '../house/stairs';
import type { HouseRoom } from '../house/types';
import { footprintCorners, itemFootprint, roomCentre } from '../scene/layout';
import { houseSchedule, type ScheduledFloor, type ScheduledOpening } from './schedule';
import {
  box,
  FAINT,
  INK,
  line,
  MUTED,
  roughWidth,
  RULE,
  type Sheet,
  type SheetMark,
  text,
  type TextMark,
} from './sheet';

/** Paper sizes the drawings are laid out on, landscape. */
export const PAPER = {
  a3: { name: 'A3', widthMm: 420, heightMm: 297 },
  a4: { name: 'A4', widthMm: 297, heightMm: 210 },
} as const;
export type PaperSize = keyof typeof PAPER;

export interface SheetOptions {
  readonly paper: PaperSize;
  readonly units: LengthUnits;
  readonly projectName: string;
  readonly versionName: string;
  /** The date to print, already written out for the reader. */
  readonly date: string;
  readonly showFurniture: boolean;
  /** A catalogue item's name, for its label on the plan. */
  readonly itemName: (item: SceneItem) => string;
  readonly sheetNumber?: number;
  readonly sheetCount?: number;
}

/** The scales architects draw at. Imperial ones are 1/2, 1/4, 1/8, 1/16 and 1/32 of an inch to the foot, and beyond. */
export const SCALES: Record<LengthUnits, readonly number[]> = {
  metric: [20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1250, 2000, 2500],
  imperial: [24, 48, 64, 96, 128, 192, 240, 384, 480, 600, 768, 960, 1200, 2400],
};

const INCHES_PER_FOOT: Record<number, string> = {
  24: '1/2″ = 1′',
  48: '1/4″ = 1′',
  96: '1/8″ = 1′',
  192: '1/16″ = 1′',
  384: '1/32″ = 1′',
};

/** The largest scale at which a drawing this size (real mm) fits the space (paper mm). */
export function chooseScale(widthMm: number, heightMm: number, space: Size, units: LengthUnits): number {
  const need = Math.max(widthMm / space.w, heightMm / space.h);
  const scales = SCALES[units];
  return scales.find((s) => s >= need) ?? Math.ceil(need / 500) * 500;
}

export const scaleText = (scale: number, units: LengthUnits): string =>
  units === 'imperial' && INCHES_PER_FOOT[scale] ? `1:${scale} (${INCHES_PER_FOOT[scale]})` : `1:${scale}`;

interface Size {
  readonly w: number;
  readonly h: number;
}

const WALL = '#33302c';
const PAPER_WHITE = '#ffffff';
const FURNITURE = '#b7b0a6';

/** Everything a sheet needs to know about its own layout, in paper mm. */
interface Frame {
  readonly paper: (typeof PAPER)[PaperSize];
  /** Text and spacing are this much smaller on A4 than on A3. */
  readonly k: number;
  readonly margin: number;
  readonly column: { readonly x: number; readonly w: number };
  readonly drawing: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

function frameOf(size: PaperSize): Frame {
  const paper = PAPER[size];
  const k = size === 'a3' ? 1 : 0.88;
  const margin = 10 * k;
  const w = 84 * k;
  const x = paper.widthMm - margin - w;
  return {
    paper,
    k,
    margin,
    column: { x, w },
    drawing: { x: margin, y: margin, w: x - margin, h: paper.heightMm - 2 * margin },
  };
}

/** A length as it is written on a drawing: metres without the unit (the title block says so), feet and inches with. */
const dimension = (mm: number, units: LengthUnits): string => {
  const value = formatLength(Math.round(mm / 10) * 10, units);
  return units === 'metric' ? value.replace(/ m$/, '') : value;
};

// ---- A floor ----

/**
 * One floor drawn as an architect's plan (PLAN section 27): walls cut and filled, doors with their swings, windows,
 * stairs with the way up, each room's name, size and area, wall lengths inside the rooms, openings along each outside
 * wall and the overall size; then a column with the floor's rooms, doors and windows, a scale bar and the title block.
 * Everything on the drawing is to the scale it states, printed at 100%.
 */
export function planSheet(doc: HouseDocument, level: number, options: SheetOptions): Sheet {
  const f = frameOf(options.paper);
  const rooms = doc.rooms.filter((r) => r.floorLevel === level);
  const pieces = wallPieces(rooms);
  const floor = houseSchedule(doc).find((s) => s.level === level);
  const outer = boundsOf([
    ...rooms.flatMap(placedPolygon),
    ...pieces.filter((p) => !p.open).flatMap(pieceQuad),
  ]);

  const room = 25 * f.k;
  const space = { w: f.drawing.w - 2 * room, h: f.drawing.h - 2 * room };
  const scale = chooseScale(outer.maxX - outer.minX, outer.maxY - outer.minY, space, options.units);
  const to = projection(outer, scale, f);
  const map = (points: readonly Point[]) => points.map(to);

  const marks: SheetMark[] = wallBands(rooms).map((q) => ({ kind: 'polygon', points: map(q), fill: WALL }));
  for (const r of rooms) {
    marks.push({ kind: 'polygon', points: map(placedPolygon(r)), fill: PAPER_WHITE });
  }
  marks.push(...stairMarks(doc, level, to, f.k));
  if (options.showFurniture) {
    for (const r of rooms) marks.push(...furnitureMarks(r, doc.scenes[r.id]?.items ?? [], to, f.k, options));
  }
  for (const piece of pieces) {
    if (!piece.open)
      marks.push({ kind: 'polygon', points: map(pieceQuad(piece)), fill: WALL, stroke: WALL, widthMm: 0.1 });
  }
  for (const r of rooms) {
    for (const w of r.geometry.interiorWalls ?? []) {
      marks.push({
        kind: 'polygon',
        points: map(interiorWallOutline(w).map((p) => toHouse(r, p))),
        fill: WALL,
      });
    }
  }
  for (const piece of pieces) {
    if (piece.open) {
      const [a, b, c, d] = map(pieceQuad(piece));
      marks.push({ kind: 'polygon', points: [a, b, c, d], fill: PAPER_WHITE });
      marks.push(line([a, b], 0.18, MUTED, [1.2, 0.8]), line([d, c], 0.18, MUTED, [1.2, 0.8]));
    }
    marks.push(...openingMarks(piece, to, floor?.openings ?? [], f.k));
  }
  for (const r of rooms) {
    marks.push(...insideDimensions(r, to, scale, f.k, options.units));
  }
  for (const r of rooms) {
    marks.push(...roomLabel(r, to, scale, f.k, options.units));
  }
  marks.push(...outsideDimensions(pieces, outer, to, f.k, options.units));

  const title = `${floor?.name ?? 'Floor'} plan`;
  if (floor) marks.push(...columnTables(floor, f, options));
  marks.push(...titleBlock(title, scale, f, options, dimensionNote(options.units)));
  return { widthMm: f.paper.widthMm, heightMm: f.paper.heightMm, title, marks };
}

const dimensionNote = (units: LengthUnits): string =>
  `${units === 'metric' ? 'Dimensions in metres' : 'Dimensions in feet and inches'}. Room sizes are between wall faces.`;

/** House millimetres (y north) to paper millimetres (y down), the drawing centred in its space. */
function projection(
  b: { minX: number; maxX: number; minY: number; maxY: number },
  scale: number,
  f: Frame,
): (p: Point) => Point {
  const cx = f.drawing.x + f.drawing.w / 2;
  const cy = f.drawing.y + f.drawing.h / 2;
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  return (p) => ({ x: cx + (p.x - mx) / scale, y: cy - (p.y - my) / scale });
}

const pieceQuad = ({ a, b, n, inner, outer }: WallPiece): Point[] => [
  { x: a.x + n.x * inner, y: a.y + n.y * inner },
  { x: b.x + n.x * inner, y: b.y + n.y * inner },
  { x: b.x + n.x * outer, y: b.y + n.y * outer },
  { x: a.x + n.x * outer, y: a.y + n.y * outer },
];

/**
 * Every room's walls as one solid band round it, under the rooms: the pieces drawn over it stop at their room's corners,
 * which left gaps where outside walls meet and where the walls of several rooms do.
 */
const wallBands = (rooms: readonly HouseRoom[]): Point[][] =>
  rooms.map((r) => offsetPolygon(placedPolygon(r), Math.min(...r.geometry.walls.map((w) => w.thicknessMm))));

function openingMarks(
  piece: WallPiece,
  to: (p: Point) => Point,
  schedule: readonly ScheduledOpening[],
  k: number,
): SheetMark[] {
  const length = distance(piece.a, piece.b) || 1;
  const ux = (piece.b.x - piece.a.x) / length;
  const uy = (piece.b.y - piece.a.y) / length;
  const from = { x: piece.a.x + piece.n.x * piece.inner, y: piece.a.y + piece.n.y * piece.inner };
  const thicknessMm = piece.outer - piece.inner;
  const frame = {
    wall: { id: piece.wallId, thicknessMm },
    from,
    length,
    ux,
    uy,
    nx: piece.n.x,
    ny: piece.n.y,
  } as unknown as WallFrame;
  const marks: SheetMark[] = [];
  for (const o of piece.openings) {
    // The other room's door is read from its side: hinge and swing the other way round here.
    const door =
      o.door && o.fromOtherSide
        ? {
            ...o.door,
            hinge: o.door.hinge === 'right' ? 'left' : 'right',
            swing: o.door.swing === 'out' ? 'in' : 'out',
          }
        : o.door;
    const symbol = openingSymbol({ id: o.openingId, wallId: piece.wallId, ...o, door } as never, frame);
    marks.push({ kind: 'polygon', points: symbol.gap.map(to), fill: PAPER_WHITE });
    const [a, b, c, d] = symbol.gap.map(to);
    marks.push(line([a, d], 0.25), line([b, c], 0.25));
    for (const [p, q] of symbol.lines) marks.push(line([to(p), to(q)], 0.25));
    for (const [p, q] of symbol.dashed) marks.push(line([to(p), to(q)], 0.18, MUTED, [1, 0.7]));
    for (const arc of symbol.arcs) marks.push(line(arcPoints(arc).map(to), 0.13, MUTED));

    const tag = schedule.find((s) => s.roomId === o.roomId && s.openingId === o.openingId)?.tag;
    if (tag) {
      const s = o.offsetMm + o.widthMm / 2;
      // Outside the wall; for a door that opens that way, on its other side.
      const side = piece.kind === 'shared' && door?.swing === 'out' ? -1 : 1;
      const face = side === 1 ? thicknessMm : 0;
      const on = { x: from.x + ux * s + piece.n.x * face, y: from.y + uy * s + piece.n.y * face };
      const edge = to(on);
      const beyond = to({ x: on.x + piece.n.x * side * 1000, y: on.y + piece.n.y * side * 1000 });
      const d2 = distance(edge, beyond) || 1;
      const size = 1.9 * k;
      const far = 2 * k;
      marks.push(
        text(
          {
            x: edge.x + ((beyond.x - edge.x) / d2) * far,
            y: edge.y + ((beyond.y - edge.y) / d2) * far + size * 0.35,
          },
          tag,
          size,
          { font: 'bold', align: 'center', halo: true },
        ),
      );
    }
  }
  return marks;
}

/** A quarter circle as short straight runs: smooth at any size a sheet is printed. */
export function arcPoints(arc: PlanArc, steps = 16): Point[] {
  const start = Math.atan2(arc.from.y - arc.centre.y, arc.from.x - arc.centre.x);
  let sweep = Math.atan2(arc.to.y - arc.centre.y, arc.to.x - arc.centre.x) - start;
  if (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < -Math.PI) sweep += 2 * Math.PI;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + (sweep * i) / steps;
    return { x: arc.centre.x + arc.radius * Math.cos(angle), y: arc.centre.y + arc.radius * Math.sin(angle) };
  });
}

function furnitureMarks(
  room: HouseRoom,
  items: readonly SceneItem[],
  to: (p: Point) => Point,
  k: number,
  options: SheetOptions,
): SheetMark[] {
  return items.flatMap((item) => {
    const corners = footprintCorners(itemFootprint(item)).map((p) => to(toHouse(room, p)));
    const [a, b, c] = corners;
    const wide = distance(a, b);
    const deep = distance(b, c);
    const name = options.itemName(item);
    const size = 1.7 * k;
    const long = Math.max(wide, deep);
    const mark: SheetMark = { kind: 'polygon', points: corners, stroke: FURNITURE, widthMm: 0.15 };
    // Named only where the name fits: a crowd of tiny words helps nobody.
    if (Math.min(wide, deep) < size * 1.6 || long < roughWidth(name, size) * 0.8) return [mark];
    const [p, q] = wide >= deep ? [a, b] : [b, c];
    const middle = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
    return [mark, centred(name, middle, p, q, size, { colour: FAINT, maxWidthMm: long * 0.92 })];
  });
}

/** Text centred on a point, running along p to q and never upside down. */
function centred(
  value: string,
  at: Point,
  p: Point,
  q: Point,
  sizeMm: number,
  more: Partial<TextMark> = {},
): TextMark {
  let angle = (Math.atan2(-(q.y - p.y), q.x - p.x) * 180) / Math.PI;
  if (angle > 90.5) angle -= 180;
  if (angle <= -89.5) angle += 180;
  const turn = (angle * Math.PI) / 180;
  const drop = sizeMm * 0.35;
  return text({ x: at.x + Math.sin(turn) * drop, y: at.y + Math.cos(turn) * drop }, value, sizeMm, {
    align: 'center',
    angleDeg: Math.round(angle * 100) / 100,
    ...more,
  });
}

function stairMarks(doc: HouseDocument, level: number, to: (p: Point) => Point, k: number): SheetMark[] {
  const marks: SheetMark[] = [];
  const heightOf = (l: number) => doc.layout.floors.find((f) => f.level === l)?.heightMm ?? 2800;
  for (const stair of doc.layout.stairs) {
    const up = stair.level === level;
    if (!up && stair.level !== level - 1) continue;
    const plan = stairPlan(stair, heightOf(stair.level));
    for (const tread of plan.treads) {
      marks.push({
        kind: 'polygon',
        points: tread.outline.map(to),
        fill: PAPER_WHITE,
        stroke: MUTED,
        widthMm: 0.15,
      });
    }
    if (!up) {
      marks.push({ kind: 'polygon', points: plan.hole.map(to), stroke: INK, widthMm: 0.2, dash: [1.4, 0.8] });
      for (const [p, q] of plan.railings) marks.push(line([to(p), to(q)], 0.35));
    }
    const steps = stairArrow(plan, 0).line.map(to);
    const walk = up ? steps : [...steps].reverse();
    if (walk.length < 2) continue;
    marks.push(line(walk, 0.2));
    marks.push({
      kind: 'polygon',
      fill: INK,
      points: arrowHead(walk[walk.length - 2], walk[walk.length - 1], 1.6 * k),
    });
    marks.push(
      text({ x: walk[0].x, y: walk[0].y + 0.7 * k }, up ? 'UP' : 'DN', 2 * k, {
        font: 'bold',
        align: 'center',
        halo: true,
      }),
    );
  }
  return marks;
}

const middleOf = (points: readonly Point[]): Point => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
});

function roomLabel(
  room: HouseRoom,
  to: (p: Point) => Point,
  scale: number,
  k: number,
  units: LengthUnits,
): SheetMark[] {
  const at = to(toHouse(room, roomCentre(room.geometry)));
  const polygon = placedPolygon(room);
  const b = boundsOf(polygon);
  const width = (b.maxX - b.minX) / scale;
  const height = (b.maxY - b.minY) / scale;
  const max = Math.max(6, width * 0.62);
  const size = Math.min(3.4 * k, Math.max(1.8 * k, height / 7));
  const more = { align: 'center', halo: true, maxWidthMm: max } as const;
  const marks: SheetMark[] = [
    text({ x: at.x, y: at.y - size * 0.2 }, room.name, size, { ...more, font: 'bold' }),
  ];
  // A cupboard keeps to its name and area; its lengths are on the drawing and in the table.
  const small = size * 0.72;
  marks.push(text({ x: at.x, y: at.y + size * 0.95 }, formatArea(area(polygon), units), small, more));
  if (height > size * 6 && width > 18 * k) {
    const local = boundsOf(room.geometry.corners);
    marks.push(
      text(
        { x: at.x, y: at.y + size * 1.95 },
        `${formatLength(local.maxX - local.minX, units)} × ${formatLength(local.maxY - local.minY, units)}`,
        small,
        { ...more, colour: MUTED },
      ),
    );
  }
  return marks;
}

/** A dimension line with slashes at its ends and its length on it. Paper mm. */
function dimensionLine(p: Point, q: Point, value: string, k: number, below = false): SheetMark[] {
  const d = distance(p, q);
  if (d < 0.01) return [];
  const u = { x: (q.x - p.x) / d, y: (q.y - p.y) / d };
  const t = 0.9 * k;
  const slash = (c: Point) =>
    line(
      [
        { x: c.x - (u.x - u.y) * t, y: c.y - (u.y + u.x) * t },
        { x: c.x + (u.x - u.y) * t, y: c.y + (u.y + u.x) * t },
      ],
      0.25,
    );
  const marks: SheetMark[] = [line([p, q], 0.13, MUTED), slash(p), slash(q)];
  if (value) {
    const size = 2 * k;
    const middle = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    const aside = below ? size * 1.15 : 0;
    marks.push(
      centred(value, { x: middle.x + u.y * aside, y: middle.y + Math.abs(u.x) * aside }, p, q, size, {
        halo: !below,
      }),
    );
  }
  return marks;
}

/**
 * Wall lengths just inside each room. A rectangle needs two, on the walls with the least in the way; any other shape
 * gets every wall.
 */
function insideDimensions(
  room: HouseRoom,
  to: (p: Point) => Point,
  scale: number,
  k: number,
  units: LengthUnits,
): SheetMark[] {
  const walls = placedWalls(room);
  const plain =
    walls.length === 4 &&
    Math.abs(walls[0].length - walls[2].length) < 5 &&
    Math.abs(walls[1].length - walls[3].length) < 5;
  const quieter = (i: number, j: number) =>
    walls[j].openings.length < walls[i].openings.length ? walls[j] : walls[i];
  const shown = plain ? [quieter(0, 2), quieter(1, 3)] : walls;
  const inset = 5 * k * scale;
  return shown.flatMap((w) => {
    if (w.length / scale < 7 * k) return [];
    const p = { x: w.a.x - w.n.x * inset, y: w.a.y - w.n.y * inset };
    const q = { x: w.b.x - w.n.x * inset, y: w.b.y - w.n.y * inset };
    return dimensionLine(to(p), to(q), dimension(w.length, units), k);
  });
}

interface Side {
  readonly n: Point;
  /** The value along the side of a house point. */
  readonly along: (p: Point) => number;
  /** The paper point at a value along the side, this far (paper mm) outside the house. */
  readonly at: (value: number, outMm: number) => Point;
  readonly overall: readonly [number, number] | null;
}

/** Along each side: where its walls, doors and windows start and stop, then (below and left) the overall size. */
function outsideDimensions(
  pieces: readonly WallPiece[],
  outer: { minX: number; maxX: number; minY: number; maxY: number },
  to: (p: Point) => Point,
  k: number,
  units: LengthUnits,
): SheetMark[] {
  const { minX, maxX, minY, maxY } = outer;
  const shift = (p: Point, x: number, y: number): Point => ({ x: p.x + x, y: p.y + y });
  const sides: Side[] = [
    {
      n: { x: 0, y: -1 },
      along: (p) => p.x,
      at: (v, d) => shift(to({ x: v, y: minY }), 0, d),
      overall: [minX, maxX],
    },
    {
      n: { x: 0, y: 1 },
      along: (p) => p.x,
      at: (v, d) => shift(to({ x: v, y: maxY }), 0, -d),
      overall: null,
    },
    {
      n: { x: -1, y: 0 },
      along: (p) => p.y,
      at: (v, d) => shift(to({ x: minX, y: v }), -d, 0),
      overall: [minY, maxY],
    },
    { n: { x: 1, y: 0 }, along: (p) => p.y, at: (v, d) => shift(to({ x: maxX, y: v }), d, 0), overall: null },
  ];
  const marks: SheetMark[] = [];
  for (const side of sides) {
    const stops: number[] = [];
    for (const p of pieces) {
      if (p.kind !== 'outside' || p.open || p.n.x * side.n.x + p.n.y * side.n.y < 0.999) continue;
      const length = distance(p.a, p.b) || 1;
      const from = side.along(p.a);
      const dir = (side.along(p.b) - from) / length;
      stops.push(from, side.along(p.b));
      for (const o of p.openings) {
        stops.push(from + dir * o.offsetMm, from + dir * (o.offsetMm + o.widthMm));
      }
    }
    const chain = [...stops].sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 5);
    let used = 0;
    if (chain.length > 2 || (chain.length === 2 && !side.overall)) {
      used = 8 * k;
      for (let i = 1; i < chain.length; i++) {
        const [p, q] = [side.at(chain[i - 1], used), side.at(chain[i], used)];
        const gap = chain[i] - chain[i - 1];
        const value = dimension(gap, units);
        // The thickness of a wall between two rooms isn't written: it is drawn, and the numbers would pile up.
        const fits = distance(p, q) >= roughWidth(value, 2 * k) + 1.5 * k;
        marks.push(...dimensionLine(p, q, gap < 300 ? '' : value, k, !fits));
      }
    }
    if (side.overall) {
      const [a, b] = side.overall;
      const d = used + 8 * k;
      marks.push(...dimensionLine(side.at(a, d), side.at(b, d), dimension(b - a, units), k));
      for (const v of [a, b]) marks.push(line([side.at(v, 2 * k), side.at(v, d + 1.5 * k)], 0.1, FAINT));
    }
  }
  return marks;
}

// ---- The column on the right ----

const TITLE_BLOCK = 66;

/** The floor's rooms, then its doors and windows. A floor with more than fits says how many are only in the full list. */
function columnTables(floor: ScheduledFloor, f: Frame, options: SheetOptions): SheetMark[] {
  const u = options.units;
  const len = (mm: number) => dimension(mm, u);
  const rows: { cells: string[]; head?: boolean; gap?: boolean }[] = [
    { cells: ['Room', 'Size', 'Area'], head: true },
    ...floor.rooms.map((r) => ({
      cells: [r.name, `${len(r.widthMm)} × ${len(r.lengthMm)}`, formatArea(r.areaMm2, u)],
    })),
    { cells: ['Total', '', formatArea(floor.areaMm2, u)], head: true },
  ];
  if (floor.openings.length > 0) {
    rows.push(
      { cells: ['No.', 'Type', 'W × H', 'Sill'], head: true, gap: true },
      ...floor.openings.map((o) => ({
        cells: [
          o.tag,
          o.name,
          `${len(o.widthMm)} × ${len(o.heightMm)}`,
          o.sillMm === null ? '' : len(o.sillMm),
        ],
      })),
    );
  }
  const x = f.column.x + 4 * f.k;
  const w = f.column.w - 8 * f.k;
  const top = f.margin + 7 * f.k;
  const space = f.paper.heightMm - f.margin - TITLE_BLOCK * f.k - top - 2;
  const row = Math.min(4.6 * f.k, Math.max(2.7 * f.k, space / (rows.length + 1)));
  const fits = Math.floor(space / row) - 1;
  const shown = rows.length > fits ? rows.slice(0, fits - 1) : rows;
  const size = row * 0.5;
  const marks: SheetMark[] = [];
  let y = top;
  for (const r of shown) {
    if (r.gap) y += row;
    const four = r.cells.length === 4;
    const stops = four ? [0, 0.12, 0.84, 1] : [0, 0.72, 1];
    const widths = four ? [0.11, 0.4, 0.34, 0.15] : [0.4, 0.34, 0.26];
    r.cells.forEach((c, i) => {
      if (!c) return;
      const right = four ? i >= 2 : i >= 1;
      marks.push(
        text({ x: x + w * stops[i], y }, c, size, {
          font: r.head ? 'bold' : 'regular',
          align: right ? 'right' : 'left',
          maxWidthMm: w * widths[i] * 0.96,
        }),
      );
    });
    marks.push(
      line(
        [
          { x, y: y + row * 0.3 },
          { x: x + w, y: y + row * 0.3 },
        ],
        0.1,
        r.head ? MUTED : RULE,
      ),
    );
    y += row;
  }
  if (shown.length < rows.length) {
    marks.push(
      text({ x, y }, `${rows.length - shown.length} more in the list of rooms, doors and windows`, size, {
        colour: MUTED,
        maxWidthMm: w,
      }),
    );
  }
  return marks;
}

function titleBlock(
  title: string,
  scale: number,
  f: Frame,
  options: SheetOptions,
  note: string,
): SheetMark[] {
  const { k } = f;
  const { x: left, w: full } = f.column;
  const bottom = f.paper.heightMm - f.margin;
  const top = bottom - TITLE_BLOCK * k;
  const x = left + 4 * k;
  const w = full - 8 * k;
  const number = options.sheetNumber ? `Drawing ${options.sheetNumber} of ${options.sheetCount ?? 1}` : '';
  return [
    box(f.margin, f.margin, f.paper.widthMm - 2 * f.margin, f.paper.heightMm - 2 * f.margin, {
      stroke: INK,
      widthMm: 0.35,
    }),
    line(
      [
        { x: left, y: f.margin },
        { x: left, y: bottom },
      ],
      0.25,
    ),
    line(
      [
        { x: left, y: top },
        { x: left + full, y: top },
      ],
      0.25,
    ),
    text({ x, y: top + 8 * k }, options.projectName, 5.4 * k, { font: 'display', maxWidthMm: w }),
    text({ x, y: top + 13.5 * k }, options.versionName, 2.6 * k, { colour: MUTED, maxWidthMm: w }),
    text({ x, y: top + 22 * k }, title, 3.8 * k, { font: 'bold', maxWidthMm: w }),
    text({ x, y: top + 28 * k }, `Scale ${scaleText(scale, options.units)} at ${f.paper.name}`, 2.6 * k, {
      maxWidthMm: w,
    }),
    ...scaleBar(x, top + 32.5 * k, scale, k, options.units),
    text({ x, y: top + 46 * k }, options.date, 2.4 * k, { maxWidthMm: w * 0.58 }),
    text({ x: x + w, y: top + 46 * k }, number, 2.4 * k, { align: 'right', maxWidthMm: w * 0.4 }),
    line(
      [
        { x, y: top + 49 * k },
        { x: x + w, y: top + 49 * k },
      ],
      0.1,
      RULE,
    ),
    text({ x, y: top + 53.5 * k }, note, 2 * k, { colour: MUTED, maxWidthMm: w }),
    text({ x, y: top + 57 * k }, 'Print at 100% for the scale to be true.', 2 * k, {
      colour: MUTED,
      maxWidthMm: w,
    }),
    text({ x, y: top + 60.5 * k }, 'Check every size on site before building.', 2 * k, {
      colour: MUTED,
      maxWidthMm: w,
    }),
  ];
}

/** Alternating blocks of a round length, so a copy printed at any size can still be measured. */
function scaleBar(x: number, y: number, scale: number, k: number, units: LengthUnits): SheetMark[] {
  const unit = units === 'metric' ? 1000 : 304.8;
  const steps = units === 'metric' ? [0.5, 1, 2, 5, 10, 20, 50] : [1, 2, 4, 8, 16, 32, 64, 128];
  const most = 52 * k;
  const step = [...steps].reverse().find((s) => (s * 4 * unit) / scale <= most) ?? steps[0];
  const w = (step * unit) / scale;
  const h = 1.6 * k;
  const marks: SheetMark[] = [];
  for (let i = 0; i < 4; i++) {
    marks.push(
      box(x + i * w, y, w, h, { stroke: INK, widthMm: 0.15, fill: i % 2 === 0 ? INK : PAPER_WHITE }),
    );
  }
  for (let i = 0; i <= 4; i += 2) {
    marks.push(
      text(
        { x: x + i * w, y: y + h + 3 * k },
        `${step * i}${i === 4 ? (units === 'metric' ? ' m' : ' ft') : ''}`,
        2 * k,
        {
          align: i === 0 ? 'left' : 'center',
        },
      ),
    );
  }
  return marks;
}

// ---- The plot ----

const GROUND_TINT: Record<string, string> = {
  lawn: '#e4ecdc',
  decking: '#eaddcb',
  soil: '#e2d6c8',
  sand: '#f2ead6',
};
const PAVING_TINT = '#e8e5e0';
const WATER_TINT = '#d3e6ee';

/** The plot with the house on it: its sides' lengths, lawns, paths, pools, fences and trees. Null without a plot. */
export function sitePlanSheet(doc: HouseDocument, options: SheetOptions): Sheet | null {
  const plot = doc.layout.plot;
  if (!plot || plot.outline.length < 3) return null;
  const f = frameOf(options.paper);
  const ground = doc.rooms.filter((r) => r.floorLevel === 0);
  const pieces = wallPieces(ground).filter((p) => !p.open);
  const outline = plot.outline;
  const b = boundsOf([...outline, ...pieces.flatMap(pieceQuad)]);
  const space = { w: f.drawing.w - 28 * f.k, h: f.drawing.h - 28 * f.k };
  const scale = chooseScale(b.maxX - b.minX, b.maxY - b.minY, space, options.units);
  const to = projection(b, scale, f);
  const map = (points: readonly Point[]) => points.map(to);
  const { garden } = doc;

  const marks: SheetMark[] = [{ kind: 'polygon', points: map(outline), fill: '#f6f5f0' }];
  for (const s of garden.surfaces) {
    marks.push({
      kind: 'polygon',
      points: map(s.outline),
      fill: GROUND_TINT[s.material] ?? PAVING_TINT,
      stroke: FAINT,
      widthMm: 0.13,
    });
  }
  for (const p of garden.paths) marks.push(line(map(p.points), p.widthMm / scale, PAVING_TINT));
  for (const p of garden.pools) {
    const edge = poolOutline(p);
    if (p.surroundMm > 0) {
      marks.push({
        kind: 'polygon',
        points: map(offsetPolygon(edge, p.surroundMm)),
        fill: PAVING_TINT,
        stroke: FAINT,
        widthMm: 0.1,
      });
    }
    marks.push({ kind: 'polygon', points: map(edge), fill: WATER_TINT, stroke: MUTED, widthMm: 0.18 });
    const middle = to(middleOf(edge));
    marks.push(
      text({ x: middle.x, y: middle.y + 0.8 }, p.kind === 'pond' ? 'Pond' : 'Pool', 2.2 * f.k, {
        align: 'center',
      }),
    );
  }
  for (const item of garden.items) {
    marks.push({
      kind: 'polygon',
      points: map(footprintCorners(itemFootprint(item))),
      stroke: FURNITURE,
      widthMm: 0.15,
    });
  }
  for (const q of wallBands(ground)) marks.push({ kind: 'polygon', points: map(q), fill: WALL });
  for (const r of ground) marks.push({ kind: 'polygon', points: map(placedPolygon(r)), fill: '#dedad3' });
  for (const p of pieces) marks.push({ kind: 'polygon', points: map(pieceQuad(p)), fill: WALL });
  for (const r of ground) {
    const at = to(toHouse(r, roomCentre(r.geometry)));
    const width = (boundsOf(placedPolygon(r)).maxX - boundsOf(placedPolygon(r)).minX) / scale;
    if (width > 6) {
      marks.push(
        text({ x: at.x, y: at.y + 0.7 }, r.name, 2 * f.k, { align: 'center', maxWidthMm: width * 0.85 }),
      );
    }
  }
  for (const fence of garden.fences) marks.push(line(map(fence.points), 0.4, MUTED, [2, 0.6]));
  marks.push({ kind: 'polygon', points: map(outline), stroke: INK, widthMm: 0.4, dash: [4, 1, 0.8, 1] });

  const out = signedArea2(outline) > 0 ? 1 : -1;
  outline.forEach((a, i) => {
    const c = outline[(i + 1) % outline.length];
    const length = distance(a, c);
    if (length / scale < 8 * f.k) return;
    const off = (4 * f.k * scale * out) / length;
    const middle = to({ x: (a.x + c.x) / 2 + (c.y - a.y) * off, y: (a.y + c.y) / 2 - (c.x - a.x) * off });
    marks.push(centred(dimension(length, options.units), middle, to(a), to(c), 2.3 * f.k));
  });

  const built = houseSchedule(doc).find((s) => s.level === 0)?.areaMm2 ?? 0;
  const x = f.column.x + 4 * f.k;
  const w = f.column.w - 8 * f.k;
  const facts: [string, string][] = [
    ['Plot area', formatArea(area(outline), options.units)],
    ['Ground floor rooms', formatArea(built, options.units)],
    ...garden.surfaces.map((s): [string, string] => [
      s.material.replace('paving-', 'paving, ').replace(/^./, (c) => c.toUpperCase()),
      formatArea(area(s.outline), options.units),
    ]),
    ...garden.pools.map((p): [string, string] => [
      p.kind === 'pond' ? 'Pond' : 'Pool',
      formatArea(area(poolOutline(p)), options.units),
    ]),
  ];
  const row = 5 * f.k;
  const most = Math.floor((f.paper.heightMm - 2 * f.margin - TITLE_BLOCK * f.k - 10 * f.k) / row);
  facts.slice(0, most).forEach(([label, value], i) => {
    const y = f.margin + 8 * f.k + i * row;
    marks.push(
      text({ x, y }, label, 2.4 * f.k, { font: i === 0 ? 'bold' : 'regular', maxWidthMm: w * 0.6 }),
      text({ x: x + w, y }, value, 2.4 * f.k, { align: 'right', font: i === 0 ? 'bold' : 'regular' }),
      line(
        [
          { x, y: y + row * 0.3 },
          { x: x + w, y: y + row * 0.3 },
        ],
        0.1,
        RULE,
      ),
    );
  });
  const title = 'Site plan';
  marks.push(...titleBlock(title, scale, f, options, dimensionNote(options.units)));
  return { widthMm: f.paper.widthMm, heightMm: f.paper.heightMm, title, marks };
}

// ---- The list of rooms, doors and windows ----

/** A table, as Word lays it out itself and the PDF draws it. */
export interface ScheduleTable {
  readonly title: string;
  readonly columns: readonly { readonly name: string; readonly share: number; readonly right?: boolean }[];
  readonly rows: readonly (readonly string[])[];
  /** The last row is a total. */
  readonly total: boolean;
}

export function scheduleTables(doc: HouseDocument, units: LengthUnits): ScheduleTable[] {
  const floors = houseSchedule(doc);
  const openings = floors.flatMap((floor) => floor.openings.map((o) => ({ floor: floor.name, ...o })));
  const tables: ScheduleTable[] = [
    {
      title: 'Rooms',
      columns: [
        { name: 'Floor', share: 0.2 },
        { name: 'Room', share: 0.28 },
        { name: 'Size', share: 0.22, right: true },
        { name: 'Area', share: 0.15, right: true },
        { name: 'Ceiling', share: 0.15, right: true },
      ],
      rows: [
        ...floors.flatMap((floor) =>
          floor.rooms.map((r) => [
            floor.name,
            r.name,
            `${formatLength(r.widthMm, units)} × ${formatLength(r.lengthMm, units)}`,
            formatArea(r.areaMm2, units),
            formatLength(r.ceilingMm, units),
          ]),
        ),
        [
          'Total',
          '',
          '',
          formatArea(
            floors.reduce((s, x) => s + x.areaMm2, 0),
            units,
          ),
          '',
        ],
      ],
      total: true,
    },
  ];
  if (openings.length > 0) {
    tables.push({
      title: 'Doors and windows',
      columns: [
        { name: 'No.', share: 0.08 },
        { name: 'Floor', share: 0.18 },
        { name: 'Room', share: 0.22 },
        { name: 'Type', share: 0.2 },
        { name: 'Width', share: 0.11, right: true },
        { name: 'Height', share: 0.11, right: true },
        { name: 'Sill', share: 0.1, right: true },
      ],
      rows: openings.map((o) => [
        o.tag,
        o.floor,
        o.roomName,
        o.name,
        formatLength(o.widthMm, units),
        formatLength(o.heightMm, units),
        o.sillMm === null ? '' : formatLength(o.sillMm, units),
      ]),
      total: false,
    });
  }
  return tables;
}

/** The tables on as many A4 pages as they need, headings repeated. */
export function scheduleSheets(doc: HouseDocument, units: LengthUnits): Sheet[] {
  const { widthMm, heightMm } = PAPER.a4;
  const margin = 18;
  const w = widthMm - 2 * margin;
  const row = 6.6;
  const bottom = heightMm - margin;
  const pages: SheetMark[][] = [[]];
  let y = margin + 6;
  const page = () => pages[pages.length - 1];
  const draw = (cells: readonly string[], columns: ScheduleTable['columns'], bold: boolean) => {
    let x = margin;
    cells.forEach((c, i) => {
      const width = columns[i].share * w;
      if (c) {
        page().push(
          text({ x: columns[i].right ? x + width - 1.5 : x, y }, c, 3.1, {
            font: bold ? 'bold' : 'regular',
            align: columns[i].right ? 'right' : 'left',
            maxWidthMm: width - 3,
          }),
        );
      }
      x += width;
    });
    page().push(
      line(
        [
          { x: margin, y: y + 2 },
          { x: margin + w, y: y + 2 },
        ],
        bold ? 0.25 : 0.1,
        bold ? INK : RULE,
      ),
    );
    y += row;
  };
  const heading = (table: ScheduleTable, again: boolean) => {
    page().push(
      text({ x: margin, y }, again ? `${table.title}, continued` : table.title, 6, { font: 'display' }),
    );
    y += 10;
    draw(
      table.columns.map((c) => c.name),
      table.columns,
      true,
    );
  };
  const turnPage = () => {
    pages.push([]);
    y = margin + 6;
  };
  scheduleTables(doc, units).forEach((table, t) => {
    if (t > 0) y += 8;
    if (y + 10 + row * 3 > bottom) turnPage();
    heading(table, false);
    table.rows.forEach((cells, i) => {
      if (y > bottom) {
        turnPage();
        heading(table, true);
      }
      draw(cells, table.columns, table.total && i === table.rows.length - 1);
    });
  });
  return pages.map((marks) => ({ widthMm, heightMm, title: 'Rooms, doors and windows', marks }));
}
