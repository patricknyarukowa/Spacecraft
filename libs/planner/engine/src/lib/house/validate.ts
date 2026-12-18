import { GEOMETRY_LIMITS } from '../geometry/limits';
import {
  HANDRAILS,
  HOUSE_LIMITS,
  type HouseFinishes,
  type HouseLayout,
  QUARTER_TURNS,
  ROOF_TYPES,
  STAIR_TURNS,
  STAIR_TYPES,
} from './types';

/**
 * House layout v1 and outside finishes v1 rules. Mirrors the server's `HouseLayoutValidator`; the server validates
 * every save again. Messages are for people, like the geometry validator's.
 */

export const ROOF_MATERIALS = ['roof-tiles', 'roof-metal', 'roof-slate', 'plain'] as const;

const ID = /^[A-Za-z0-9_-]+$/;
const COLOUR = /^#[0-9A-Fa-f]{6}$/;
const L = HOUSE_LIMITS;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const within = (v: unknown, min: number, max: number): boolean => isInt(v) && v >= min && v <= max;
const coordinate = (v: unknown): boolean =>
  within(v, -GEOMETRY_LIMITS.maxCoordinateMm, GEOMETRY_LIMITS.maxCoordinateMm);

export function validateHouseLayout(layout: HouseLayout): string[] {
  const errors: string[] = [];
  if (layout.schemaVersion !== L.schemaVersion) {
    return ['The house layout is from a newer version of Spacecraft.'];
  }
  const floors = layout.floors ?? [];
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

  const stairs = layout.stairs ?? [];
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

  const roofs = layout.roofs ?? [];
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
  return [...new Set(errors)];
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
