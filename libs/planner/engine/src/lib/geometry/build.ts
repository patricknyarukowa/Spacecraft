import type {
  GeometryInteriorWall,
  GeometryOpening,
  GeometryWall,
  RoomGeometry,
} from '@spacecraft/shared/models';
import { addOpening, freeSpans, nextId, wallFrames, type WallFrame } from './edit';
import { GEOMETRY_LIMITS, type OpeningStyle, type OpeningType } from './limits';
import { distance, projectOntoSegment, type Point } from './math';
import { roomSize, tryMoveWall } from './resize';
import { validateGeometry } from './validate';

// Build tools (PLAN section 18.4 and 18.5, ADR-130 and ADR-132): a wall's length that keeps every angle, interior
// walls, a new outline for an existing room, and doors and windows added from the Build panel. Like the rest of the
// engine these are pure: each returns a new geometry, or null when the change would not give a valid room.

const L = GEOMETRY_LIMITS;

/**
 * Sets a room wall's inside length by moving the next wall in or out as a whole, so every angle stays as it is (the
 * rule the wall drag follows, ADR-121). Returns null when the next wall runs straight on (moving it cannot change
 * this wall's length) or when the room would not be valid.
 */
export function setWallLengthKeepingAngles(
  geometry: RoomGeometry,
  wallId: string,
  lengthMm: number,
): RoomGeometry | null {
  const frames = wallFrames(geometry);
  const index = frames.findIndex((f) => f.wall.id === wallId);
  if (index < 0 || !Number.isFinite(lengthMm)) return null;
  const frame = frames[index];
  const next = frames[(index + 1) % frames.length];
  const delta = Math.round(lengthMm) - frame.length;
  if (Math.abs(delta) < 0.5) return geometry;
  // Moving the next wall d along its outward normal slides this wall's end by d / (u · n) along this wall.
  const along = frame.ux * next.nx + frame.uy * next.ny;
  if (Math.abs(along) < 1e-6) return null;
  return tryMoveWall(geometry, next.wall.id, delta * along);
}

// ---------------------------------------------------------------------------------------------------------------
// Interior walls (ADR-130)

const interiorWalls = (geometry: RoomGeometry): readonly GeometryInteriorWall[] =>
  geometry.interiorWalls ?? [];

const clampCoordinate = (v: number): number =>
  Math.max(-L.maxCoordinateMm, Math.min(L.maxCoordinateMm, Math.round(v)));

const point = (p: Point): { x: number; y: number } => ({ x: clampCoordinate(p.x), y: clampCoordinate(p.y) });

function withInteriorWalls(geometry: RoomGeometry, walls: readonly GeometryInteriorWall[]): RoomGeometry {
  if (walls.length) return { ...geometry, interiorWalls: [...walls] };
  const rest = { ...geometry };
  delete rest.interiorWalls;
  return rest;
}

function checked(geometry: RoomGeometry): RoomGeometry | null {
  return validateGeometry(geometry).length ? null : geometry;
}

export function interiorWall(geometry: RoomGeometry, id: string): GeometryInteriorWall | undefined {
  return interiorWalls(geometry).find((w) => w.id === id);
}

export function interiorWallLength(wall: GeometryInteriorWall): number {
  return distance(wall.from, wall.to);
}

/**
 * A room wall's outside length (ADR-132): along its outer face, from where that face meets the previous wall's outer
 * face to where it meets the next one's. Longer than the inside at a convex corner, shorter at a reflex one.
 */
export function wallOutsideLength(geometry: RoomGeometry, wallId: string): number | null {
  const frames = wallFrames(geometry);
  const i = frames.findIndex((f) => f.wall.id === wallId);
  if (i < 0) return null;
  const f = frames[i];
  const prev = frames[(i + frames.length - 1) % frames.length];
  const next = frames[(i + 1) % frames.length];
  // Where the other wall's outer face line crosses this one's, as a distance along this wall from its start.
  const along = (other: WallFrame, fallback: number): number => {
    const px = f.from.x + f.nx * f.wall.thicknessMm;
    const py = f.from.y + f.ny * f.wall.thicknessMm;
    const qx = other.from.x + other.nx * other.wall.thicknessMm;
    const qy = other.from.y + other.ny * other.wall.thicknessMm;
    const denominator = f.ux * other.uy - f.uy * other.ux;
    if (Math.abs(denominator) < 1e-9) return fallback;
    return ((qx - px) * other.uy - (qy - py) * other.ux) / denominator;
  };
  return Math.round(along(next, f.length) - along(prev, 0));
}

/** An interior wall's footprint on the plan: a rectangle its thickness wide, centred on the line between its ends. */
export function interiorWallOutline(wall: GeometryInteriorWall): Point[] {
  const length = interiorWallLength(wall);
  if (length === 0) return [wall.from, wall.to];
  const half = wall.thicknessMm / 2;
  const nx = (-(wall.to.y - wall.from.y) / length) * half;
  const ny = ((wall.to.x - wall.from.x) / length) * half;
  return [
    { x: wall.from.x + nx, y: wall.from.y + ny },
    { x: wall.to.x + nx, y: wall.to.y + ny },
    { x: wall.to.x - nx, y: wall.to.y - ny },
    { x: wall.from.x - nx, y: wall.from.y - ny },
  ];
}

/** Drawn wall ends land on whole centimetres when nothing closer catches them. */
const DRAW_GRID_MM = 10;
const DRAW_ANGLE_STEP_DEG = 15;

/**
 * Where a wall being drawn ends (PLAN 18.4): on a room corner or an interior wall's end within `toleranceMm`, else on
 * a room wall's inside face or along an interior wall, else on a 10 mm grid. From `from`, the direction snaps to
 * 15° steps first unless `free` (Shift). `snapped` says what caught it, for the preview.
 */
export function snapDrawPoint(
  geometry: RoomGeometry,
  p: Point,
  from: Point | null,
  toleranceMm: number,
  free = false,
): { point: Point; snapped: 'corner' | 'wall' | 'grid' } {
  let target = p;
  if (from && !free) {
    const length = distance(from, p);
    const step = (DRAW_ANGLE_STEP_DEG * Math.PI) / 180;
    const angle = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / step) * step;
    target = { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
  }
  const ends = [...geometry.corners, ...interiorWalls(geometry).flatMap((w) => [w.from, w.to])];
  let best: { point: Point; d: number } | null = null;
  for (const e of ends) {
    const d = distance(e, target);
    if (d <= toleranceMm && (!best || d < best.d)) best = { point: { x: e.x, y: e.y }, d };
  }
  if (best) return { point: best.point, snapped: 'corner' };

  const segments: [Point, Point][] = [
    ...geometry.corners.map(
      (c, i) => [c, geometry.corners[(i + 1) % geometry.corners.length]] as [Point, Point],
    ),
    ...interiorWalls(geometry).map((w) => [w.from, w.to] as [Point, Point]),
  ];
  let onLine: { point: Point; d: number } | null = null;
  for (const [a, b] of segments) {
    const hit = projectOntoSegment(a, b, target);
    if (hit.distance <= toleranceMm && (!onLine || hit.distance < onLine.d))
      onLine = { point: hit.point, d: hit.distance };
  }
  if (onLine)
    return { point: { x: Math.round(onLine.point.x), y: Math.round(onLine.point.y) }, snapped: 'wall' };

  const grid = (v: number) => Math.round(v / DRAW_GRID_MM) * DRAW_GRID_MM;
  return { point: { x: grid(target.x), y: grid(target.y) }, snapped: 'grid' };
}

/** Adds an interior wall between two points. Null when the room already has the most it can or the wall is too short. */
export function addInteriorWall(
  geometry: RoomGeometry,
  from: Point,
  to: Point,
  thicknessMm: number = L.wallThicknessMm,
): { geometry: RoomGeometry; wallId: string } | null {
  if (interiorWalls(geometry).length >= L.maxInteriorWalls) return null;
  const wallId = nextId(geometry, 'i');
  const wall: GeometryInteriorWall = {
    id: wallId,
    from: point(from),
    to: point(to),
    thicknessMm: Math.round(thicknessMm),
  };
  const next = checked(withInteriorWalls(geometry, [...interiorWalls(geometry), wall]));
  return next ? { geometry: next, wallId } : null;
}

/** A 1 m wall across the middle of the room, for adding one without a pointer (PLAN section 18.4). */
export function addInteriorWallInMiddle(
  geometry: RoomGeometry,
): { geometry: RoomGeometry; wallId: string } | null {
  const size = roomSize(geometry);
  const centre = { x: size.minX + size.widthMm / 2, y: size.minY + size.lengthMm / 2 };
  const half = Math.min(500, Math.floor(Math.min(size.widthMm, size.lengthMm) / 4));
  return addInteriorWall(geometry, { x: centre.x - half, y: centre.y }, { x: centre.x + half, y: centre.y });
}

function updateInteriorWall(
  geometry: RoomGeometry,
  id: string,
  change: (wall: GeometryInteriorWall) => GeometryInteriorWall,
): RoomGeometry | null {
  if (!interiorWall(geometry, id)) return null;
  return checked(
    withInteriorWalls(
      geometry,
      interiorWalls(geometry).map((w) => (w.id === id ? change(w) : w)),
    ),
  );
}

/** Moves an interior wall by (dx, dy). */
export function moveInteriorWall(
  geometry: RoomGeometry,
  id: string,
  dx: number,
  dy: number,
): RoomGeometry | null {
  return updateInteriorWall(geometry, id, (w) => ({
    ...w,
    from: point({ x: w.from.x + dx, y: w.from.y + dy }),
    to: point({ x: w.to.x + dx, y: w.to.y + dy }),
  }));
}

/** Moves one end of an interior wall. */
export function moveInteriorWallEnd(
  geometry: RoomGeometry,
  id: string,
  end: 'from' | 'to',
  to: Point,
): RoomGeometry | null {
  return updateInteriorWall(geometry, id, (w) => ({ ...w, [end]: point(to) }));
}

/** Sets an interior wall's length, keeping its start and direction. */
export function setInteriorWallLength(
  geometry: RoomGeometry,
  id: string,
  lengthMm: number,
): RoomGeometry | null {
  return updateInteriorWall(geometry, id, (w) => {
    const length = interiorWallLength(w);
    const ux = length ? (w.to.x - w.from.x) / length : 1;
    const uy = length ? (w.to.y - w.from.y) / length : 0;
    return { ...w, to: point({ x: w.from.x + ux * lengthMm, y: w.from.y + uy * lengthMm }) };
  });
}

export function setInteriorWallThickness(
  geometry: RoomGeometry,
  id: string,
  thicknessMm: number,
): RoomGeometry | null {
  return updateInteriorWall(geometry, id, (w) => ({ ...w, thicknessMm: Math.round(thicknessMm) }));
}

export function removeInteriorWall(geometry: RoomGeometry, id: string): RoomGeometry {
  return withInteriorWalls(
    geometry,
    interiorWalls(geometry).filter((w) => w.id !== id),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Room shapes for an existing room (PLAN section 18.4)

export const ROOM_SHAPES = ['rectangle', 'l', 't', 'u', 'cut-corner', 'angled'] as const;
export type RoomShape = (typeof ROOM_SHAPES)[number];

/** The outline of a shape filling a w by d box, counter-clockwise from the south-west corner. */
export function roomShapeOutline(shape: RoomShape, w: number, d: number): Point[] {
  const r = Math.round;
  switch (shape) {
    case 'rectangle':
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d },
        { x: 0, y: d },
      ];
    case 'l': {
      const cw = r(w * 0.4);
      const cd = r(d * 0.4);
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d - cd },
        { x: w - cw, y: d - cd },
        { x: w - cw, y: d },
        { x: 0, y: d },
      ];
    }
    case 't': {
      // A full-width bar along the north side and a stem down the middle.
      const s0 = r(w * 0.3);
      const s1 = w - s0;
      const bar = r(d * 0.45);
      return [
        { x: s0, y: 0 },
        { x: s1, y: 0 },
        { x: s1, y: d - bar },
        { x: w, y: d - bar },
        { x: w, y: d },
        { x: 0, y: d },
        { x: 0, y: d - bar },
        { x: s0, y: d - bar },
      ];
    }
    case 'u': {
      // A notch in the middle of the north side.
      const a = r(w * 0.3);
      const nd = r(d * 0.5);
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d },
        { x: w - a, y: d },
        { x: w - a, y: d - nd },
        { x: a, y: d - nd },
        { x: a, y: d },
        { x: 0, y: d },
      ];
    }
    case 'cut-corner': {
      const c = r(Math.min(w, d) * 0.3);
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: d - c },
        { x: w - c, y: d },
        { x: 0, y: d },
      ];
    }
    case 'angled':
      // The east wall leans in towards the north.
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w - r(w * 0.25), y: d },
        { x: 0, y: d },
      ];
  }
}

export interface RoomShapeResult {
  readonly geometry: RoomGeometry;
  /** Openings that no longer had a wall to go on, or no space on it. */
  readonly droppedOpeningIds: readonly string[];
}

/**
 * Gives the room a new outline that fills the same width and length. A wall facing the same way as an old wall, and
 * overlapping it most, keeps the old wall's id (so its paint and photo tags stay); the rest get new ids. Doors and
 * windows move to the new wall on the same side nearest where they were, and keep their size; any that don't fit
 * are dropped and listed. Interior walls stay where they are. Null when the room is too small for the shape.
 */
export function applyRoomShape(geometry: RoomGeometry, shape: RoomShape): RoomShapeResult | null {
  const size = roomSize(geometry);
  const outline = roomShapeOutline(shape, size.widthMm, size.lengthMm).map((p) => ({
    x: p.x + size.minX,
    y: p.y + size.minY,
  }));
  const oldFrames = wallFrames(geometry);
  const used = new Set([
    ...geometry.corners.map((c) => c.id),
    ...geometry.walls.map((w) => w.id),
    ...geometry.openings.map((o) => o.id),
    ...interiorWalls(geometry).map((w) => w.id),
  ]);
  const fresh = (prefix: string): string => {
    let n = 1;
    while (used.has(`${prefix}${n}`)) n++;
    used.add(`${prefix}${n}`);
    return `${prefix}${n}`;
  };

  const corners = outline.map((p) => ({ id: fresh('c'), x: p.x, y: p.y }));
  const draft: RoomGeometry = {
    ...geometry,
    corners,
    walls: corners.map((c, i) => ({
      id: `tmp${i}`,
      from: c.id,
      to: corners[(i + 1) % corners.length].id,
      thicknessMm: L.wallThicknessMm,
    })),
    openings: [],
  };
  const newFrames = wallFrames(draft);

  // Each old wall hands its id and thickness to the same-facing new wall it overlaps most (each new wall takes one).
  const takenBy = new Map<number, WallFrame>();
  const pairs = oldFrames
    .flatMap((o) => newFrames.map((n) => ({ o, n, overlap: sameSideOverlap(o, n) })))
    .filter((p) => p.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap);
  const oldTaken = new Set<string>();
  for (const p of pairs) {
    if (takenBy.has(p.n.index) || oldTaken.has(p.o.wall.id)) continue;
    takenBy.set(p.n.index, p.o);
    oldTaken.add(p.o.wall.id);
  }
  const walls: GeometryWall[] = draft.walls.map((w, i) => {
    const old = takenBy.get(i);
    return old ? { ...w, id: old.wall.id, thicknessMm: old.wall.thicknessMm } : { ...w, id: fresh('w') };
  });
  let next: RoomGeometry = { ...draft, walls };
  const frames = wallFrames(next);

  const dropped: string[] = [];
  const placed: GeometryOpening[] = [];
  const oldById = new Map(oldFrames.map((f) => [f.wall.id, f]));
  for (const opening of geometry.openings) {
    const old = oldById.get(opening.wallId);
    const target = old ? reattach(opening, old, frames, placed) : null;
    if (target) placed.push(target);
    else dropped.push(opening.id);
  }
  next = { ...next, openings: placed };
  return validateGeometry(next).length ? null : { geometry: next, droppedOpeningIds: dropped };
}

/** How much two walls facing the same way overlap along their shared direction (0 when they face differently). */
function sameSideOverlap(a: WallFrame, b: WallFrame): number {
  if (a.nx * b.nx + a.ny * b.ny < 0.999) return 0;
  const project = (p: Point): number => p.x * a.ux + p.y * a.uy;
  const [a0, a1] = [project(a.from), project(a.to)].sort((x, y) => x - y);
  const [b0, b1] = [project(b.from), project(b.to)].sort((x, y) => x - y);
  // Walls far apart on the same side still count a little, so a moved wall keeps its id if nothing is closer.
  const gap = Math.abs((b.from.x - a.from.x) * a.nx + (b.from.y - a.from.y) * a.ny);
  const overlap = Math.min(a1, b1) - Math.max(a0, b0);
  return overlap > 0 ? overlap / (1 + gap / 1000) : 0;
}

function reattach(
  opening: GeometryOpening,
  old: WallFrame,
  frames: readonly WallFrame[],
  placed: readonly GeometryOpening[],
): GeometryOpening | null {
  const centre = {
    x: old.from.x + old.ux * (opening.offsetMm + opening.widthMm / 2),
    y: old.from.y + old.uy * (opening.offsetMm + opening.widthMm / 2),
  };
  const candidates = frames
    .filter((f) => f.nx * old.nx + f.ny * old.ny > 0.999 && Math.floor(f.length) >= opening.widthMm)
    .map((f) => {
      const t = (centre.x - f.from.x) * f.ux + (centre.y - f.from.y) * f.uy;
      const along = Math.max(0, Math.min(f.length, t));
      const nearest = { x: f.from.x + f.ux * along, y: f.from.y + f.uy * along };
      return { f, t, d: distance(centre, nearest) };
    })
    .sort((a, b) => a.d - b.d);
  for (const { f, t } of candidates) {
    const length = Math.floor(f.length);
    const offsetMm = Math.max(0, Math.min(length - opening.widthMm, Math.round(t - opening.widthMm / 2)));
    const clash = placed.some(
      (p) =>
        p.wallId === f.wall.id &&
        offsetMm < p.offsetMm + p.widthMm &&
        p.offsetMm < offsetMm + opening.widthMm,
    );
    if (!clash) return { ...opening, wallId: f.wall.id, offsetMm };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Doors, windows and doorways from the Build panel

/**
 * Adds an opening to `wallId` when given and there is space, otherwise to the room wall with the widest free
 * stretch. Null when no wall has space.
 */
export function addOpeningAnywhere(
  geometry: RoomGeometry,
  type: OpeningType,
  style?: OpeningStyle,
  wallId?: string | null,
): { geometry: RoomGeometry; openingId: string } | null {
  if (wallId) {
    const onWall = addOpening(geometry, wallId, type, style);
    if (onWall) return onWall;
  }
  const widest = (id: string): number => Math.max(0, ...freeSpans(geometry, id).map((s) => s.end - s.start));
  const walls = [...geometry.walls].sort((a, b) => widest(b.id) - widest(a.id));
  for (const wall of walls) {
    const added = addOpening(geometry, wall.id, type, style);
    if (added) return added;
  }
  return null;
}
