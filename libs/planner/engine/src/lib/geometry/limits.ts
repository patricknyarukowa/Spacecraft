/**
 * RoomGeometry v1 limits. Mirrors the server's `RoomGeometryLimits` (PLAN section 5.2); the shared fixture cases
 * keep the two validators in step, and the server still validates every save.
 */
export const GEOMETRY_LIMITS = {
  schemaVersion: 1,
  minCorners: 3,
  maxCorners: 64,
  maxOpenings: 128,
  maxInteriorWalls: 64,
  minWallLengthMm: 100,
  minCeilingHeightMm: 1800,
  maxCeilingHeightMm: 6000,
  minWallThicknessMm: 50,
  maxWallThicknessMm: 1000,
  minOpeningSizeMm: 100,
  /** Plan coordinates stay within +/-100 m. */
  maxCoordinateMm: 100_000,
  maxIdLength: 16,
  /** Defaults for new geometry (server `RoomShapes`). */
  wallThicknessMm: 100,
  defaultCeilingMm: 2500,
} as const;

export const GEOMETRY_PROVIDERS: readonly string[] = ['manual', 'photo'];
export const OPENING_TYPES = ['door', 'window', 'passage'] as const;
export type OpeningType = (typeof OPENING_TYPES)[number];
export const DOOR_HINGES = ['left', 'right'] as const;
export const DOOR_SWINGS = ['in', 'out'] as const;

/**
 * Opening styles (ADR-122, ADR-131). Optional: no style means a single door, a casement window or a plain
 * square-headed doorway, which is how older rooms are drawn.
 */
export const DOOR_STYLES = ['single', 'double', 'sliding', 'entry', 'garage'] as const;
export const WINDOW_STYLES = ['casement', 'sliding', 'fixed'] as const;
export const PASSAGE_STYLES = ['arch'] as const;
export type DoorStyle = (typeof DOOR_STYLES)[number];
export type WindowStyle = (typeof WINDOW_STYLES)[number];
export type PassageStyle = (typeof PASSAGE_STYLES)[number];
export type OpeningStyle = DoorStyle | WindowStyle | PassageStyle;

/** Sizes for a newly added opening; the editor shrinks them to fit the wall and ceiling. */
export const OPENING_DEFAULTS: Readonly<
  Record<OpeningType, { widthMm: number; heightMm: number; sillMm: number }>
> = {
  door: { widthMm: 820, heightMm: 2040, sillMm: 0 },
  window: { widthMm: 1200, heightMm: 1200, sillMm: 900 },
  passage: { widthMm: 900, heightMm: 2100, sillMm: 0 },
};

/** A style's own default width where it differs from its type's (ADR-122): two leaves need more room. */
export const STYLE_WIDTHS: Readonly<Partial<Record<OpeningStyle, number>>> = {
  double: 1400,
  sliding: 1500,
  entry: 1000,
  garage: 2400,
};

/** A style's own default height where it differs from its type's: a garage door is taller than a room door. */
export const STYLE_HEIGHTS: Readonly<Partial<Record<OpeningStyle, number>>> = {
  garage: 2100,
};

const STYLE_LABELS: Readonly<Record<OpeningStyle, string>> = {
  single: 'Room door',
  double: 'Double door',
  sliding: 'Sliding',
  entry: 'Entry door',
  garage: 'Garage door',
  casement: 'Opening (casement)',
  fixed: 'Fixed',
  arch: 'Arched doorway',
};

/**
 * The styles an editor offers for an opening type, with plain labels. A passage's plain doorway has no stored style,
 * so its value is the empty string (save it as no style).
 */
export function styleOptions(type: string): { readonly value: OpeningStyle | ''; readonly label: string }[] {
  if (type === 'passage') {
    return [
      { value: '', label: 'Plain doorway' },
      ...PASSAGE_STYLES.map((value) => ({ value, label: STYLE_LABELS[value] })),
    ];
  }
  const styles: readonly OpeningStyle[] = type === 'door' ? DOOR_STYLES : WINDOW_STYLES;
  return styles.map((value) => ({
    value,
    label: value === 'sliding' ? `Sliding ${type}` : STYLE_LABELS[value],
  }));
}

/** The style an opening of this type has when none is stored (passages have none). */
export function defaultStyle(type: string): DoorStyle | WindowStyle | null {
  return type === 'door' ? 'single' : type === 'window' ? 'casement' : null;
}
