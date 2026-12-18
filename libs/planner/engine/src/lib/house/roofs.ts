import { type Point, pointInPolygon } from '../geometry/math';
import { boundsOf, offsetPolygon, placedPolygon, rotatePoint } from './place';
import { HOUSE_LIMITS, type HouseRoof, type HouseRoom, type RoofType } from './types';

/**
 * Roofs (PLAN section 20.6, ADR-144). A roof piece is a rectangle of `widthMm` by `depthMm` centred on (x, y), its
 * ridge along its width (local x), turned in quarter turns. Its slopes start at the wall line and run on past it by
 * the overhang, dropping as they go.
 */

export interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A flat face of the roof: a slope (`roof`) or a wall end filled in the outside colour (`gable`). */
export interface RoofFace {
  readonly kind: 'roof' | 'gable';
  readonly points: Point3[];
}

export const ROOF_DEFAULTS: Record<RoofType, { pitchDeg: number }> = {
  flat: { pitchDeg: 0 },
  shed: { pitchDeg: 15 },
  gable: { pitchDeg: 35 },
  hip: { pitchDeg: 30 },
  pyramid: { pitchDeg: 30 },
};

export const DEFAULT_ROOF_OVERHANG_MM = 300;
/** A flat roof's thickness above its walls. */
export const FLAT_ROOF_MM = 150;
/** Cover the house makes at most this many pieces; more and it covers the whole floor with one. */
export const MAX_COVER_PIECES = 8;

/** The height of the ridge (or a shed's high side) above the wall tops. */
export function roofRise(roof: Pick<HouseRoof, 'type' | 'depthMm' | 'pitchDeg'>): number {
  const t = Math.tan((roof.pitchDeg * Math.PI) / 180);
  switch (roof.type) {
    case 'flat':
      return FLAT_ROOF_MM;
    case 'shed':
      return roof.depthMm * t;
    default:
      return (roof.depthMm / 2) * t;
  }
}

/** The roof's faces in the house, `baseMm` being the height of the wall tops it sits on. */
export function roofFaces(roof: HouseRoof, baseMm: number): RoofFace[] {
  const W = roof.widthMm / 2;
  const D = roof.depthMm / 2;
  const o = roof.overhangMm;
  const t = Math.tan((roof.pitchDeg * Math.PI) / 180);
  const We = W + o;
  const De = D + o;
  const eave = -o * t;
  const h = roofRise(roof);
  const faces: Array<{ kind: RoofFace['kind']; points: Point3[] }> = [];
  const p = (x: number, y: number, z: number): Point3 => ({ x, y, z });

  switch (roof.type) {
    case 'flat': {
      faces.push({ kind: 'roof', points: [p(-We, -De, h), p(We, -De, h), p(We, De, h), p(-We, De, h)] });
      break;
    }
    case 'shed': {
      // Low at -y, high at +y; the sides and the high wall under the slope are filled in.
      faces.push({
        kind: 'roof',
        points: [p(-We, -De, eave), p(We, -De, eave), p(We, De, h + o * t), p(-We, De, h + o * t)],
      });
      faces.push({ kind: 'gable', points: [p(-W, -D, 0), p(-W, D, h), p(-W, D, 0)] });
      faces.push({ kind: 'gable', points: [p(W, -D, 0), p(W, D, 0), p(W, D, h)] });
      faces.push({ kind: 'gable', points: [p(-W, D, 0), p(W, D, 0), p(W, D, h), p(-W, D, h)] });
      break;
    }
    case 'gable': {
      faces.push({ kind: 'roof', points: [p(-We, -De, eave), p(We, -De, eave), p(We, 0, h), p(-We, 0, h)] });
      faces.push({ kind: 'roof', points: [p(We, De, eave), p(-We, De, eave), p(-We, 0, h), p(We, 0, h)] });
      faces.push({ kind: 'gable', points: [p(-W, -D, 0), p(-W, 0, h), p(-W, D, 0)] });
      faces.push({ kind: 'gable', points: [p(W, D, 0), p(W, 0, h), p(W, -D, 0)] });
      break;
    }
    case 'hip':
    case 'pyramid': {
      // Equal pitch on every side: the ridge is as long as the width exceeds the depth (none for a pyramid).
      const half = roof.type === 'pyramid' ? 0 : Math.max(0, We - De);
      const r0 = p(-half, 0, h);
      const r1 = p(half, 0, h);
      const sw = p(-We, -De, eave);
      const se = p(We, -De, eave);
      const ne = p(We, De, eave);
      const nw = p(-We, De, eave);
      faces.push({ kind: 'roof', points: half > 0 ? [sw, se, r1, r0] : [sw, se, r0] });
      faces.push({ kind: 'roof', points: half > 0 ? [ne, nw, r0, r1] : [ne, nw, r0] });
      faces.push({ kind: 'roof', points: [se, ne, r1] });
      faces.push({ kind: 'roof', points: [nw, sw, r0] });
      break;
    }
  }
  return faces.map((f) => ({
    kind: f.kind,
    points: f.points.map((q) => {
      const turned = rotatePoint({ x: q.x, y: q.y }, roof.rotationDeg);
      return { x: turned.x + roof.x, y: turned.y + roof.y, z: baseMm + q.z };
    }),
  }));
}

/** The roof's outline on the plan, overhang included. */
export function roofOutline(roof: HouseRoof): Point[] {
  const W = roof.widthMm / 2 + roof.overhangMm;
  const D = roof.depthMm / 2 + roof.overhangMm;
  return [
    { x: -W, y: -D },
    { x: W, y: -D },
    { x: W, y: D },
    { x: -W, y: D },
  ].map((q) => {
    const turned = rotatePoint(q, roof.rotationDeg);
    return { x: turned.x + roof.x, y: turned.y + roof.y };
  });
}

export interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const isRightAngled = (points: readonly Point[]): boolean =>
  points.every((a, i) => {
    const b = points[(i + 1) % points.length];
    return Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5;
  });

/** A room's outline to its walls' outside faces; a room that isn't right-angled counts as its bounding rectangle. */
function outsideOutline(room: HouseRoom): Point[] {
  const thickness = Math.max(0, ...room.geometry.walls.map((w) => w.thicknessMm));
  const outline = offsetPolygon(placedPolygon(room), thickness);
  if (isRightAngled(outline)) {
    return outline;
  }
  const b = boundsOf(outline);
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
}

/**
 * Splits the area covered by `cover` and not by `leaveOut` into few axis-aligned rectangles: on a grid of every
 * outline's x and y, it takes the largest rectangle of cells left each time. A rectangle comes back as 1 piece, an L
 * or T as 2, a U as 3.
 */
export function splitIntoRectangles(
  cover: ReadonlyArray<readonly Point[]>,
  leaveOut: ReadonlyArray<readonly Point[]> = [],
): Rect[] {
  const all = [...cover, ...leaveOut];
  const unique = (values: number[]) => [...new Set(values.map((v) => Math.round(v)))].sort((a, b) => a - b);
  const xs = unique(all.flatMap((poly) => poly.map((q) => q.x)));
  const ys = unique(all.flatMap((poly) => poly.map((q) => q.y)));
  const cols = xs.length - 1;
  const rows = ys.length - 1;
  if (cols < 1 || rows < 1) {
    return [];
  }
  const filled: boolean[][] = [];
  for (let j = 0; j < rows; j++) {
    filled.push([]);
    for (let i = 0; i < cols; i++) {
      const c = { x: (xs[i] + xs[i + 1]) / 2, y: (ys[j] + ys[j + 1]) / 2 };
      filled[j].push(
        cover.some((poly) => pointInPolygon(c, poly)) && !leaveOut.some((poly) => pointInPolygon(c, poly)),
      );
    }
  }
  const rects: Rect[] = [];
  for (;;) {
    let best: { i0: number; j0: number; i1: number; j1: number; area: number } | null = null;
    for (let j0 = 0; j0 < rows; j0++) {
      for (let i0 = 0; i0 < cols; i0++) {
        if (!filled[j0][i0]) {
          continue;
        }
        // Grow right as far as cells are filled, then up while the whole span stays filled.
        let i1 = i0;
        while (i1 + 1 < cols && filled[j0][i1 + 1]) {
          i1++;
        }
        for (let width = i1; width >= i0; width--) {
          let j1 = j0;
          while (j1 + 1 < rows && rowFilled(filled[j1 + 1], i0, width)) {
            j1++;
          }
          const area = (xs[width + 1] - xs[i0]) * (ys[j1 + 1] - ys[j0]);
          if (!best || area > best.area) {
            best = { i0, j0, i1: width, j1, area };
          }
        }
      }
    }
    if (!best) {
      return rects;
    }
    for (let j = best.j0; j <= best.j1; j++) {
      for (let i = best.i0; i <= best.i1; i++) {
        filled[j][i] = false;
      }
    }
    rects.push({ x0: xs[best.i0], y0: ys[best.j0], x1: xs[best.i1 + 1], y1: ys[best.j1 + 1] });
  }
}

const rowFilled = (row: boolean[], from: number, to: number): boolean => {
  for (let i = from; i <= to; i++) {
    if (!row[i]) {
      return false;
    }
  }
  return true;
};

/**
 * Cover the house: roof pieces over the rooms of `level` to their outside walls, leaving out what the floor above
 * covers. Each piece's ridge runs along its longer side. More than {@link MAX_COVER_PIECES} pieces and one piece
 * covers the bounding rectangle instead. Ids come from `nextId`.
 */
export function coverFloor(
  rooms: readonly HouseRoom[],
  level: number,
  type: RoofType,
  nextId: () => string,
): HouseRoof[] {
  const outlines = rooms.filter((r) => r.floorLevel === level).map(outsideOutline);
  if (outlines.length === 0) {
    return [];
  }
  const above = rooms.filter((r) => r.floorLevel === level + 1).map(outsideOutline);
  let rects = splitIntoRectangles(outlines, above).filter(
    (r) => r.x1 - r.x0 >= HOUSE_LIMITS.minRoofSideMm && r.y1 - r.y0 >= HOUSE_LIMITS.minRoofSideMm,
  );
  if (rects.length > MAX_COVER_PIECES) {
    const b = boundsOf(outlines.flat());
    rects = [{ x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY }];
  }
  return rects.map((r) => {
    const w = Math.round(r.x1 - r.x0);
    const d = Math.round(r.y1 - r.y0);
    const alongX = w >= d;
    return {
      id: nextId(),
      level,
      type,
      x: Math.round((r.x0 + r.x1) / 2),
      y: Math.round((r.y0 + r.y1) / 2),
      widthMm: Math.min(HOUSE_LIMITS.maxRoofSideMm, alongX ? w : d),
      depthMm: Math.min(HOUSE_LIMITS.maxRoofSideMm, alongX ? d : w),
      rotationDeg: alongX ? 0 : 90,
      pitchDeg: ROOF_DEFAULTS[type].pitchDeg,
      overhangMm: DEFAULT_ROOF_OVERHANG_MM,
    };
  });
}
