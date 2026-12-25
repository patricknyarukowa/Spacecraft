import type { GeometryOpening } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { openWall, openWallOf } from '../geometry/open-wall';
import { buildGeometry } from '../geometry/shapes';
import { emptyScene } from '../scene/limits';
import { type HouseDocument, openHouseWall } from './document';
import { borrowedOpenings, openStretchesOf, wallPieces } from './join';
import { stepTo, walkMap } from './walk';
import { DEFAULT_HOUSE_FINISHES, EMPTY_GARDEN, type HouseRoom } from './types';

// Walls w1 south, w2 east, w3 north, w4 west; 100 mm thick, so b at x 4100 shares a's east wall.
const room = (id: string, x: number, d: number, openings: GeometryOpening[] = []): HouseRoom => ({
  id,
  name: id,
  floorLevel: 0,
  x,
  y: 0,
  rotationDeg: 0,
  geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: d }, 2500, openings),
});
const door = (id: string, wallId: string, offsetMm: number): GeometryOpening => ({
  id,
  wallId,
  type: 'door',
  offsetMm,
  widthMm: 800,
  heightMm: 2000,
  sillMm: 0,
  door: { hinge: 'left', swing: 'in' },
});
const doc = (rooms: HouseRoom[]): HouseDocument => ({
  rooms,
  layout: {
    schemaVersion: 1,
    floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
    stairs: [],
    roofs: [],
  },
  finishes: DEFAULT_HOUSE_FINISHES,
  scenes: Object.fromEntries(rooms.map((r) => [r.id, emptyScene()])),
  garden: EMPTY_GARDEN,
});
const opened = (d: HouseDocument, roomId: string, wallId: string): HouseDocument => {
  const edit = openHouseWall(d, roomId, wallId);
  if (!edit.ok) throw new Error(edit.reason);
  return edit.doc;
};

describe('removing a wall in the house', () => {
  it("opens a shared wall whole, with the neighbour's door on it gone too, and leaves the rest", () => {
    // b's door is on the shared wall; its other one is on its far wall.
    const before = doc([
      room('a', 0, 3000),
      room('b', 4100, 3000, [door('o1', 'w4', 1000), door('o2', 'w2', 500)]),
    ]);
    const next = opened(before, 'a', 'w2');
    expect(openWallOf(next.rooms[0].geometry, 'w2')).not.toBeNull();
    expect(next.rooms[1].geometry.openings.map((o) => o.id)).toEqual(['o2']);
    const shared = wallPieces(next.rooms).find((p) => p.kind === 'shared');
    expect(shared?.open).toMatchObject({ roomId: 'a' });
    expect(shared?.openings).toEqual([]);
    expect(wallPieces(next.rooms).filter((p) => p.open)).toHaveLength(1);
  });

  it('opens only the stretch the two rooms share on the longer neighbour, whichever room it was removed from', () => {
    const before = doc([room('a', 0, 5000), room('b', 4100, 3000)]);
    const next = opened(before, 'b', 'w4');
    const pieces = wallPieces(next.rooms).filter((p) => p.roomId === 'a' && p.wallId === 'w2');
    expect(pieces.map((p) => [p.kind, Math.round(p.to - p.from), !!p.open])).toEqual([
      ['shared', 3000, true],
      ['outside', 2000, false],
    ]);
    expect(openStretchesOf(next.rooms).get('a')?.get('w2')).toEqual([{ from: 0, to: 3000 }]);
    // The stretch is not lent as a doorway as well.
    expect(borrowedOpenings(next.rooms)).toEqual([]);

    // Removed from the long side, the whole of that wall goes: shared stretch and outside stretch.
    const long = opened(before, 'a', 'w2');
    expect(wallPieces(long.rooms).filter((p) => p.open)).toHaveLength(2);
  });

  it('is walked through anywhere along it, and not through the wall that is there', () => {
    const before = doc([room('a', 0, 3000), room('b', 4100, 3000)]);
    const reaches = (d: HouseDocument, y: number): boolean => {
      const map = walkMap(d);
      let at = { x: 3000, y };
      while (at.x < 5000) {
        const next = { x: at.x + 50, y };
        if (!stepTo(map, at, next, 0)) return false;
        at = next;
      }
      return true;
    };
    const next = opened(before, 'a', 'w2');
    for (const y of [400, 1500, 2600]) {
      expect(reaches(before, y)).toBe(false);
      expect(reaches(next, y)).toBe(true);
    }
  });

  it("keeps a neighbour's own removed wall, and refuses a wall that is already open or not there", () => {
    const neighbour = room('b', 4100, 3000);
    const b = { ...neighbour, geometry: openWall(neighbour.geometry, 'w4')?.geometry ?? neighbour.geometry };
    const next = opened(doc([room('a', 0, 5000), b]), 'a', 'w2');
    expect(openWallOf(next.rooms[1].geometry, 'w4')).not.toBeNull();
    expect(openHouseWall(next, 'a', 'w2').ok).toBe(false);
    expect(openHouseWall(next, 'gone', 'w2').ok).toBe(false);
  });
});
