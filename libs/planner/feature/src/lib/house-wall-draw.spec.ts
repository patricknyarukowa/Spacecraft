import { buildGeometry, type HouseRoom } from '@spacecraft/planner/engine';
import { describe, expect, it } from 'vitest';
import { lineInRoom, roomForWall, snapWallPoint } from './house-wall-draw';

const room = (id: string, x: number, rotationDeg = 0): HouseRoom =>
  ({
    id,
    name: id,
    floorLevel: 0,
    x,
    y: 0,
    rotationDeg,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }),
  }) as unknown as HouseRoom;

const A = room('a', 0);
const B = room('b', 4000);

describe('walls drawn in a house', () => {
  it('belong to the room the line sets off into, also from a wall two rooms share', () => {
    expect(roomForWall([A, B], null, { x: 1000, y: 1000 })?.id).toBe('a');
    expect(roomForWall([A, B], { x: 4000, y: 1000 }, { x: 5000, y: 1000 })?.id).toBe('b');
    expect(roomForWall([A, B], { x: 4000, y: 1000 }, { x: 3000, y: 1000 })?.id).toBe('a');
    expect(roomForWall([A, B], null, { x: 1000, y: 9000 })).toBeNull();
  });

  it('may run from wall to wall but not out of the room', () => {
    expect(lineInRoom(A, { x: 0, y: 1000 }, { x: 4000, y: 1000 })).toBe(true);
    expect(lineInRoom(A, { x: 1000, y: 1000 }, { x: 4500, y: 1000 })).toBe(false);
  });

  it('snap to the room, in house coordinates', () => {
    expect(snapWallPoint([A, B], null, { x: 4030, y: 1004 }, 100)).toMatchObject({ x: 4000 });
    const end = snapWallPoint([A], { x: 1000, y: 1000 }, { x: 1020, y: 2000 }, 100);
    expect(end.x).toBeCloseTo(1000, 0);
  });
});
