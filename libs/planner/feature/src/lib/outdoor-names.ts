import type {
  FenceStyle,
  GateType,
  GroundCover,
  PathMaterial,
  PoolShape,
  PoolSurround,
  SurfaceMaterial,
} from '@spacecraft/planner/engine';

/** The words for the garden's choices (PLAN sections 21.3 and 21.4), shared by the panel, plan and side bar. */
export const SURFACE_NAMES: Record<SurfaceMaterial, string> = {
  lawn: 'Lawn',
  'paving-sandstone': 'Sandstone paving',
  'paving-slate': 'Slate paving',
  'paving-brick': 'Brick paving',
  gravel: 'Gravel',
  decking: 'Decking',
  concrete: 'Concrete',
  tiles: 'Tiles',
  soil: 'Flower bed',
  sand: 'Sand',
};

export const PATH_NAMES: Record<PathMaterial, string> = {
  'paving-sandstone': 'Sandstone paving',
  'paving-slate': 'Slate paving',
  'paving-brick': 'Brick paving',
  gravel: 'Gravel',
  'stepping-stones': 'Stepping stones',
  decking: 'Decking',
  concrete: 'Concrete',
};

export const FENCE_NAMES: Record<FenceStyle, string> = {
  picket: 'Picket fence',
  panel: 'Panel fence',
  'post-and-rail': 'Post and rail fence',
  wire: 'Wire fence',
  'brick-wall': 'Brick wall',
  'stone-wall': 'Stone wall',
  hedge: 'Hedge',
};

/** Styles that take a paint colour; walls and hedges have their own. */
export const PAINTED_FENCES: ReadonlySet<FenceStyle> = new Set(['picket', 'panel', 'post-and-rail']);

export const GATE_NAMES: Record<GateType, string> = {
  single: 'Single gate',
  double: 'Double gate',
  sliding: 'Sliding driveway gate',
};

export const POOL_SHAPE_NAMES: Record<PoolShape, string> = {
  rectangle: 'Rectangle',
  rounded: 'Rounded rectangle',
  oval: 'Oval',
  outline: 'Drawn outline',
};

export const SURROUND_NAMES: Record<PoolSurround, string> = {
  'paving-sandstone': 'Sandstone paving',
  'paving-slate': 'Slate paving',
  concrete: 'Concrete',
  tiles: 'Tiles',
  decking: 'Decking',
};

export const COVER_NAMES: Record<GroundCover, string> = {
  grass: 'Grass',
  soil: 'Soil',
  sand: 'Sand',
  rock: 'Rock',
};

/** Plan colours of the garden's materials and covers: a plan symbol, not the 3D texture. */
export const MATERIAL_COLOURS: Record<SurfaceMaterial | PathMaterial | GroundCover, string> = {
  lawn: '#b9d3a1',
  'paving-sandstone': '#e3d3b0',
  'paving-slate': '#9da3a6',
  'stepping-stones': '#9da3a6',
  'paving-brick': '#c98b6b',
  gravel: '#d8d3c8',
  decking: '#b8875a',
  concrete: '#c9c7c2',
  tiles: '#e8e4dc',
  soil: '#8b6b4e',
  sand: '#eadbb4',
  grass: '#dde9d0',
  rock: '#d6d3cd',
};
