import type { SceneDocument } from '@spacecraft/shared/models';
import { FLOOR_MATERIAL_IDS } from './floor-materials';

/** SceneDocument v2 limits (PLAN section 5.3, ADR-119); the server's `SceneLimits` holds the same values. */
export const SCENE_LIMITS = {
  schemaVersion: 2,
  /** Version 1 (no labels) is still accepted, and normalised to version 2. */
  previousSchemaVersion: 1,
  maxLabelLength: 60,
  maxJsonBytes: 256 * 1024,
  maxItems: 200,
  /** 64 room walls and 64 interior walls (ADR-130). */
  maxWallFinishes: 128,
  maxCoordinateMm: 100_000,
  maxElevationMm: 6_000,
  /** Dimension lines on the plan (ADR-126). */
  maxMeasures: 50,
  minMeasureLengthMm: 10,
  /** Client-side rounding allowance when an item is resized. */
  resizeToleranceMm: 1,
  maxRecentColours: 16,
} as const;

export const WALL_FINISH_KINDS = ['paint', 'photo'] as const;
export const SHEENS = ['matte', 'satin', 'gloss'] as const;
export const LIGHTING_MODES = ['day', 'evening'] as const;

export type WallFinishKind = (typeof WALL_FINISH_KINDS)[number];
export type Sheen = (typeof SHEENS)[number];
export type LightingMode = (typeof LIGHTING_MODES)[number];

export const SCENE_FLOOR_MATERIALS = FLOOR_MATERIAL_IDS;

export const DEFAULT_WALL_COLOUR = '#F2EEE8';
export const DEFAULT_CEILING_COLOUR = '#FFFFFF';

/** A new design, as the server creates it (`SceneLimits.Empty()`). */
export function emptyScene(): SceneDocument {
  return {
    schemaVersion: SCENE_LIMITS.schemaVersion,
    finishes: {
      wallDefault: { kind: 'photo', colour: DEFAULT_WALL_COLOUR, sheen: 'matte' },
      walls: {},
      floor: { materialId: 'oak', rotationDeg: 0 },
      ceiling: { colour: DEFAULT_CEILING_COLOUR },
    },
    items: [],
    lighting: { mode: 'day' },
  };
}

/** What the planner needs to know about a catalogue item to place and check it. */
export interface CatalogueBounds {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly minScale: number;
  readonly maxScale: number;
  readonly variants: readonly string[];
}

export type CatalogueLookup = (catalogueItemId: string) => CatalogueBounds | undefined;
