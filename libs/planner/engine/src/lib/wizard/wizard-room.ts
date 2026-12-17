import type { RoomGeometry } from '@spacecraft/shared/models';
import { roomShapeOutline, type RoomShape } from '../geometry/build';
import { addOpening, geometryFromPoints, moveOpening, wallFrames } from '../geometry/edit';
import { GEOMETRY_LIMITS } from '../geometry/limits';
import { area } from '../geometry/math';
import { validateGeometry } from '../geometry/validate';

/**
 * The room wizard's room (PLAN 19.2 steps 2 and 3): a Phase 12 shape at the size typed, with a door and windows.
 * Walls run counter-clockwise from the south-west corner, so wall 1 is the south wall.
 */

export const WIZARD_SIZE_LIMITS = {
  minMm: 1500,
  maxMm: 15_000,
  minCeilingMm: GEOMETRY_LIMITS.minCeilingHeightMm,
  maxCeilingMm: GEOMETRY_LIMITS.maxCeilingHeightMm,
  defaultCeilingMm: GEOMETRY_LIMITS.defaultCeilingMm,
  maxWindows: 6,
} as const;

/** Where the door sits along its wall: near the wall's first corner, in the middle, or near its last corner. */
export const DOOR_POSITIONS = ['start', 'middle', 'end'] as const;
export type DoorPosition = (typeof DOOR_POSITIONS)[number];

/** How far a door near a corner stands from it, so its frame clears the side wall. */
const DOOR_CORNER_GAP_MM = 100;

export interface WizardRoomInput {
  readonly shape: RoomShape;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly ceilingHeightMm: number;
  readonly door: { readonly wallId: string; readonly at: DoorPosition } | null;
  /** One window on each wall listed (a wall may be listed once). */
  readonly windowWallIds: readonly string[];
}

export interface WizardRoomResult {
  readonly geometry: RoomGeometry;
  /** What stopped the room being made as asked, in words for the user; empty when it is fine. */
  readonly problems: readonly string[];
}

/** The outline alone, with no door or windows. */
export function wizardOutline(
  shape: RoomShape,
  widthMm: number,
  lengthMm: number,
  ceilingHeightMm: number,
): RoomGeometry {
  const empty: RoomGeometry = {
    schemaVersion: GEOMETRY_LIMITS.schemaVersion,
    source: { provider: 'manual', providerVersion: 1 },
    ceilingHeightMm,
    corners: [],
    walls: [],
    openings: [],
  };
  return geometryFromPoints(roomShapeOutline(shape, Math.round(widthMm), Math.round(lengthMm)), empty);
}

/**
 * The wall facing `wallId` most squarely across the room, the longest of those that do; null when none faces it.
 * The wizard's first window goes there, opposite the door.
 */
export function oppositeWallId(geometry: RoomGeometry, wallId: string): string | null {
  const frames = wallFrames(geometry);
  const from = frames.find((f) => f.wall.id === wallId);
  if (!from) {
    return null;
  }
  let best: { id: string; facing: number; length: number } | null = null;
  for (const f of frames) {
    const facing = -(f.nx * from.nx + f.ny * from.ny);
    if (f.wall.id === wallId || facing < 0.7) {
      continue;
    }
    if (
      !best ||
      facing > best.facing + 1e-6 ||
      (Math.abs(facing - best.facing) <= 1e-6 && f.length > best.length)
    ) {
      best = { id: f.wall.id, facing, length: f.length };
    }
  }
  return best?.id ?? null;
}

/** The wizard's starting choice: the door near a corner of wall 1 (the south wall), one window opposite. */
export function defaultWizardOpenings(
  geometry: RoomGeometry,
): Pick<WizardRoomInput, 'door' | 'windowWallIds'> {
  const first = geometry.walls[0]?.id;
  if (!first) {
    return { door: null, windowWallIds: [] };
  }
  const opposite = oppositeWallId(geometry, first);
  return { door: { wallId: first, at: 'start' }, windowWallIds: opposite ? [opposite] : [] };
}

/** Problems with the size typed, before any geometry is made. */
export function wizardSizeProblems(
  input: Pick<WizardRoomInput, 'widthMm' | 'lengthMm' | 'ceilingHeightMm'>,
): string[] {
  const problems: string[] = [];
  const { minMm, maxMm, minCeilingMm, maxCeilingMm } = WIZARD_SIZE_LIMITS;
  const inRange = (v: number, lo: number, hi: number) => Number.isFinite(v) && v >= lo && v <= hi;
  if (!inRange(input.widthMm, minMm, maxMm)) {
    problems.push(`The width must be between ${minMm / 1000} m and ${maxMm / 1000} m.`);
  }
  if (!inRange(input.lengthMm, minMm, maxMm)) {
    problems.push(`The length must be between ${minMm / 1000} m and ${maxMm / 1000} m.`);
  }
  if (!inRange(input.ceilingHeightMm, minCeilingMm, maxCeilingMm)) {
    problems.push(
      `The ceiling height must be between ${minCeilingMm / 1000} m and ${maxCeilingMm / 1000} m.`,
    );
  }
  return problems;
}

/** The room as asked. A door or window that has no room on its wall is left off and named in `problems`. */
export function wizardRoom(input: WizardRoomInput): WizardRoomResult {
  const sizeProblems = wizardSizeProblems(input);
  if (sizeProblems.length > 0) {
    return {
      geometry: wizardOutline('rectangle', 3000, 4000, WIZARD_SIZE_LIMITS.defaultCeilingMm),
      problems: sizeProblems,
    };
  }
  let geometry = wizardOutline(input.shape, input.widthMm, input.lengthMm, input.ceilingHeightMm);
  const problems: string[] = [];
  const wallNumber = (id: string) => geometry.walls.findIndex((w) => w.id === id) + 1;
  const known = (id: string) => geometry.walls.some((w) => w.id === id);

  if (input.door && known(input.door.wallId)) {
    const added = addOpening(geometry, input.door.wallId, 'door');
    const frame = wallFrames(geometry).find((f) => f.wall.id === input.door?.wallId);
    if (!added || !frame) {
      problems.push(`Wall ${wallNumber(input.door.wallId)} is too short for the door.`);
    } else {
      const width = added.geometry.openings.find((o) => o.id === added.openingId)?.widthMm ?? 0;
      const free = Math.floor(frame.length) - width;
      const offset =
        input.door.at === 'start'
          ? Math.min(DOOR_CORNER_GAP_MM, free / 2)
          : input.door.at === 'end'
            ? Math.max(free - DOOR_CORNER_GAP_MM, free / 2)
            : free / 2;
      geometry = moveOpening(added.geometry, added.openingId, Math.round(offset));
    }
  }

  const windowWalls = [...new Set(input.windowWallIds)].filter(known).slice(0, WIZARD_SIZE_LIMITS.maxWindows);
  for (const wallId of windowWalls) {
    const added = addOpening(geometry, wallId, 'window');
    if (added) {
      geometry = added.geometry;
    } else {
      problems.push(`Wall ${wallNumber(wallId)} has no room for a window.`);
    }
  }

  const invalid = validateGeometry(geometry);
  return { geometry, problems: [...problems, ...invalid] };
}

/** The floor area in square metres, for the size step. */
export function floorAreaM2(geometry: RoomGeometry): number {
  return Math.round(area(geometry.corners) / 10_000) / 100;
}
