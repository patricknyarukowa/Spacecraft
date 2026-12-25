// Framework-agnostic planner logic. Three.js rendering is the separate '@spacecraft/planner/three' library (import it dynamically).
export * from './lib/geometry/build';
export * from './lib/geometry/edit';
export * from './lib/geometry/limits';
export * from './lib/geometry/math';
export * from './lib/geometry/open-wall';
export * from './lib/geometry/opening-symbols';
export * from './lib/geometry/resize';
export * from './lib/geometry/right-angle';
export * from './lib/geometry/shapes';
export * from './lib/geometry/snap';
export * from './lib/geometry/validate';
export * from './lib/geometry/units';
export * from './lib/history';
export * from './lib/scene/edit';
export * from './lib/scene/floor-materials';
export * from './lib/scene/layout';
export * from './lib/scene/limits';
export * from './lib/scene/measure';
export * from './lib/scene/room-change';
export * from './lib/scene/validate';
export * from './lib/wizard/design';
export * from './lib/wizard/furnish';
export * from './lib/wizard/looks';
export * from './lib/wizard/random';
export * from './lib/wizard/rules';
export * from './lib/wizard/seed-items.generated';
export * from './lib/wizard/wizard-room';
export * from './lib/trace/trace';
export * from './lib/trace/suggestions';
export * from './lib/house/add-stair';
export * from './lib/house/document';
export * from './lib/house/floors';
export * from './lib/house/garden';
export * from './lib/house/ground';
export * from './lib/house/ground-materials';
export * from './lib/house/items';
export * from './lib/house/join';
export * from './lib/house/merge-rooms';
export * from './lib/house/outline';
export * from './lib/house/place';
export * from './lib/house/plot';
export * from './lib/house/roofs';
export * from './lib/house/stairs';
export * from './lib/house/types';
export * from './lib/house/validate';
export * from './lib/house/walk';
export * from './lib/sheet/schedule';
export {
  placeText,
  type LineMark,
  type PolygonMark,
  type Sheet,
  type SheetFont,
  type SheetMark,
  type TextMark,
} from './lib/sheet/sheet';
export * from './lib/sheet/plan-sheet';
export * from './lib/sheet/viewpoint';
