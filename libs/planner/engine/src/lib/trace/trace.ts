import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';
import { geometryFromPoints } from '../geometry/edit';
import { setWallLengthKeepingAngles } from '../geometry/build';
import { GEOMETRY_LIMITS, OPENING_DEFAULTS, OPENING_TYPES, type OpeningType } from '../geometry/limits';
import { distance, segmentsIntersect, signedArea2, type Point } from '../geometry/math';
import { snapAngle } from '../geometry/snap';
import { normaliseCounterClockwise, validateGeometry } from '../geometry/validate';

/**
 * Tracing a floor plan (PLAN 19.3, ADR-138, ADR-139). Outlines are kept in the image's own pixels (x right, y down,
 * before any turn), so setting the scale again or turning the plan moves them with it until the rooms are created.
 * Snapping and lengths work in plan millimetres: the image turned by the plan's rotation and scaled, y still down.
 * A room's geometry is room-local, y up like the floor-plan editor, starting at 0,0; its position on the plan is the
 * plan point of that origin (the bottom-left of its bounding box).
 */

export const PLAN_ROTATIONS = [0, 90, 180, 270] as const;
export type PlanRotation = (typeof PLAN_ROTATIONS)[number];

export const TRACE_LIMITS = {
  draftSchemaVersion: 1,
  /** The project room limit (`ProjectRules.MaxRoomsPerProject`). */
  maxRooms: 50,
  maxCorners: GEOMETRY_LIMITS.maxCorners,
  maxOpeningsPerRoom: 32,
  maxNameLength: 100,
  maxDraftBytes: 64 * 1024,
  /** The scale line must be at least this long on the image. */
  minScaleLinePx: 20,
  minScaleLengthMm: 100,
  maxScaleLengthMm: 100_000,
  maxImagePx: 6000,
  /** How close, on screen, a click must be to a corner to snap to it or close the outline. */
  snapScreenPx: 12,
  angleStepDeg: 15,
} as const;

export interface PlanFrame {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly rotation: PlanRotation;
  readonly mmPerPixel: number;
}

export interface TraceOpening {
  readonly wallIndex: number;
  readonly type: OpeningType;
  /** Where it starts and ends along its wall, as fractions from the wall's first corner, so scale changes keep it. */
  readonly from: number;
  readonly to: number;
}

export interface TraceRoom {
  readonly id: string;
  readonly name: string;
  /** Corners in image pixels, in the order clicked; wall i runs from corner i to corner i + 1. */
  readonly points: readonly Point[];
  readonly openings: readonly TraceOpening[];
  /** Added by Find rooms and not checked yet (ADR-155); absent or false for rooms the user traced or kept. */
  readonly suggested?: boolean;
}

export interface TraceDraft {
  readonly schemaVersion: number;
  readonly rooms: readonly TraceRoom[];
}

export function emptyDraft(): TraceDraft {
  return { schemaVersion: TRACE_LIMITS.draftSchemaVersion, rooms: [] };
}

/** Millimetres per image pixel from a line drawn on the image and the length it shows; null when unusable. */
export function scaleFromLine(a: Point, b: Point, lengthMm: number): number | null {
  const px = distance(a, b);
  if (
    !Number.isFinite(px) ||
    px < TRACE_LIMITS.minScaleLinePx ||
    !Number.isFinite(lengthMm) ||
    lengthMm < TRACE_LIMITS.minScaleLengthMm ||
    lengthMm > TRACE_LIMITS.maxScaleLengthMm
  ) {
    return null;
  }
  return lengthMm / px;
}

/** The image's size once turned (a quarter turn swaps width and height). */
export function turnedSize(frame: Pick<PlanFrame, 'widthPx' | 'heightPx' | 'rotation'>): {
  w: number;
  h: number;
} {
  return frame.rotation % 180 === 0
    ? { w: frame.widthPx, h: frame.heightPx }
    : { w: frame.heightPx, h: frame.widthPx };
}

/** Image pixels to plan millimetres: turned clockwise by the rotation, then scaled. */
export function pixelToPlan(p: Point, frame: PlanFrame): Point {
  const { widthPx: w, heightPx: h } = frame;
  const turned =
    frame.rotation === 90
      ? { x: h - p.y, y: p.x }
      : frame.rotation === 180
        ? { x: w - p.x, y: h - p.y }
        : frame.rotation === 270
          ? { x: p.y, y: w - p.x }
          : p;
  return { x: turned.x * frame.mmPerPixel, y: turned.y * frame.mmPerPixel };
}

/** Plan millimetres back to image pixels (the inverse of {@link pixelToPlan}). */
export function planToPixel(p: Point, frame: PlanFrame): Point {
  const { widthPx: w, heightPx: h } = frame;
  const x = p.x / frame.mmPerPixel;
  const y = p.y / frame.mmPerPixel;
  return frame.rotation === 90
    ? { x: y, y: h - x }
    : frame.rotation === 180
      ? { x: w - x, y: h - y }
      : frame.rotation === 270
        ? { x: w - y, y: x }
        : { x, y };
}

export interface TraceSnap {
  readonly point: Point;
  /** What it snapped to: a corner already traced, a 15° step from the last corner, or nothing. */
  readonly snappedTo: 'corner' | 'angle' | null;
}

/**
 * Where a click lands while tracing, in plan millimetres: on a corner already traced when one is within
 * `cornerSnapMm` (so shared walls line up), otherwise turned to the nearest 15° step from the previous corner
 * (right angles included), keeping its distance.
 */
export function snapTracePoint(
  raw: Point,
  previous: Point | null,
  corners: readonly Point[],
  cornerSnapMm: number,
): TraceSnap {
  let nearest: Point | null = null;
  let best = cornerSnapMm;
  for (const c of corners) {
    const d = distance(c, raw);
    if (d <= best) {
      best = d;
      nearest = c;
    }
  }
  if (nearest) {
    return { point: { ...nearest }, snappedTo: 'corner' };
  }
  if (previous) {
    return { point: snapAngle(previous, raw, TRACE_LIMITS.angleStepDeg), snappedTo: 'angle' };
  }
  return { point: raw, snappedTo: null };
}

/** True when a click at `point` closes the outline: it has three corners or more and the click is on the first. */
export function closesOutline(points: readonly Point[], point: Point, closeMm: number): boolean {
  return points.length >= 3 && distance(points[0], point) <= closeMm;
}

/** Wall lengths of a closed outline in plan millimetres, rounded to whole millimetres. */
export function outlineWallLengths(points: readonly Point[]): number[] {
  return points.map((p, i) => Math.round(distance(p, points[(i + 1) % points.length])));
}

/** Problems with a closed outline (plan millimetres), in words; empty when it can become a room. */
export function outlineProblems(points: readonly Point[]): string[] {
  if (points.length < 3) {
    return ['A room needs at least three corners.'];
  }
  if (points.length > TRACE_LIMITS.maxCorners) {
    return [`A room can have at most ${TRACE_LIMITS.maxCorners} corners.`];
  }
  const problems: string[] = [];
  const lengths = outlineWallLengths(points);
  const short = lengths.findIndex((l) => l < GEOMETRY_LIMITS.minWallLengthMm);
  if (short >= 0) {
    problems.push(`Wall ${short + 1} is shorter than ${GEOMETRY_LIMITS.minWallLengthMm / 10} cm.`);
  }
  const n = points.length;
  for (let i = 0; i < n && problems.length === 0; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) {
        continue; // Neighbours through the first corner.
      }
      if (segmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) {
        problems.push('The outline crosses itself.');
        break;
      }
    }
  }
  return problems;
}

/** Sets wall `index` of a closed outline (plan millimetres) to `lengthMm`, keeping every angle; null when it can't. */
export function setOutlineWallLength(
  points: readonly Point[],
  index: number,
  lengthMm: number,
): Point[] | null {
  if (index < 0 || index >= points.length || outlineProblems(points).length > 0) {
    return null;
  }
  // Flip to y up and make the room counter-clockwise, as the geometry rules expect, then flip back.
  const up = points.map((p) => ({ x: p.x, y: -p.y }));
  const reversed = signedArea2(up) < 0;
  const ordered = reversed ? [up[0], ...up.slice(1).reverse()] : up;
  // Wall i of the original is wall (n - 1 - i) of a reversed outline that keeps its first corner.
  const wallIndex = reversed ? (points.length - 1 - index + points.length) % points.length : index;
  const base = geometryFromPoints(ordered, emptyGeometry());
  const changed = setWallLengthKeepingAngles(base, base.walls[wallIndex].id, lengthMm);
  if (!changed) {
    return null;
  }
  const moved = changed.corners.map((c) => ({ x: c.x, y: -c.y }));
  return reversed ? [moved[0], ...moved.slice(1).reverse()] : moved;
}

export interface TracedRoom {
  readonly geometry: RoomGeometry;
  /** The plan point (millimetres from the plan's top-left, y down) of the geometry's 0,0. */
  readonly planXMm: number;
  readonly planYMm: number;
  readonly problems: readonly string[];
}

/** A closed outline (plan millimetres) and its openings as a room: geometry from 0,0 and its place on the plan. */
export function outlineToRoom(
  points: readonly Point[],
  openings: readonly TraceOpening[],
  ceilingHeightMm: number,
): TracedRoom {
  const outlineIssues = outlineProblems(points);
  const rounded = points.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  const planXMm = Math.min(...rounded.map((p) => p.x));
  const planYMm = Math.max(...rounded.map((p) => p.y));
  const local = rounded.map((p) => ({ x: p.x - planXMm, y: planYMm - p.y }));
  if (outlineIssues.length > 0) {
    return { geometry: { ...emptyGeometry(), ceilingHeightMm }, planXMm, planYMm, problems: outlineIssues };
  }
  const base = geometryFromPoints(local, { ...emptyGeometry(), ceilingHeightMm });
  const placed: GeometryOpening[] = [];
  const problems: string[] = [];
  openings.slice(0, TRACE_LIMITS.maxOpeningsPerRoom).forEach((o, i) => {
    const wall = base.walls[o.wallIndex];
    if (!wall || !OPENING_TYPES.includes(o.type)) {
      problems.push(`Opening ${i + 1} is not on a wall of this room.`);
      return;
    }
    const a = local[o.wallIndex];
    const b = local[(o.wallIndex + 1) % local.length];
    const length = distance(a, b);
    const from = Math.max(0, Math.min(o.from, o.to));
    const to = Math.min(1, Math.max(o.from, o.to));
    const offsetMm = Math.round(from * length);
    const widthMm = Math.min(Math.round((to - from) * length), Math.floor(length) - offsetMm);
    const defaults = OPENING_DEFAULTS[o.type];
    const sillMm =
      o.type === 'window'
        ? Math.min(defaults.sillMm, ceilingHeightMm - 2 * GEOMETRY_LIMITS.minOpeningSizeMm)
        : 0;
    placed.push({
      id: `o${i + 1}`,
      wallId: wall.id,
      type: o.type,
      offsetMm,
      widthMm,
      heightMm: Math.min(defaults.heightMm, ceilingHeightMm - sillMm),
      sillMm,
      ...(o.type === 'door' ? { door: { hinge: 'left' as const, swing: 'in' as const } } : {}),
    });
  });
  const made = { ...base, openings: placed };
  const invalid = validateGeometry(made);
  const geometry = invalid.length === 0 ? normaliseCounterClockwise(made) : made;
  return { geometry, planXMm, planYMm, problems: [...problems, ...invalid] };
}

/** A room's corner on the plan again (the inverse of {@link outlineToRoom}), so Phase 14 can join rooms. */
export function roomPointOnPlan(local: Point, planXMm: number, planYMm: number): Point {
  return { x: local.x + planXMm, y: planYMm - local.y };
}

/** Every corner of the traced rooms, in plan millimetres, for snapping and for spotting shared corners. */
export function tracedCorners(rooms: readonly TraceRoom[], frame: PlanFrame, exceptRoomId?: string): Point[] {
  return rooms
    .filter((r) => r.id !== exceptRoomId)
    .flatMap((r) => r.points.map((p) => pixelToPlan(p, frame)));
}

/** Problems with a draft as saved (the server checks the same), in words; empty when it is fine. */
export function draftProblems(draft: TraceDraft, frame: Pick<PlanFrame, 'widthPx' | 'heightPx'>): string[] {
  const problems: string[] = [];
  if (draft.schemaVersion !== TRACE_LIMITS.draftSchemaVersion) {
    problems.push('Unknown draft version.');
  }
  if (draft.rooms.length > TRACE_LIMITS.maxRooms) {
    problems.push(`A plan can have at most ${TRACE_LIMITS.maxRooms} rooms.`);
  }
  const ids = new Set<string>();
  draft.rooms.forEach((room, r) => {
    const where = `Room ${r + 1}`;
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(room.id) || ids.has(room.id)) {
      problems.push(`${where} has a bad id.`);
    }
    ids.add(room.id);
    if (room.name.trim().length === 0 || room.name.length > TRACE_LIMITS.maxNameLength) {
      problems.push(`${where} needs a name of up to ${TRACE_LIMITS.maxNameLength} characters.`);
    }
    if (room.suggested !== undefined && typeof room.suggested !== 'boolean') {
      problems.push(`${where} has a bad suggested mark.`);
    }
    if (room.points.length > TRACE_LIMITS.maxCorners) {
      problems.push(`${where} has too many corners.`);
    }
    const onImage = (p: Point) =>
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      p.x >= 0 &&
      p.y >= 0 &&
      p.x <= frame.widthPx &&
      p.y <= frame.heightPx;
    if (!room.points.every(onImage)) {
      problems.push(`${where} has a corner outside the image.`);
    }
    if (room.openings.length > TRACE_LIMITS.maxOpeningsPerRoom) {
      problems.push(`${where} has too many doors and windows.`);
    }
    const fraction = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
    if (
      !room.openings.every(
        (o) =>
          Number.isInteger(o.wallIndex) &&
          o.wallIndex >= 0 &&
          o.wallIndex < room.points.length &&
          OPENING_TYPES.includes(o.type) &&
          fraction(o.from) &&
          fraction(o.to) &&
          o.from < o.to,
      )
    ) {
      problems.push(`${where} has a door or window that isn't on one of its walls.`);
    }
  });
  if (new TextEncoder().encode(JSON.stringify(draft)).length > TRACE_LIMITS.maxDraftBytes) {
    problems.push('The draft is too large to save.');
  }
  return problems;
}

function emptyGeometry(): RoomGeometry {
  return {
    schemaVersion: GEOMETRY_LIMITS.schemaVersion,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm: GEOMETRY_LIMITS.defaultCeilingMm,
    corners: [],
    walls: [],
    openings: [],
  };
}
