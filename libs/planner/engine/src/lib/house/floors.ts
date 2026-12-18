import { HOUSE_LIMITS, type HouseFloor, type HouseRoom } from './types';

/** Floors of a house (PLAN section 20.2, ADR-142): names, heights, elevations and the ceiling limit. */

const ORDINALS = [
  'Ground',
  'First',
  'Second',
  'Third',
  'Fourth',
  'Fifth',
  'Sixth',
  'Seventh',
  'Eighth',
  'Ninth',
];

export function defaultFloorName(level: number): string {
  if (level === 0) {
    return 'Ground floor';
  }
  if (level < 0) {
    return level === -1 ? 'Basement' : `Basement ${-level}`;
  }
  return level < ORDINALS.length ? `${ORDINALS[level]} floor` : `Floor ${level}`;
}

/** The highest ceiling on the floor plus the slab, and never less than the usual minimum. */
export function defaultFloorHeight(rooms: readonly HouseRoom[], level: number): number {
  const ceilings = rooms.filter((r) => r.floorLevel === level).map((r) => r.geometry.ceilingHeightMm);
  return Math.min(
    HOUSE_LIMITS.maxFloorHeightMm,
    Math.max(HOUSE_LIMITS.defaultMinFloorHeightMm, Math.max(0, ...ceilings) + HOUSE_LIMITS.slabMm),
  );
}

/** The tallest ceiling a floor of this height allows. */
export const maxCeilingFor = (floor: HouseFloor): number => floor.heightMm - HOUSE_LIMITS.slabMm;

/**
 * The floors sorted from the lowest, with every level from the lowest to the highest that has a room or is already
 * listed. Missing levels get a default name and height, so floors never have gaps and every room has its floor.
 */
export function ensureFloors(floors: readonly HouseFloor[], rooms: readonly HouseRoom[]): HouseFloor[] {
  const levels = [...floors.map((f) => f.level), ...rooms.map((r) => r.floorLevel), 0];
  const lowest = Math.min(...levels);
  const highest = Math.max(...levels);
  const byLevel = new Map(floors.map((f) => [f.level, f]));
  const result: HouseFloor[] = [];
  for (let level = lowest; level <= highest; level++) {
    result.push(
      byLevel.get(level) ?? {
        level,
        name: defaultFloorName(level),
        heightMm: defaultFloorHeight(rooms, level),
      },
    );
  }
  return result;
}

/** Where each floor's rooms stand: level 0 at 0, the floors above on the ones below, basements below 0. */
export function floorElevations(floors: readonly HouseFloor[]): Map<number, number> {
  const sorted = [...floors].sort((a, b) => a.level - b.level);
  const elevations = new Map<number, number>();
  let up = 0;
  for (const f of sorted.filter((f) => f.level >= 0)) {
    elevations.set(f.level, up);
    up += f.heightMm;
  }
  let down = 0;
  for (const f of sorted.filter((f) => f.level < 0).reverse()) {
    down -= f.heightMm;
    elevations.set(f.level, down);
  }
  return elevations;
}

/**
 * The floors raised where a room's ceiling no longer fits under the floor above (a ceiling changed on the room's own
 * page), as far as the tallest floor allows; `raised` names the floors that changed.
 */
export function fitFloorsToCeilings(
  floors: readonly HouseFloor[],
  rooms: readonly HouseRoom[],
): { readonly floors: HouseFloor[]; readonly raised: HouseFloor[] } {
  const raised: HouseFloor[] = [];
  const fitted = floors.map((f) => {
    const tallest = Math.max(
      0,
      ...rooms.filter((r) => r.floorLevel === f.level).map((r) => r.geometry.ceilingHeightMm),
    );
    const needed = Math.min(HOUSE_LIMITS.maxFloorHeightMm, tallest + HOUSE_LIMITS.slabMm);
    if (needed <= f.heightMm) return f;
    const floor = { ...f, heightMm: needed };
    raised.push(floor);
    return floor;
  });
  return { floors: fitted, raised };
}

/** Rooms whose ceiling is too tall for their floor, with the reason, for the editor and the save check. */
export function ceilingProblems(floors: readonly HouseFloor[], rooms: readonly HouseRoom[]): string[] {
  const byLevel = new Map(floors.map((f) => [f.level, f]));
  return rooms.flatMap((r) => {
    const floor = byLevel.get(r.floorLevel);
    if (!floor || r.geometry.ceilingHeightMm <= maxCeilingFor(floor)) {
      return [];
    }
    return [
      `${r.name}'s ceiling (${r.geometry.ceilingHeightMm} mm) is too tall for ${floor.name}: at most ${maxCeilingFor(floor)} mm with the floor above.`,
    ];
  });
}

/** Adds a floor above the highest or below the lowest. */
export function addFloor(floors: readonly HouseFloor[], where: 'above' | 'below'): HouseFloor[] | null {
  if (floors.length >= HOUSE_LIMITS.maxFloors) {
    return null;
  }
  const levels = floors.map((f) => f.level);
  const level = where === 'above' ? Math.max(0, ...levels) + 1 : Math.min(0, ...levels) - 1;
  if (level < HOUSE_LIMITS.minLevel || level > HOUSE_LIMITS.maxLevel) {
    return null;
  }
  const floor: HouseFloor = {
    level,
    name: defaultFloorName(level),
    heightMm: HOUSE_LIMITS.defaultMinFloorHeightMm + 150,
  };
  return [...floors, floor].sort((a, b) => a.level - b.level);
}

/** The top or bottom floor can be removed when no room, stair or roof is on it. */
export function canRemoveFloor(
  floors: readonly HouseFloor[],
  level: number,
  used: { readonly rooms: readonly HouseRoom[]; readonly levelsInUse: ReadonlySet<number> },
): boolean {
  const levels = floors.map((f) => f.level);
  const edge = level === Math.max(...levels) || level === Math.min(...levels);
  return (
    edge && level !== 0 && !used.rooms.some((r) => r.floorLevel === level) && !used.levelsInUse.has(level)
  );
}
