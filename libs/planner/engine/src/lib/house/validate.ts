import type { SceneItem } from '@spacecraft/shared/models';
import { GEOMETRY_LIMITS } from '../geometry/limits';
import type { CatalogueLookup } from '../scene/limits';
import { labelProblem } from '../scene/validate';
import {
  AREA_WORDS,
  isOutdoorCoordinate,
  lineLength,
  outlineErrors,
  PLOT_WORDS,
  POOL_OUTLINE_WORDS,
  SURFACE_WORDS,
} from './outline';
import {
  FENCE_STYLES,
  GATE_TYPES,
  GROUND_COVERS,
  GROUND_MODES,
  HANDRAILS,
  HOUSE_LIMITS,
  type HouseFinishes,
  type HouseGarden,
  type HouseLayout,
  type HousePlot,
  OUTDOOR_LIMITS,
  PATH_MATERIALS,
  POOL_KINDS,
  POOL_SHAPES,
  POOL_SURROUNDS,
  QUARTER_TURNS,
  ROOF_TYPES,
  STAIR_TURNS,
  STAIR_TYPES,
  SURFACE_MATERIALS,
} from './types';

/**
 * House layout v1 and v2 (with the plot, ADR-150), outside finishes v1 and garden v1 rules. Mirrors the server's `HouseLayoutValidator`; the server validates
 * every save again. Messages are for people, like the geometry validator's.
 */

export const ROOF_MATERIALS = ['roof-tiles', 'roof-metal', 'roof-slate', 'plain'] as const;

const ID = /^[A-Za-z0-9_-]+$/;
const COLOUR = /^#[0-9A-Fa-f]{6}$/;
const L = HOUSE_LIMITS;
const O = OUTDOOR_LIMITS;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const within = (v: unknown, min: number, max: number): boolean => isInt(v) && v >= min && v <= max;
const coordinate = (v: unknown): boolean =>
  within(v, -GEOMETRY_LIMITS.maxCoordinateMm, GEOMETRY_LIMITS.maxCoordinateMm);

/** An entry that isn't an object (a null in hand-made JSON) would break the checks that read its fields. */
const hasEmptyEntry = (list: readonly unknown[]): boolean =>
  list.some((e) => typeof e !== 'object' || e === null || Array.isArray(e));

/** The message for {@link hasEmptyEntry}, the same as the server's. */
const emptyEntries = (lists: readonly (readonly [string, readonly unknown[]])[]): string[] =>
  lists.filter(([, list]) => hasEmptyEntry(list)).map(([words]) => `The ${words} list has an empty entry.`);

export function validateHouseLayout(layout: HouseLayout): string[] {
  const errors: string[] = [];
  if (layout.schemaVersion !== L.schemaVersion && layout.schemaVersion !== O.layoutSchemaVersion) {
    return ['The house layout is from a newer version of Spacecraft.'];
  }
  const floors = layout.floors ?? [];
  const stairs = layout.stairs ?? [];
  const roofs = layout.roofs ?? [];
  const empty = emptyEntries([
    ['floors', floors],
    ['stairs', stairs],
    ['roofs', roofs],
  ]);
  if (empty.length > 0) {
    return empty;
  }
  if (floors.length < 1 || floors.length > L.maxFloors) {
    errors.push(`A house has 1 to ${L.maxFloors} floors.`);
  }
  const levels = floors.map((f) => f.level);
  if (new Set(levels).size !== levels.length) {
    errors.push('Each floor level can appear only once.');
  }
  const sorted = [...levels].sort((a, b) => a - b);
  if (sorted.some((level, i) => i > 0 && level !== sorted[i - 1] + 1)) {
    errors.push('Floors must follow on from each other with no gaps.');
  }
  for (const f of floors) {
    if (!within(f.level, L.minLevel, L.maxLevel)) {
      errors.push(`Floor levels are from ${L.minLevel} to ${L.maxLevel}.`);
    }
    if (typeof f.name !== 'string' || f.name.trim().length === 0 || f.name.length > L.floorNameMaxLength) {
      errors.push(`Each floor needs a name of up to ${L.floorNameMaxLength} characters.`);
    }
    if (!within(f.heightMm, L.minFloorHeightMm, L.maxFloorHeightMm)) {
      errors.push(`Floor heights are from ${L.minFloorHeightMm} to ${L.maxFloorHeightMm} mm.`);
    }
  }
  const levelSet = new Set(levels);
  const ids = new Set<string>();
  const checkId = (id: unknown, what: string) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > L.maxIdLength || !ID.test(id)) {
      errors.push(`Each ${what} needs a short id of letters, digits, - or _.`);
    } else if (ids.has(id)) {
      errors.push(`The id ${id} is used twice.`);
    } else {
      ids.add(id);
    }
  };

  if (stairs.length > L.maxStairs) {
    errors.push(`A house has at most ${L.maxStairs} stairs.`);
  }
  for (const s of stairs) {
    checkId(s.id, 'stair');
    if (!levelSet.has(s.level) || !levelSet.has(s.level + 1)) {
      errors.push('A stair needs its floor and the floor above it.');
    }
    if (!STAIR_TYPES.includes(s.type)) {
      errors.push('Stairs are straight, L-shaped, U-shaped or spiral.');
    }
    if (!coordinate(s.x) || !coordinate(s.y)) {
      errors.push('A stair is placed too far from the house.');
    }
    if (!within(s.rotationDeg, 0, 359)) {
      errors.push('A stair turns 0 to 359 degrees.');
    }
    if (!within(s.widthMm, L.minStairWidthMm, L.maxStairWidthMm)) {
      errors.push(`Stairs are ${L.minStairWidthMm} to ${L.maxStairWidthMm} mm wide.`);
    }
    if (!STAIR_TURNS.includes(s.turn) || !HANDRAILS.includes(s.handrails)) {
      errors.push('A stair has a turn of left or right and handrails on none, one or both sides.');
    }
    if (typeof s.colour !== 'string' || !COLOUR.test(s.colour)) {
      errors.push('A stair colour is a hex colour such as #A0522D.');
    }
  }

  if (roofs.length > L.maxRoofs) {
    errors.push(`A house has at most ${L.maxRoofs} roof pieces.`);
  }
  for (const r of roofs) {
    checkId(r.id, 'roof piece');
    if (!levelSet.has(r.level)) {
      errors.push('A roof sits on one of the house’s floors.');
    }
    if (!ROOF_TYPES.includes(r.type)) {
      errors.push('Roofs are flat, shed, gable, hip or pyramid.');
    }
    if (!coordinate(r.x) || !coordinate(r.y)) {
      errors.push('A roof is placed too far from the house.');
    }
    if (
      !within(r.widthMm, L.minRoofSideMm, L.maxRoofSideMm) ||
      !within(r.depthMm, L.minRoofSideMm, L.maxRoofSideMm)
    ) {
      errors.push(`A roof piece is ${L.minRoofSideMm} to ${L.maxRoofSideMm} mm on each side.`);
    }
    if (!(QUARTER_TURNS as readonly number[]).includes(r.rotationDeg)) {
      errors.push('A roof piece turns in 90 degree steps.');
    }
    if (!within(r.pitchDeg, 0, L.maxRoofPitchDeg)) {
      errors.push(`A roof's pitch is 0 to ${L.maxRoofPitchDeg} degrees.`);
    }
    if (!within(r.overhangMm, 0, L.maxRoofOverhangMm)) {
      errors.push(`A roof's overhang is 0 to ${L.maxRoofOverhangMm} mm.`);
    }
  }
  if (layout.plot) {
    validatePlot(layout.plot, checkId, errors);
  }
  return [...new Set(errors)];
}

/** The plot (ADR-147) and its ground (ADR-148). An empty outline is allowed: it is drawn round the house on open. */
function validatePlot(plot: HousePlot, checkId: (id: unknown, what: string) => void, errors: string[]): void {
  if ((plot.outline ?? []).length > 0) {
    errors.push(...outlineErrors(plot.outline, PLOT_WORDS));
  }
  const ground = plot.ground;
  if (!ground || !(GROUND_MODES as readonly string[]).includes(ground.mode)) {
    errors.push('The ground is flat or sloped.');
    return;
  }
  if (!(GROUND_COVERS as readonly string[]).includes(ground.cover)) {
    errors.push('The ground is grass, soil, sand or rock.');
  }
  const points = ground.points ?? [];
  const areas = ground.areas ?? [];
  const empty = emptyEntries([
    ['height points', points],
    ['ground areas', areas],
  ]);
  if (empty.length > 0) {
    errors.push(...empty);
    return;
  }
  if (points.length > O.maxHeightPoints) {
    errors.push(`A plot has at most ${O.maxHeightPoints} height points.`);
  }
  for (const p of points) {
    checkId(p.id, 'height point');
    if (!isOutdoorCoordinate(p.x) || !isOutdoorCoordinate(p.y)) {
      errors.push('A height point is too far from the house.');
    }
    if (!within(p.heightMm, O.minHeightMm, O.maxHeightMm)) {
      errors.push(`Heights are from ${O.minHeightMm} to ${O.maxHeightMm} mm.`);
    }
  }
  if (areas.length > O.maxCoverAreas) {
    errors.push(`A plot has at most ${O.maxCoverAreas} ground areas.`);
  }
  for (const a of areas) {
    checkId(a.id, 'ground area');
    if (!(GROUND_COVERS as readonly string[]).includes(a.cover)) {
      errors.push('The ground is grass, soil, sand or rock.');
    }
    errors.push(...outlineErrors(a.outline, AREA_WORDS));
  }
}

const ITEM_ID = /^[a-z0-9]{1,16}$/;

/**
 * A version's garden (ADR-149). Items are checked against the catalogue like a scene's, in house millimetres and
 * above the ground. Mirrors the server's `OutdoorJson.ValidateGarden`; empty when valid.
 */
export function validateGarden(garden: HouseGarden, catalogue: CatalogueLookup): string[] {
  if (garden.schemaVersion !== O.gardenSchemaVersion) {
    return ['The garden is from a newer version of Spacecraft.'];
  }
  const errors: string[] = [];
  const surfaces = garden.surfaces ?? [];
  const paths = garden.paths ?? [];
  const fences = garden.fences ?? [];
  const pools = garden.pools ?? [];
  const items = garden.items ?? [];
  if (surfaces.length > O.maxSurfaces) errors.push(`A garden has at most ${O.maxSurfaces} surfaces.`);
  if (paths.length > O.maxPaths) errors.push(`A garden has at most ${O.maxPaths} paths.`);
  if (fences.length > O.maxFences)
    errors.push(`A garden has at most ${O.maxFences} fences, walls and hedges.`);
  if (pools.length > O.maxPools) errors.push(`A garden has at most ${O.maxPools} pools and ponds.`);
  if (items.length > O.maxGardenItems) errors.push(`A garden has at most ${O.maxGardenItems} items.`);
  if (errors.length > 0) {
    return errors;
  }
  const empty = emptyEntries([
    ['surfaces', surfaces],
    ['paths', paths],
    ['fences', fences],
    ['pools', pools],
  ]);
  if (empty.length > 0) {
    return empty;
  }
  const emptyGates = emptyEntries(fences.map((f) => ['gates', f.gates ?? []] as const));
  if (emptyGates.length > 0) {
    return [emptyGates[0]];
  }

  const ids = new Set<string>();
  const checkId = (id: unknown, what: string) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > L.maxIdLength || !ID.test(id)) {
      errors.push(`Each ${what} needs a short id of letters, digits, - or _.`);
    } else if (ids.has(id)) {
      errors.push(`The id ${id} is used twice.`);
    } else {
      ids.add(id);
    }
  };

  for (const s of surfaces) {
    checkId(s.id, 'surface');
    if (!(SURFACE_MATERIALS as readonly string[]).includes(s.material)) {
      errors.push('Choose one of the surface materials.');
    }
    if (!within(s.raisedMm, 0, s.material === 'decking' ? O.maxRaisedMm : 0)) {
      errors.push(`Only decking can be raised, up to ${O.maxRaisedMm} mm.`);
    }
    if (typeof s.edging !== 'boolean' || (s.edging && s.material !== 'soil')) {
      errors.push('Only a soil bed has an edging.');
    }
    errors.push(...outlineErrors(s.outline, SURFACE_WORDS));
  }

  for (const p of paths) {
    checkId(p.id, 'path');
    if (!(PATH_MATERIALS as readonly string[]).includes(p.material)) {
      errors.push('Choose one of the path materials.');
    }
    lineErrors(p.points, 'A path', errors);
    if (!within(p.widthMm, O.minPathWidthMm, O.maxPathWidthMm)) {
      errors.push(`Paths are ${O.minPathWidthMm} to ${O.maxPathWidthMm} mm wide.`);
    }
  }

  for (const f of fences) {
    checkId(f.id, 'fence');
    if (!(FENCE_STYLES as readonly string[]).includes(f.style)) {
      errors.push('Choose one of the fence, wall and hedge styles.');
    }
    const lineOk = lineErrors(f.points, 'A fence', errors);
    if (!within(f.heightMm, O.minFenceHeightMm, O.maxFenceHeightMm)) {
      errors.push(`Fences, walls and hedges are ${O.minFenceHeightMm} to ${O.maxFenceHeightMm} mm high.`);
    }
    if (typeof f.colour !== 'string' || !COLOUR.test(f.colour)) {
      errors.push('A fence colour is a hex colour such as #8B6B4A.');
    }
    const gates = f.gates ?? [];
    if (gates.length > O.maxGates) {
      errors.push(`A fence has at most ${O.maxGates} gates.`);
    }
    const length = lineOk ? lineLength(f.points) : 0;
    for (const g of gates) {
      checkId(g.id, 'gate');
      if (!(GATE_TYPES as readonly string[]).includes(g.type)) {
        errors.push('Gates are single, double or sliding.');
      }
      if (!within(g.widthMm, O.minGateWidthMm, O.maxGateWidthMm)) {
        errors.push(`Gates are ${O.minGateWidthMm} to ${O.maxGateWidthMm} mm wide.`);
      } else if (
        lineOk &&
        (!isInt(g.atMm) || g.atMm - g.widthMm / 2 < 0 || g.atMm + g.widthMm / 2 > length + 0.5)
      ) {
        errors.push('A gate must lie on its fence.');
      }
    }
  }

  for (const p of pools) {
    checkId(p.id, 'pool');
    if (!(POOL_KINDS as readonly string[]).includes(p.kind)) {
      errors.push('A pool is a pool or a pond.');
    }
    if (!(POOL_SHAPES as readonly string[]).includes(p.shape)) {
      errors.push('Pools are rectangles, rounded rectangles, ovals or drawn outlines.');
    }
    if (!isOutdoorCoordinate(p.x) || !isOutdoorCoordinate(p.y)) {
      errors.push('A pool is too far from the house.');
    }
    if (p.shape === 'outline') {
      errors.push(...outlineErrors(p.outline, POOL_OUTLINE_WORDS));
    } else {
      if (
        !within(p.widthMm, O.minPoolSideMm, O.maxPoolSideMm) ||
        !within(p.lengthMm, O.minPoolSideMm, O.maxPoolSideMm)
      ) {
        errors.push(`A pool is ${O.minPoolSideMm} to ${O.maxPoolSideMm} mm on each side.`);
      }
      if ((p.outline ?? []).length > 0) {
        errors.push('Only a drawn pool has an outline.');
      }
    }
    if (!within(p.rotationDeg, 0, 359)) {
      errors.push('A pool turns 0 to 359 degrees.');
    }
    if (!within(p.depthMm, O.minPoolDepthMm, O.maxPoolDepthMm)) {
      errors.push(`Pools are ${O.minPoolDepthMm} to ${O.maxPoolDepthMm} mm deep.`);
    } else if (p.deepEndMm !== null && !within(p.deepEndMm, p.depthMm + 1, O.maxPoolDepthMm)) {
      errors.push(`A deep end is deeper than the pool, up to ${O.maxPoolDepthMm} mm.`);
    }
    if (!within(p.surroundMm, 0, p.kind === 'pond' ? 0 : O.maxSurroundMm)) {
      errors.push(
        p.kind === 'pond'
          ? 'A pond has no surround.'
          : `A pool's surround is 0 to ${O.maxSurroundMm} mm wide.`,
      );
    }
    if (!(POOL_SURROUNDS as readonly string[]).includes(p.surround)) {
      errors.push('Choose one of the pool surround materials.');
    }
    if (!within(p.rimMm, O.minHeightMm, O.maxHeightMm)) {
      errors.push(`A pool's rim is from ${O.minHeightMm} to ${O.maxHeightMm} mm.`);
    }
  }

  if (items.some((i) => typeof i?.id !== 'string' || !ITEM_ID.test(i.id))) {
    errors.push('Garden item ids must be 1-16 lowercase letters or digits.');
  } else if (new Set(items.map((i) => i.id)).size !== items.length) {
    errors.push('Garden item ids must be unique.');
  } else {
    for (const item of items) {
      gardenItemErrors(item, catalogue, errors);
    }
  }
  return [...new Set(errors)];
}

/** A path's or fence's line; false when its points can't be measured. */
function lineErrors(
  points: readonly { x: number; y: number }[] | null | undefined,
  subject: string,
  errors: string[],
): boolean {
  const line = points ?? [];
  if (line.length < O.minPathPoints || line.length > O.maxLinePoints) {
    errors.push(`${subject} has ${O.minPathPoints} to ${O.maxLinePoints} points.`);
    return false;
  }
  if (line.some((p) => !isOutdoorCoordinate(p?.x) || !isOutdoorCoordinate(p?.y))) {
    errors.push(`${subject} is too far from the house.`);
    return false;
  }
  if (line.some((p, i) => i > 0 && p.x === line[i - 1].x && p.y === line[i - 1].y)) {
    errors.push(`${subject}'s points must be apart.`);
    return false;
  }
  return true;
}

function gardenItemErrors(item: SceneItem, catalogue: CatalogueLookup, errors: string[]): void {
  const bounds = catalogue(item.catalogueItemId);
  if (!bounds) {
    errors.push(`Garden item ${item.id} uses a catalogue item that does not exist.`);
    return;
  }
  if (item.variant !== null && item.variant !== undefined && !bounds.variants.includes(item.variant)) {
    errors.push(`Garden item ${item.id} uses a variant its catalogue item does not offer.`);
  }
  const p = item.position;
  if (!p || !isOutdoorCoordinate(p.x) || !isOutdoorCoordinate(p.y)) {
    errors.push(`Garden item ${item.id} is more than ${O.maxCoordinateMm / 1000} m from the house.`);
  } else if (!within(p.elevationMm, 0, O.maxGardenItemElevationMm)) {
    errors.push(
      `Garden item ${item.id} must be between 0 and ${O.maxGardenItemElevationMm} mm above the ground.`,
    );
  }
  if (!within(item.rotationDeg, 0, 359)) {
    errors.push(`Garden item ${item.id} rotation must be between 0 and 359 degrees.`);
  }
  const size = item.dimensionsMm;
  // The scene's rule (ADR-119): within the scale range, give or take a millimetre of rounding.
  const fits = (value: number, base: number) =>
    isInt(value) && value >= base * bounds.minScale - 1 && value <= base * bounds.maxScale + 1;
  const scale = (value: number): string => String(Number(value.toFixed(2)));
  if (
    !size ||
    !fits(size.w, bounds.widthMm) ||
    !fits(size.d, bounds.depthMm) ||
    !fits(size.h, bounds.heightMm)
  ) {
    errors.push(
      `Garden item ${item.id} must stay between ${scale(bounds.minScale)}x and ${scale(bounds.maxScale)}x its catalogue size.`,
    );
  }
  if (item.label !== null && item.label !== undefined && labelProblem(String(item.label)) !== null) {
    errors.push(`Garden item ${item.id} label must be 1 to 60 characters of plain text.`);
  }
}

export function validateHouseFinishes(finishes: HouseFinishes): string[] {
  const errors: string[] = [];
  if (finishes.schemaVersion !== 1) {
    return ['The outside finishes are from a newer version of Spacecraft.'];
  }
  if (!COLOUR.test(finishes.outsideWalls?.colour ?? '')) {
    errors.push('The outside wall colour is a hex colour such as #E9E4DA.');
  }
  if (!(ROOF_MATERIALS as readonly string[]).includes(finishes.roof?.materialId ?? '')) {
    errors.push('Choose one of the roof materials.');
  }
  if (!COLOUR.test(finishes.roof?.colour ?? '')) {
    errors.push('The roof colour is a hex colour such as #8A5A44.');
  }
  return errors;
}
