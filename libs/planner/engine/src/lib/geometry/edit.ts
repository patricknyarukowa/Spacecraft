import type { GeometryCorner, GeometryOpening, GeometryWall, RoomGeometry } from '@spacecraft/shared/models';
import {
  GEOMETRY_LIMITS,
  DOOR_STYLES,
  OPENING_DEFAULTS,
  PASSAGE_STYLES,
  STYLE_HEIGHTS,
  STYLE_WIDTHS,
  type OpeningStyle,
  type OpeningType,
  WINDOW_STYLES,
} from './limits';

const stylesFor = (type: OpeningType): readonly string[] =>
  type === 'door' ? DOOR_STYLES : type === 'window' ? WINDOW_STYLES : PASSAGE_STYLES;
import { distance, signedArea2, type Point } from './math';
import { keepWallsOpen, openWall, openWallOf } from './open-wall';

// Pure editing operations for the floor-plan editor. Each returns a new geometry (inputs are never mutated) and
// keeps ids stable where it can, so photo wall tags and wall textures stay attached. They don't validate: the
// editor shows validateGeometry() messages before saving, and the server validates again.

const L = GEOMETRY_LIMITS;

/** A wall with its end points resolved. */
export interface WallFrame {
  readonly wall: GeometryWall;
  readonly index: number;
  readonly from: GeometryCorner;
  readonly to: GeometryCorner;
  readonly length: number;
  /** Unit vector from `from` to `to`. */
  readonly ux: number;
  readonly uy: number;
  /** Unit normal pointing out of the room (the side the wall's thickness goes). */
  readonly nx: number;
  readonly ny: number;
}

/** True when the corners run counter-clockwise (the stored orientation). */
export function isCounterClockwise(geometry: RoomGeometry): boolean {
  return signedArea2(geometry.corners) > 0;
}

export function wallFrames(geometry: RoomGeometry): WallFrame[] {
  const byId = new Map(geometry.corners.map((c) => [c.id, c]));
  const outwardSign = isCounterClockwise(geometry) ? 1 : -1;
  return geometry.walls.flatMap((wall, index) => {
    const from = byId.get(wall.from);
    const to = byId.get(wall.to);
    if (!from || !to) {
      return [];
    }
    const length = distance(from, to);
    const ux = length ? (to.x - from.x) / length : 1;
    const uy = length ? (to.y - from.y) / length : 0;
    // For a counter-clockwise room the inside is on the left of each wall, so outward is the right-hand normal.
    return [{ wall, index, from, to, length, ux, uy, nx: uy * outwardSign, ny: -ux * outwardSign }];
  });
}

export function wallFrame(geometry: RoomGeometry, wallId: string): WallFrame | undefined {
  return wallFrames(geometry).find((f) => f.wall.id === wallId);
}

/** The smallest unused id `prefix{n}` (ids are shared across corners, walls, openings and interior walls). */
export function nextId(geometry: RoomGeometry, prefix: 'c' | 'w' | 'o' | 'i'): string {
  const used = new Set(
    [...geometry.corners, ...geometry.walls, ...geometry.openings, ...(geometry.interiorWalls ?? [])].map(
      (e) => e.id,
    ),
  );
  let n = 1;
  while (used.has(`${prefix}${n}`)) {
    n++;
  }
  return `${prefix}${n}`;
}

const clampCoordinate = (v: number): number =>
  Math.max(-L.maxCoordinateMm, Math.min(L.maxCoordinateMm, Math.round(v)));

export function moveCorner(geometry: RoomGeometry, cornerId: string, to: Point): RoomGeometry {
  return keepWallsOpen(geometry, {
    ...geometry,
    corners: geometry.corners.map((c) =>
      c.id === cornerId ? { ...c, x: clampCoordinate(to.x), y: clampCoordinate(to.y) } : c,
    ),
  });
}

/** Moves every corner and interior wall by (dx, dy). */
export function translate(geometry: RoomGeometry, dx: number, dy: number): RoomGeometry {
  const shift = (p: Point): { x: number; y: number } => ({
    x: clampCoordinate(p.x + dx),
    y: clampCoordinate(p.y + dy),
  });
  const moved: RoomGeometry = {
    ...geometry,
    corners: geometry.corners.map((c) => ({ ...c, ...shift(c) })),
  };
  return geometry.interiorWalls
    ? {
        ...moved,
        interiorWalls: geometry.interiorWalls.map((w) => ({ ...w, from: shift(w.from), to: shift(w.to) })),
      }
    : moved;
}

/**
 * Sets a wall's length by moving its end corner along the wall's current direction (PLAN section 7.6); the next
 * wall stretches to follow. Openings on the wall keep their offsets from its start.
 */
export function setWallLength(geometry: RoomGeometry, wallId: string, lengthMm: number): RoomGeometry {
  const frame = wallFrame(geometry, wallId);
  if (!frame || frame.length === 0) {
    return geometry;
  }
  return moveCorner(geometry, frame.to.id, {
    x: frame.from.x + frame.ux * lengthMm,
    y: frame.from.y + frame.uy * lengthMm,
  });
}

export function setCeilingHeight(geometry: RoomGeometry, ceilingHeightMm: number): RoomGeometry {
  return keepWallsOpen(geometry, { ...geometry, ceilingHeightMm: Math.round(ceilingHeightMm) });
}

/** Sets one wall's thickness, or every wall's when `wallId` is null. */
export function setWallThickness(
  geometry: RoomGeometry,
  wallId: string | null,
  thicknessMm: number,
): RoomGeometry {
  const thickness = Math.round(thicknessMm);
  return {
    ...geometry,
    walls: geometry.walls.map((w) =>
      wallId === null || w.id === wallId ? { ...w, thicknessMm: thickness } : w,
    ),
  };
}

/**
 * Splits a wall by inserting a corner `atMm` along it (default: the middle). The first part keeps the wall's id, so
 * tags on it survive; openings past the split move to the new wall.
 */
export function splitWall(
  geometry: RoomGeometry,
  wallId: string,
  atMm?: number,
): { geometry: RoomGeometry; cornerId: string; wallId: string } | null {
  const frame = wallFrame(geometry, wallId);
  if (!frame || geometry.corners.length >= L.maxCorners) {
    return null;
  }
  const split = Math.round(atMm ?? frame.length / 2);
  if (split < L.minWallLengthMm || frame.length - split < L.minWallLengthMm) {
    return null;
  }
  const cornerId = nextId(geometry, 'c');
  const corner: GeometryCorner = {
    id: cornerId,
    x: clampCoordinate(frame.from.x + frame.ux * split),
    y: clampCoordinate(frame.from.y + frame.uy * split),
  };
  const withCorner = { ...geometry, corners: [...geometry.corners, corner] };
  const newWallId = nextId(withCorner, 'w');
  const fromIndex = geometry.corners.findIndex((c) => c.id === frame.from.id);
  const corners = [
    ...geometry.corners.slice(0, fromIndex + 1),
    corner,
    ...geometry.corners.slice(fromIndex + 1),
  ];
  const walls = geometry.walls.flatMap((w) =>
    w.id === wallId
      ? [
          { ...w, to: cornerId },
          { ...w, id: newWallId, from: cornerId, to: frame.to.id },
        ]
      : [w],
  );
  const openings = geometry.openings.map((o) => {
    if (o.wallId !== wallId) {
      return o;
    }
    const centre = o.offsetMm + o.widthMm / 2;
    if (centre <= split) {
      return { ...o, offsetMm: Math.min(o.offsetMm, Math.max(0, split - o.widthMm)) };
    }
    return { ...o, wallId: newWallId, offsetMm: Math.max(0, o.offsetMm - split) };
  });
  const next: RoomGeometry = { ...geometry, corners, walls, openings };
  // A removed wall is open in both parts, so either can be put back alone.
  const open = openWallOf(geometry, wallId);
  if (!open) return { geometry: next, cornerId, wallId: newWallId };
  const closed = { ...next, openings: openings.filter((o) => o.id !== open.id) };
  const first = openWall(closed, wallId)?.geometry ?? closed;
  return { geometry: openWall(first, newWallId)?.geometry ?? first, cornerId, wallId: newWallId };
}

/**
 * Removes a corner, joining its two walls into one (the earlier wall's id survives). Openings on both walls are
 * re-measured along the joined wall. Rooms keep at least three corners.
 */
export function removeCorner(geometry: RoomGeometry, cornerId: string): RoomGeometry | null {
  const n = geometry.corners.length;
  const index = geometry.corners.findIndex((c) => c.id === cornerId);
  if (index < 0 || n <= L.minCorners) {
    return null;
  }
  const incoming = geometry.walls.find((w) => w.to === cornerId);
  const outgoing = geometry.walls.find((w) => w.from === cornerId);
  if (!incoming || !outgoing) {
    return null;
  }
  const frames = new Map(wallFrames(geometry).map((f) => [f.wall.id, f]));
  const byId = new Map(geometry.corners.map((c) => [c.id, c]));
  const start = byId.get(incoming.from) as GeometryCorner;
  const end = byId.get(outgoing.to) as GeometryCorner;
  const length = distance(start, end) || 1;
  const ux = (end.x - start.x) / length;
  const uy = (end.y - start.y) / length;

  const openings = geometry.openings.map((o) => {
    if (o.wallId !== incoming.id && o.wallId !== outgoing.id) {
      return o;
    }
    const frame = frames.get(o.wallId) as WallFrame;
    const p = { x: frame.from.x + frame.ux * o.offsetMm, y: frame.from.y + frame.uy * o.offsetMm };
    const along = (p.x - start.x) * ux + (p.y - start.y) * uy;
    return { ...o, wallId: incoming.id, offsetMm: Math.max(0, Math.round(along)) };
  });
  const next: RoomGeometry = {
    ...geometry,
    corners: geometry.corners.filter((c) => c.id !== cornerId),
    walls: geometry.walls
      .filter((w) => w.id !== outgoing.id)
      .map((w) => (w.id === incoming.id ? { ...w, to: outgoing.to } : w)),
    openings,
  };
  // Two removed walls join into one.
  const open = openWallOf(geometry, incoming.id) && openWallOf(geometry, outgoing.id);
  return open ? (openWall(next, incoming.id)?.geometry ?? next) : next;
}

/** Free stretches along a wall (offset and width), between existing openings. */
export function freeSpans(
  geometry: RoomGeometry,
  wallId: string,
  ignoreOpeningId?: string,
): { start: number; end: number }[] {
  const frame = wallFrame(geometry, wallId);
  if (!frame) {
    return [];
  }
  const length = Math.floor(frame.length);
  const taken = geometry.openings
    .filter((o) => o.wallId === wallId && o.id !== ignoreOpeningId)
    .sort((a, b) => a.offsetMm - b.offsetMm);
  const spans: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const o of taken) {
    if (o.offsetMm > cursor) {
      spans.push({ start: cursor, end: o.offsetMm });
    }
    cursor = Math.max(cursor, o.offsetMm + o.widthMm);
  }
  if (length > cursor) {
    spans.push({ start: cursor, end: length });
  }
  return spans;
}

/**
 * Adds a door, window or passage to a wall: centred in the widest free stretch, shrunk to fit the wall and the
 * ceiling. Returns null when there is no room for one.
 */
export function addOpening(
  geometry: RoomGeometry,
  wallId: string,
  type: OpeningType,
  style?: OpeningStyle,
): { geometry: RoomGeometry; openingId: string } | null {
  if (geometry.openings.length >= L.maxOpenings) {
    return null;
  }
  const spans = freeSpans(geometry, wallId);
  const widest = spans.reduce<{ start: number; end: number } | null>(
    (best, s) => (!best || s.end - s.start > best.end - best.start ? s : best),
    null,
  );
  if (!widest || widest.end - widest.start < L.minOpeningSizeMm) {
    return null;
  }
  const defaults = OPENING_DEFAULTS[type];
  // A sliding door is as wide as a single one; a sliding window is wider than a casement.
  const styleWidth = style && !(type === 'door' && style === 'sliding') ? STYLE_WIDTHS[style] : undefined;
  const widthMm = Math.min(styleWidth ?? defaults.widthMm, widest.end - widest.start);
  const sillMm =
    type === 'window' ? Math.min(defaults.sillMm, geometry.ceilingHeightMm - 2 * L.minOpeningSizeMm) : 0;
  const heightMm = Math.min(
    (style && STYLE_HEIGHTS[style]) ?? defaults.heightMm,
    geometry.ceilingHeightMm - sillMm,
  );
  if (heightMm < L.minOpeningSizeMm || sillMm < 0) {
    return null;
  }
  const openingId = nextId(geometry, 'o');
  const opening: GeometryOpening = {
    id: openingId,
    wallId,
    type,
    offsetMm: Math.round(widest.start + (widest.end - widest.start - widthMm) / 2),
    widthMm,
    heightMm,
    sillMm,
    ...(type === 'door' ? { door: { hinge: 'left', swing: 'in' } } : {}),
    // A style from another type's list (a door style on a passage) is left off rather than saved invalid.
    ...(style && stylesFor(type).includes(style) ? { style } : {}),
  };
  return { geometry: { ...geometry, openings: [...geometry.openings, opening] }, openingId };
}

export type OpeningPatch = Partial<
  Pick<GeometryOpening, 'offsetMm' | 'widthMm' | 'heightMm' | 'sillMm' | 'door' | 'style'>
>;

export function updateOpening(geometry: RoomGeometry, openingId: string, patch: OpeningPatch): RoomGeometry {
  const rounded: OpeningPatch = { ...patch };
  for (const key of ['offsetMm', 'widthMm', 'heightMm', 'sillMm'] as const) {
    const value = rounded[key];
    if (value !== undefined) {
      rounded[key] = Math.round(value);
    }
  }
  return {
    ...geometry,
    openings: geometry.openings.map((o) => (o.id === openingId ? { ...o, ...rounded } : o)),
  };
}

/** Slides an opening along its wall, kept within the wall's ends. */
export function moveOpening(geometry: RoomGeometry, openingId: string, offsetMm: number): RoomGeometry {
  const opening = geometry.openings.find((o) => o.id === openingId);
  const frame = opening ? wallFrame(geometry, opening.wallId) : undefined;
  if (!opening || !frame) {
    return geometry;
  }
  const max = Math.max(0, Math.floor(frame.length) - opening.widthMm);
  return updateOpening(geometry, openingId, { offsetMm: Math.max(0, Math.min(max, offsetMm)) });
}

/**
 * Moves one end of an opening to `alongMm` from the wall's start, keeping the other end where it is: the end handles
 * on the plan. The opening stays on its wall, at least the smallest opening wide, and short of its neighbours.
 */
export function resizeOpening(
  geometry: RoomGeometry,
  openingId: string,
  side: 'start' | 'end',
  alongMm: number,
): RoomGeometry {
  const opening = geometry.openings.find((o) => o.id === openingId);
  const frame = opening ? wallFrame(geometry, opening.wallId) : undefined;
  if (!opening || !frame) {
    return geometry;
  }
  const start = opening.offsetMm;
  const end = opening.offsetMm + opening.widthMm;
  const others = geometry.openings.filter((o) => o.wallId === opening.wallId && o.id !== openingId);
  if (side === 'start') {
    const limit = Math.max(
      0,
      ...others.filter((o) => o.offsetMm + o.widthMm <= start).map((o) => o.offsetMm + o.widthMm),
    );
    const next = Math.round(Math.max(limit, Math.min(end - L.minOpeningSizeMm, alongMm)));
    return updateOpening(geometry, openingId, { offsetMm: next, widthMm: end - next });
  }
  const limit = Math.min(
    Math.floor(frame.length),
    ...others.filter((o) => o.offsetMm >= end).map((o) => o.offsetMm),
  );
  const next = Math.round(Math.min(limit, Math.max(start + L.minOpeningSizeMm, alongMm)));
  return updateOpening(geometry, openingId, { widthMm: next - start });
}

export function removeOpening(geometry: RoomGeometry, openingId: string): RoomGeometry {
  return { ...geometry, openings: geometry.openings.filter((o) => o.id !== openingId) };
}

/**
 * A new outline from drawn points (corners c1..cN, walls w1..wN), keeping the ceiling height and the first wall's
 * thickness. Openings are dropped: they belonged to the old walls.
 */
export function geometryFromPoints(points: readonly Point[], previous: RoomGeometry): RoomGeometry {
  const thicknessMm = previous.walls[0]?.thicknessMm ?? L.wallThicknessMm;
  const corners = points.map((p, i) => ({
    id: `c${i + 1}`,
    x: clampCoordinate(p.x),
    y: clampCoordinate(p.y),
  }));
  return {
    schemaVersion: L.schemaVersion,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm: previous.ceilingHeightMm,
    corners,
    walls: corners.map((c, i) => ({
      id: `w${i + 1}`,
      from: c.id,
      to: corners[(i + 1) % corners.length].id,
      thicknessMm,
    })),
    openings: [],
  };
}

/** Wall ids present in `before` but not in `after` (their photo tags and textures will be cleared on save). */
export function removedWallIds(before: RoomGeometry, after: RoomGeometry): string[] {
  const kept = new Set(after.walls.map((w) => w.id));
  return before.walls.map((w) => w.id).filter((id) => !kept.has(id));
}

/**
 * Gives a replacement outline (a template or a redrawn room) ids that `previous` never used, so photo tags and wall
 * textures on the old walls are not silently moved onto different walls: saving reports them as removed instead.
 */
export function withFreshIds(geometry: RoomGeometry, previous: RoomGeometry): RoomGeometry {
  const start = (prefix: string, ids: readonly string[]): number =>
    Math.max(0, ...ids.map((id) => (id.startsWith(prefix) ? Number(id.slice(prefix.length)) || 0 : 0)));
  let c = start(
    'c',
    previous.corners.map((x) => x.id),
  );
  let w = start(
    'w',
    previous.walls.map((x) => x.id),
  );
  let o = start(
    'o',
    previous.openings.map((x) => x.id),
  );
  const corners = new Map(geometry.corners.map((x) => [x.id, `c${++c}`]));
  const walls = new Map(geometry.walls.map((x) => [x.id, `w${++w}`]));
  const id = (map: Map<string, string>, key: string): string => map.get(key) ?? key;
  return {
    ...geometry,
    corners: geometry.corners.map((x) => ({ ...x, id: id(corners, x.id) })),
    walls: geometry.walls.map((x) => ({
      ...x,
      id: id(walls, x.id),
      from: id(corners, x.from),
      to: id(corners, x.to),
    })),
    openings: geometry.openings.map((x) => ({ ...x, id: `o${++o}`, wallId: id(walls, x.wallId) })),
  };
}
