import type { RoomGeometry } from '@spacecraft/shared/models';

/**
 * A whole house (PLAN section 20, ADR-140 to ADR-145). House coordinates are millimetres with x east and y north, the
 * same axes as a room's geometry. A room sits on its floor at (x, y), the house point of its geometry's 0,0, turned
 * anticlockwise by `rotationDeg`. On the server the position is stored as the plan's `PlanXMm` and `PlanYMm`, whose
 * y runs down, so y = -PlanYMm (ADR-139).
 */

export const QUARTER_TURNS = [0, 90, 180, 270] as const;
export type QuarterTurn = (typeof QUARTER_TURNS)[number];

/** A room placed in the house. Its geometry stays room-local, exactly as the room planner sees it. */
export interface HouseRoom {
  readonly id: string;
  readonly name: string;
  readonly floorLevel: number;
  readonly x: number;
  readonly y: number;
  readonly rotationDeg: QuarterTurn;
  readonly geometry: RoomGeometry;
}

export interface HouseFloor {
  readonly level: number;
  readonly name: string;
  /** Floor to floor: the floor's rooms, then its slab. */
  readonly heightMm: number;
}

export const STAIR_TYPES = ['straight', 'l', 'u', 'spiral'] as const;
export type StairType = (typeof STAIR_TYPES)[number];
export const STAIR_TURNS = ['left', 'right'] as const;
export type StairTurn = (typeof STAIR_TURNS)[number];
export const HANDRAILS = ['none', 'left', 'right', 'both'] as const;
export type Handrails = (typeof HANDRAILS)[number];

/** A stair from `level` to the floor above (ADR-143). (x, y) is the centre of its bounding box in the house. */
export interface HouseStair {
  readonly id: string;
  readonly level: number;
  readonly type: StairType;
  readonly x: number;
  readonly y: number;
  readonly rotationDeg: number;
  readonly widthMm: number;
  /** Which way an L or U turns, and which way a spiral climbs. */
  readonly turn: StairTurn;
  readonly handrails: Handrails;
  readonly colour: string;
}

export const ROOF_TYPES = ['flat', 'shed', 'gable', 'hip', 'pyramid'] as const;
export type RoofType = (typeof ROOF_TYPES)[number];

/** A roof piece on top of `level` (ADR-144): a rectangle centred on (x, y), its ridge along its width. */
export interface HouseRoof {
  readonly id: string;
  readonly level: number;
  readonly type: RoofType;
  readonly x: number;
  readonly y: number;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly rotationDeg: QuarterTurn;
  readonly pitchDeg: number;
  readonly overhangMm: number;
}

/** The structure every version of the house shares (ADR-141), stored as `HouseLayout.LayoutJson`. */
export interface HouseLayout {
  readonly schemaVersion: 1;
  readonly floors: readonly HouseFloor[];
  readonly stairs: readonly HouseStair[];
  readonly roofs: readonly HouseRoof[];
}

/** What a house version adds outside the rooms (ADR-141), stored as `HouseVersion.FinishesJson`. */
export interface HouseFinishes {
  readonly schemaVersion: 1;
  readonly outsideWalls: { readonly colour: string };
  readonly roof: { readonly materialId: string; readonly colour: string };
}

/** Mirrors the server's `HouseRules`. */
export const HOUSE_LIMITS = {
  schemaVersion: 1,
  maxFloors: 12,
  /** ProjectRules.MaxRoomsPerProject. */
  maxRooms: 50,
  minLevel: -5,
  maxLevel: 100,
  floorNameMaxLength: 50,
  /** The slab between a floor's ceilings and the floor above. */
  slabMm: 250,
  minFloorHeightMm: 2050,
  maxFloorHeightMm: 6500,
  defaultMinFloorHeightMm: 2600,
  maxStairs: 20,
  maxRoofs: 30,
  minStairWidthMm: 600,
  maxStairWidthMm: 2000,
  minRoofSideMm: 500,
  maxRoofSideMm: 60_000,
  maxRoofPitchDeg: 60,
  maxRoofOverhangMm: 1000,
  maxIdLength: 16,
  /** Rooms on one floor may touch but not overlap by more than this. */
  overlapToleranceMm: 10,
  /** Facing walls join when the gap between their inside faces is at most the thicker wall plus this. */
  joinToleranceMm: 20,
  /** Shorter shared stretches than this are ignored. */
  minSharedMm: 50,
  /** A dragged room snaps against a wall within this distance. */
  roomSnapMm: 300,
  /** ... and lines its ends up with the other wall's ends within this. */
  roomAlignMm: 150,
  /** Rooms laid out automatically are this far apart. */
  autoLayoutGapMm: 1000,
} as const;

export const DEFAULT_HOUSE_FINISHES: HouseFinishes = {
  schemaVersion: 1,
  outsideWalls: { colour: '#E9E4DA' },
  roof: { materialId: 'roof-tiles', colour: '#8A5A44' },
};
