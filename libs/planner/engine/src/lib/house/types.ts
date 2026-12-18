import type { RoomGeometry, SceneItem } from '@spacecraft/shared/models';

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

/** A corner of the plot or of an area drawn on it, in house millimetres. */
export interface PlotPoint {
  readonly x: number;
  readonly y: number;
}

export const GROUND_MODES = ['flat', 'sloped'] as const;
export type GroundMode = (typeof GROUND_MODES)[number];
export const GROUND_COVERS = ['grass', 'soil', 'sand', 'rock'] as const;
export type GroundCover = (typeof GROUND_COVERS)[number];

/** A place on a sloped plot with its height above (or below) the ground floor's base (ADR-148). */
export interface HeightPoint {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly heightMm: number;
}

/** An area of the plot whose natural ground is other than the plot's own (a rocky outcrop, a sandy patch). */
export interface CoverArea {
  readonly id: string;
  readonly cover: GroundCover;
  readonly outline: readonly PlotPoint[];
}

/** The ground: flat, or shaped by height points; heights stay stored (and hidden) while it is flat (ADR-148). */
export interface HouseGround {
  readonly mode: GroundMode;
  readonly points: readonly HeightPoint[];
  readonly cover: GroundCover;
  readonly areas: readonly CoverArea[];
}

/** The site (ADR-147): its boundary and its ground. An empty outline is made round the house when it opens. */
export interface HousePlot {
  readonly outline: readonly PlotPoint[];
  readonly ground: HouseGround;
}

/** The structure every version of the house shares (ADR-141), stored as `HouseLayout.LayoutJson`. */
export interface HouseLayout {
  /** 2 since Phase 15 (ADR-150); a version 1 layout has no plot and is written as 2 on its next save. */
  readonly schemaVersion: 1 | 2;
  readonly floors: readonly HouseFloor[];
  readonly stairs: readonly HouseStair[];
  readonly roofs: readonly HouseRoof[];
  /** Null until the house has a plot (version 1 layouts, and houses not opened since Phase 15). */
  readonly plot?: HousePlot | null;
}

// ---- The garden: everything built or planted on the plot, kept with each version (ADR-149) ----

export const SURFACE_MATERIALS = [
  'lawn',
  'paving-sandstone',
  'paving-slate',
  'paving-brick',
  'gravel',
  'decking',
  'concrete',
  'tiles',
  'soil',
  'sand',
] as const;
export type SurfaceMaterial = (typeof SURFACE_MATERIALS)[number];

export const PATH_MATERIALS = [
  'paving-sandstone',
  'paving-slate',
  'paving-brick',
  'gravel',
  'stepping-stones',
  'decking',
  'concrete',
] as const;
export type PathMaterial = (typeof PATH_MATERIALS)[number];

export const FENCE_STYLES = [
  'picket',
  'panel',
  'post-and-rail',
  'wire',
  'brick-wall',
  'stone-wall',
  'hedge',
] as const;
export type FenceStyle = (typeof FENCE_STYLES)[number];

export const GATE_TYPES = ['single', 'double', 'sliding'] as const;
export type GateType = (typeof GATE_TYPES)[number];

export const POOL_KINDS = ['pool', 'pond'] as const;
export type PoolKind = (typeof POOL_KINDS)[number];
export const POOL_SHAPES = ['rectangle', 'rounded', 'oval', 'outline'] as const;
export type PoolShape = (typeof POOL_SHAPES)[number];
export const POOL_SURROUNDS = ['paving-sandstone', 'paving-slate', 'concrete', 'tiles', 'decking'] as const;
export type PoolSurround = (typeof POOL_SURROUNDS)[number];

/** A lawn, a patio, a bed: an outline in one material. Only decking may be raised (on posts, level). */
export interface GardenSurface {
  readonly id: string;
  readonly material: SurfaceMaterial;
  readonly outline: readonly PlotPoint[];
  /** Decking only: the deck's height above the ground floor's base; 0 lies on the ground. */
  readonly raisedMm: number;
  /** Soil only: an edging round the bed. */
  readonly edging: boolean;
}

/** A path or driveway along a centre line. */
export interface GardenPath {
  readonly id: string;
  readonly material: PathMaterial;
  readonly points: readonly PlotPoint[];
  readonly widthMm: number;
}

/** A gate on a fence line, centred `atMm` along it from its first point. */
export interface GardenGate {
  readonly id: string;
  readonly type: GateType;
  readonly atMm: number;
  readonly widthMm: number;
}

/** A fence, a wall or a hedge along a line. */
export interface GardenFence {
  readonly id: string;
  readonly style: FenceStyle;
  readonly points: readonly PlotPoint[];
  readonly heightMm: number;
  readonly colour: string;
  readonly gates: readonly GardenGate[];
}

/**
 * A pool or pond. Rectangles, rounded rectangles and ovals are centred on (x, y), `widthMm` across and `lengthMm`
 * along, turned anticlockwise by `rotationDeg`; a drawn one uses `outline`. The water is level at `rimMm` above the
 * ground floor's base.
 */
export interface GardenPool {
  readonly id: string;
  readonly kind: PoolKind;
  readonly shape: PoolShape;
  readonly x: number;
  readonly y: number;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly rotationDeg: number;
  readonly outline: readonly PlotPoint[];
  readonly depthMm: number;
  /** A deeper end at the far end of its length, or null. */
  readonly deepEndMm: number | null;
  readonly surroundMm: number;
  readonly surround: PoolSurround;
  readonly rimMm: number;
}

/** A version's garden, stored as `HouseVersion.GardenJson`. Items use the scene item shape in house millimetres. */
export interface HouseGarden {
  readonly schemaVersion: 1;
  readonly surfaces: readonly GardenSurface[];
  readonly paths: readonly GardenPath[];
  readonly fences: readonly GardenFence[];
  readonly pools: readonly GardenPool[];
  readonly items: readonly SceneItem[];
}

export const EMPTY_GARDEN: HouseGarden = {
  schemaVersion: 1,
  surfaces: [],
  paths: [],
  fences: [],
  pools: [],
  items: [],
};

/** Mirrors the server's `OutdoorRules` (PLAN section 21). */
export const OUTDOOR_LIMITS = {
  layoutSchemaVersion: 2,
  gardenSchemaVersion: 1,
  maxCoordinateMm: 300_000,
  maxPlotSideMm: 500_000,
  minPlotSideMm: 1000,
  minPlotCorners: 3,
  maxPlotCorners: 64,
  /** A new plot reaches this far past the house on every side. */
  firstPlotMarginMm: 5000,
  /** ... or is this size, centred on the house's origin, with no rooms. */
  emptyPlotSideMm: 10_000,
  maxHeightPoints: 400,
  minHeightMm: -50_000,
  maxHeightMm: 50_000,
  maxCoverAreas: 50,
  maxSurfaces: 200,
  maxRaisedMm: 1500,
  maxPaths: 100,
  minPathPoints: 2,
  maxLinePoints: 64,
  minPathWidthMm: 300,
  maxPathWidthMm: 6000,
  maxFences: 100,
  minFenceHeightMm: 300,
  maxFenceHeightMm: 3000,
  maxGates: 10,
  minGateWidthMm: 600,
  maxGateWidthMm: 6000,
  maxPools: 10,
  minPoolSideMm: 1000,
  maxPoolSideMm: 50_000,
  minPoolDepthMm: 500,
  maxPoolDepthMm: 3000,
  maxSurroundMm: 3000,
  maxGardenItems: 400,
  maxGardenItemElevationMm: 6000,
  /** The ground under the house and this far round it is levelled at the ground floor's base. */
  padMarginMm: 1000,
  /** The ground grid has at most this many cells a side, each at least `minGroundCellMm`. */
  maxGroundCells: 128,
  minGroundCellMm: 500,
  maxLayoutJsonBytes: 256 * 1024,
  maxGardenJsonBytes: 512 * 1024,
} as const;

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
