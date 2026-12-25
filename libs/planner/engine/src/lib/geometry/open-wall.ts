import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';
import { nextId, wallFrame, wallFrames } from './edit';
import { GEOMETRY_LIMITS } from './limits';
import { openingName } from './opening-symbols';

// Removing one of a room's own walls. A room is a closed outline (its floor, its furniture's limits and what it shares
// with the next room all come from it), so the wall's line stays and the wall itself goes: it is stored as a plain
// doorway as wide as the wall and as high as the ceiling, which the saved format and the server already accept. Drawn
// and built as no wall at all; removing that opening puts the wall back.

/** Openings are whole millimetres and walls may not be: an opening this close to the wall's ends reaches them. */
const REACH_MM = 1;

/** Whether an opening on a wall of this length, under this ceiling, takes the whole wall out. */
export function opensWholeWall(opening: GeometryOpening, lengthMm: number, ceilingMm: number): boolean {
  return (
    opening.type === 'passage' &&
    !opening.style &&
    opening.offsetMm <= REACH_MM &&
    opening.offsetMm + opening.widthMm >= Math.floor(lengthMm) - REACH_MM &&
    opening.heightMm >= ceilingMm
  );
}

/** Whether this opening is a wall that was removed. */
export function isOpenWall(geometry: RoomGeometry, opening: GeometryOpening): boolean {
  const frame = wallFrame(geometry, opening.wallId);
  return !!frame && opensWholeWall(opening, frame.length, geometry.ceilingHeightMm);
}

/** An opening's name in the editors: "Door", "Arched doorway", or "Removed wall" for a wall taken out. */
export function openingLabel(geometry: RoomGeometry, opening: GeometryOpening): string {
  return isOpenWall(geometry, opening) ? 'Removed wall' : openingName(opening);
}

/** The opening that stands for a removed wall, or null while the wall is there. */
export function openWallOf(geometry: RoomGeometry, wallId: string): GeometryOpening | null {
  return geometry.openings.find((o) => o.wallId === wallId && isOpenWall(geometry, o)) ?? null;
}

/**
 * Removes a room's own wall: the room is open on that side, and the wall's doors and windows go with it. Null when there
 * is no such wall, it is already open, or the room has as many openings as it can hold.
 */
export function openWall(
  geometry: RoomGeometry,
  wallId: string,
): { geometry: RoomGeometry; openingId: string } | null {
  const frame = wallFrame(geometry, wallId);
  if (!frame || openWallOf(geometry, wallId)) return null;
  const others = geometry.openings.filter((o) => o.wallId !== wallId);
  if (others.length >= GEOMETRY_LIMITS.maxOpenings) return null;
  const openingId = nextId(geometry, 'o');
  const opening: GeometryOpening = {
    id: openingId,
    wallId,
    type: 'passage',
    offsetMm: 0,
    widthMm: Math.floor(frame.length),
    heightMm: geometry.ceilingHeightMm,
    sillMm: 0,
  };
  return { geometry: { ...geometry, openings: [...others, opening] }, openingId };
}

/** After a change of size or ceiling: walls that were open before it are open to their new ends and ceiling. */
export function keepWallsOpen(before: RoomGeometry, after: RoomGeometry): RoomGeometry {
  const open = new Set(before.openings.filter((o) => isOpenWall(before, o)).map((o) => o.id));
  if (open.size === 0) return after;
  const frames = new Map(wallFrames(after).map((f) => [f.wall.id, f]));
  return {
    ...after,
    openings: after.openings.map((o) => {
      const frame = open.has(o.id) ? frames.get(o.wallId) : undefined;
      return frame
        ? { ...o, offsetMm: 0, widthMm: Math.floor(frame.length), heightMm: after.ceilingHeightMm }
        : o;
    }),
  };
}
