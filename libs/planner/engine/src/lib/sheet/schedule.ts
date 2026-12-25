import { openingName } from '../geometry/opening-symbols';
import { area } from '../geometry/math';
import { isOpenWall } from '../geometry/open-wall';
import type { HouseDocument } from '../house/document';
import { boundsOf } from '../house/place';

/** A room as the drawings list it. */
export interface ScheduledRoom {
  readonly id: string;
  readonly name: string;
  /** Inside faces, along the room's own axes: the box round it for a room that isn't a rectangle. */
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly areaMm2: number;
  readonly ceilingMm: number;
}

/** A door, window or doorway with the number it has on the plan. */
export interface ScheduledOpening {
  readonly tag: string;
  readonly roomId: string;
  readonly openingId: string;
  readonly roomName: string;
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  /** Null for anything that starts at the floor. */
  readonly sillMm: number | null;
}

export interface ScheduledFloor {
  readonly level: number;
  readonly name: string;
  readonly rooms: readonly ScheduledRoom[];
  readonly openings: readonly ScheduledOpening[];
  readonly areaMm2: number;
}

const TAG_LETTER: Record<string, string> = { door: 'D', window: 'W' };

/**
 * The rooms, doors and windows of the house, floor by floor from the lowest, as the exported drawings number them
 * (PLAN section 27): D1, W1 and O1 (a doorway) run through the whole house, so a number means one opening whichever
 * sheet it is read on. Floors with no rooms are left out, and so are removed walls, which aren't openings to order.
 */
export function houseSchedule(doc: HouseDocument): ScheduledFloor[] {
  const counts: Record<string, number> = {};
  return [...doc.layout.floors]
    .sort((a, b) => a.level - b.level)
    .map((floor) => {
      const onFloor = doc.rooms.filter((r) => r.floorLevel === floor.level);
      const rooms = onFloor.map((room) => {
        const box = boundsOf(room.geometry.corners);
        return {
          id: room.id,
          name: room.name,
          widthMm: Math.round(box.maxX - box.minX),
          lengthMm: Math.round(box.maxY - box.minY),
          areaMm2: area(room.geometry.corners),
          ceilingMm: room.geometry.ceilingHeightMm,
        };
      });
      const openings = onFloor.flatMap((room) =>
        room.geometry.openings
          .filter((o) => !isOpenWall(room.geometry, o))
          .map((o) => {
            const letter = TAG_LETTER[o.type] ?? 'O';
            counts[letter] = (counts[letter] ?? 0) + 1;
            return {
              tag: `${letter}${counts[letter]}`,
              roomId: room.id,
              openingId: o.id,
              roomName: room.name,
              name: openingName(o),
              widthMm: o.widthMm,
              heightMm: o.heightMm,
              sillMm: o.type === 'window' ? o.sillMm : null,
            };
          }),
      );
      return {
        level: floor.level,
        name: floor.name,
        rooms,
        openings,
        areaMm2: rooms.reduce((sum, r) => sum + r.areaMm2, 0),
      };
    })
    .filter((f) => f.rooms.length > 0);
}
