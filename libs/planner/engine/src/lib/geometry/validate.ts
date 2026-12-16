import type {
  GeometryCorner,
  GeometryInteriorWall,
  GeometryOpening,
  GeometryWall,
  RoomGeometry,
} from '@spacecraft/shared/models';
import {
  DOOR_HINGES,
  DOOR_STYLES,
  DOOR_SWINGS,
  GEOMETRY_LIMITS,
  GEOMETRY_PROVIDERS,
  OPENING_TYPES,
  PASSAGE_STYLES,
  WINDOW_STYLES,
} from './limits';
import { cross, distance, dotAt, segmentsIntersect, signedArea2 } from './math';

const ID_PATTERN = /^[a-z0-9]{1,16}$/;
const L = GEOMETRY_LIMITS;

/**
 * RoomGeometry v1 validation: the same rules, order and messages as the server's `RoomGeometryValidator`, checked
 * against the shared cases in `fixtures/room-geometry/cases.json` (ADR-018). Returns an empty list when valid.
 * Messages name the offending element so the editor can point at it.
 */
export function validateGeometry(geometry: RoomGeometry): string[] {
  const errors: string[] = [];
  if (geometry.schemaVersion !== L.schemaVersion) {
    return [`schemaVersion must be ${L.schemaVersion}.`];
  }

  // Not a server rule: the server's JSON binding already refuses fractions. The editor rounds, so this catches bugs.
  if (!wholeMillimetres(geometry)) {
    return ['Lengths must be whole millimetres.'];
  }

  const source = geometry.source;
  if (!source || !GEOMETRY_PROVIDERS.includes(source.provider ?? '') || !(source.providerVersion >= 1)) {
    errors.push('source.provider must be a known provider with providerVersion 1 or later.');
  }

  if (geometry.ceilingHeightMm < L.minCeilingHeightMm || geometry.ceilingHeightMm > L.maxCeilingHeightMm) {
    errors.push(`ceilingHeightMm must be between ${L.minCeilingHeightMm} and ${L.maxCeilingHeightMm}.`);
  }

  const corners = geometry.corners ?? [];
  const walls = geometry.walls ?? [];
  const openings = geometry.openings ?? [];
  const interiorWalls = geometry.interiorWalls ?? [];

  if (corners.length < L.minCorners || corners.length > L.maxCorners) {
    errors.push(`A room needs between ${L.minCorners} and ${L.maxCorners} corners.`);
    return errors;
  }

  if (openings.length > L.maxOpenings) {
    errors.push(`A room can have at most ${L.maxOpenings} openings.`);
    return errors;
  }

  if (interiorWalls.length > L.maxInteriorWalls) {
    errors.push(`A room can have at most ${L.maxInteriorWalls} interior walls.`);
    return errors;
  }

  if (
    !validateIds(
      [...corners, ...walls, ...openings, ...interiorWalls].map((e) => e?.id),
      errors,
    )
  ) {
    return errors;
  }

  for (const corner of corners) {
    if (Math.abs(corner.x) > L.maxCoordinateMm || Math.abs(corner.y) > L.maxCoordinateMm) {
      errors.push(`Corner ${corner.id} is more than ${L.maxCoordinateMm / 1000} m from the origin.`);
    }
  }
  if (errors.length > 0) {
    return errors;
  }

  if (!validateWalls(corners, walls, errors)) {
    return errors;
  }

  validatePolygon(corners, errors);
  validateOpenings(geometry.ceilingHeightMm, corners, walls, openings, errors);
  validateInteriorWalls(interiorWalls, errors);
  return errors;
}

/**
 * The same room with corners in counter-clockwise order (the result validates again). Reversing the walk swaps each wall's ends, so opening
 * offsets are re-measured from the new start and door hinges flip side (as on the server). Call only on valid geometry.
 */
export function normaliseCounterClockwise(geometry: RoomGeometry): RoomGeometry {
  if (signedArea2(geometry.corners) > 0) {
    return geometry;
  }
  const cornersById = new Map(geometry.corners.map((c) => [c.id, c]));
  const wallsById = new Map(geometry.walls.map((w) => [w.id, w]));
  return {
    ...geometry,
    // The first corner stays first and the rest reverse, so wall i still runs from corner i to corner i + 1.
    corners: [geometry.corners[0], ...geometry.corners.slice(1).reverse()],
    walls: [...geometry.walls].reverse().map((w) => ({ ...w, from: w.to, to: w.from })),
    openings: geometry.openings.map((o) => {
      const wall = wallsById.get(o.wallId) as GeometryWall;
      const length = Math.round(
        distance(cornersById.get(wall.from) as GeometryCorner, cornersById.get(wall.to) as GeometryCorner),
      );
      const opening: GeometryOpening = { ...o, offsetMm: Math.max(0, length - o.offsetMm - o.widthMm) };
      return o.door
        ? { ...opening, door: { ...o.door, hinge: o.door.hinge === 'left' ? 'right' : 'left' } }
        : opening;
    }),
  };
}

function wholeMillimetres(g: RoomGeometry): boolean {
  const values = [
    g.ceilingHeightMm,
    ...(g.corners ?? []).flatMap((c) => (c ? [c.x, c.y] : [])),
    ...(g.walls ?? []).map((w) => w?.thicknessMm ?? 0),
    ...(g.openings ?? []).flatMap((o) => (o ? [o.offsetMm, o.widthMm, o.heightMm, o.sillMm] : [])),
    ...(g.interiorWalls ?? []).flatMap((w) =>
      w ? [w.thicknessMm, w.from?.x ?? 0, w.from?.y ?? 0, w.to?.x ?? 0, w.to?.y ?? 0] : [],
    ),
  ];
  return values.every((v) => Number.isInteger(v));
}

function validateIds(ids: readonly (string | undefined)[], errors: string[]): boolean {
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      errors.push(`Ids must be 1 to ${L.maxIdLength} lowercase letters or digits.`);
      return false;
    }
    if (seen.has(id)) {
      errors.push(`The id '${id}' is used more than once.`);
      return false;
    }
    seen.add(id);
  }
  return true;
}

function validateWalls(
  corners: readonly GeometryCorner[],
  walls: readonly GeometryWall[],
  errors: string[],
): boolean {
  // Walls close the polygon in order: wall i runs from corner i to corner i+1 (wrapping).
  if (walls.length !== corners.length) {
    errors.push('There must be exactly one wall per corner, closing the room in order.');
    return false;
  }
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i];
    const from = corners[i];
    const to = corners[(i + 1) % corners.length];
    if (wall.from !== from.id || wall.to !== to.id) {
      errors.push(`Wall ${wall.id} must run from corner ${from.id} to corner ${to.id}.`);
      return false;
    }
    if (wall.thicknessMm < L.minWallThicknessMm || wall.thicknessMm > L.maxWallThicknessMm) {
      errors.push(
        `Wall ${wall.id} must be between ${L.minWallThicknessMm} and ${L.maxWallThicknessMm} mm thick.`,
      );
    }
    if (distance(from, to) < L.minWallLengthMm) {
      errors.push(`Wall ${wall.id} is shorter than ${L.minWallLengthMm} mm.`);
    }
  }
  return errors.length === 0;
}

function validatePolygon(corners: readonly GeometryCorner[], errors: string[]): void {
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Adjacent edges share a corner; only non-adjacent edges may not touch at all.
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        continue;
      }
      if (segmentsIntersect(corners[i], corners[(i + 1) % n], corners[j], corners[(j + 1) % n])) {
        errors.push('The walls cross or touch each other; the floor plan must be a simple closed shape.');
        return;
      }
    }
  }

  // Adjacent edges folding back onto each other (a zero-angle spike) are also not a simple polygon.
  for (let i = 0; i < n; i++) {
    const prev = corners[(i + n - 1) % n];
    const current = corners[i];
    const next = corners[(i + 1) % n];
    if (cross(prev, current, next) === 0 && dotAt(prev, current, next) > 0) {
      errors.push(`The walls at corner ${current.id} fold back on themselves.`);
      return;
    }
  }

  if (signedArea2(corners) === 0) {
    errors.push('The floor plan has no area.');
  }
}

function validateInteriorWalls(interiorWalls: readonly GeometryInteriorWall[], errors: string[]): void {
  for (const wall of interiorWalls) {
    if (!wall.from || !wall.to) {
      errors.push(`Interior wall ${wall.id} needs two ends.`);
      continue;
    }
    if ([wall.from.x, wall.from.y, wall.to.x, wall.to.y].some((v) => Math.abs(v) > L.maxCoordinateMm)) {
      errors.push(`Interior wall ${wall.id} is more than ${L.maxCoordinateMm / 1000} m from the origin.`);
      continue;
    }
    if (wall.thicknessMm < L.minWallThicknessMm || wall.thicknessMm > L.maxWallThicknessMm) {
      errors.push(
        `Interior wall ${wall.id} must be between ${L.minWallThicknessMm} and ${L.maxWallThicknessMm} mm thick.`,
      );
    }
    if (distance(wall.from, wall.to) < L.minWallLengthMm) {
      errors.push(`Interior wall ${wall.id} is shorter than ${L.minWallLengthMm} mm.`);
    }
  }
}

function capitalised(type: string): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function validateOpenings(
  ceilingHeightMm: number,
  corners: readonly GeometryCorner[],
  walls: readonly GeometryWall[],
  openings: readonly GeometryOpening[],
  errors: string[],
): void {
  const cornersById = new Map(corners.map((c) => [c.id, c]));
  const wallsById = new Map(walls.map((w) => [w.id, w]));

  for (const opening of openings) {
    if (!(OPENING_TYPES as readonly string[]).includes(opening.type ?? '')) {
      errors.push(`Opening ${opening.id} must be a door, a window or a passage.`);
      continue;
    }
    const wall = opening.wallId ? wallsById.get(opening.wallId) : undefined;
    if (!wall) {
      errors.push(`Opening ${opening.id} is on a wall that does not exist.`);
      continue;
    }

    if (opening.type === 'door') {
      const door = opening.door;
      if (
        !door ||
        !(DOOR_HINGES as readonly string[]).includes(door.hinge ?? '') ||
        !(DOOR_SWINGS as readonly string[]).includes(door.swing ?? '')
      ) {
        errors.push(`Door ${opening.id} needs a hinge (left or right) and a swing (in or out).`);
      }
    } else if (opening.door) {
      errors.push(`${capitalised(opening.type)} ${opening.id} cannot have door properties.`);
    }

    if (opening.style !== null && opening.style !== undefined) {
      const styles: readonly string[] =
        opening.type === 'door' ? DOOR_STYLES : opening.type === 'window' ? WINDOW_STYLES : PASSAGE_STYLES;
      if (!styles.includes(opening.style)) {
        const choices =
          styles.length === 1
            ? styles[0]
            : `${styles.slice(0, -1).join(', ')} or ${styles[styles.length - 1]}`;
        errors.push(`${capitalised(opening.type)} ${opening.id} style must be ${choices}.`);
      }
    }

    if (opening.type !== 'window' && opening.sillMm !== 0) {
      errors.push(`${capitalised(opening.type)} ${opening.id} must start at floor level (sillMm 0).`);
    }

    const wallLength = distance(
      cornersById.get(wall.from) as GeometryCorner,
      cornersById.get(wall.to) as GeometryCorner,
    );
    if (opening.widthMm < L.minOpeningSizeMm || opening.heightMm < L.minOpeningSizeMm) {
      errors.push(`Opening ${opening.id} must be at least ${L.minOpeningSizeMm} mm wide and high.`);
    }
    if (opening.offsetMm < 0 || opening.sillMm < 0 || opening.offsetMm + opening.widthMm > wallLength) {
      errors.push(`Opening ${opening.id} does not fit within wall ${wall.id}.`);
    }
    if (opening.sillMm + opening.heightMm > ceilingHeightMm) {
      errors.push(`Opening ${opening.id} reaches above the ceiling.`);
    }
  }

  if (errors.length > 0) {
    return;
  }

  const byWall = new Map<string, GeometryOpening[]>();
  for (const opening of openings) {
    byWall.set(opening.wallId, [...(byWall.get(opening.wallId) ?? []), opening]);
  }
  for (const [wallId, group] of byWall) {
    // A stable sort by offset, as LINQ OrderBy is on the server.
    const sorted = [...group].sort((a, b) => a.offsetMm - b.offsetMm);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].offsetMm < sorted[i - 1].offsetMm + sorted[i - 1].widthMm) {
        errors.push(`Openings ${sorted[i - 1].id} and ${sorted[i].id} overlap on wall ${wallId}.`);
      }
    }
  }
}
