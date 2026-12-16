import type { GeometryOpening, RoomGeometry } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { geometryFromPoints, wallFrame } from './edit';
import { moveWall, roomSize, setRoomSize, tryMoveWall, trySetRoomSize, wallShifts } from './resize';
import { buildGeometry } from './shapes';
import { validateGeometry } from './validate';

const base = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });
const room = (points: [number, number][], openings: GeometryOpening[] = []): RoomGeometry => ({
  ...geometryFromPoints(
    points.map(([x, y]) => ({ x, y })),
    base,
  ),
  openings,
});
const corners = (g: RoomGeometry) => g.corners.map((c) => [c.x, c.y]);

// The owner's "Kitchen and Bedroom": a 5 x 4 m L with the north-east corner cut out (walls w1..w6).
const owners = room([
  [0, 0],
  [5000, 0],
  [5000, 2500],
  [3000, 2500],
  [3000, 4000],
  [0, 4000],
]);

describe('resizing a room (ADR-121)', () => {
  it('drags a wall of a rectangle out and in, keeping it square', () => {
    const rect = room([
      [0, 0],
      [4000, 0],
      [4000, 3000],
      [0, 3000],
    ]);
    // w2 is the east wall; out is +x.
    expect(corners(moveWall(rect, 'w2', 600))).toEqual([
      [0, 0],
      [4600, 0],
      [4600, 3000],
      [0, 3000],
    ]);
    expect(corners(moveWall(rect, 'w3', -500))).toEqual([
      [0, 0],
      [4000, 0],
      [4000, 2500],
      [0, 2500],
    ]);
  });

  it('keeps every right angle when a wall of an L moves', () => {
    const moved = moveWall(owners, 'w4', 1000); // the notch's west face moves east
    expect(corners(moved)).toEqual([
      [0, 0],
      [5000, 0],
      [5000, 2500],
      [4000, 2500],
      [4000, 4000],
      [0, 4000],
    ]);
    expect(validateGeometry(moved)).toEqual([]);
  });

  it('keeps a slanted neighbour slanted: the corner slides along it', () => {
    const slanted = room([
      [0, 0],
      [4000, 0],
      [3000, 3000],
      [0, 3000],
    ]);
    // w3 (north) moves out by 1000: c3 slides along w2's line (direction (-1, 3)) to y = 4000.
    expect(corners(moveWall(slanted, 'w3', 1000))).toEqual([
      [0, 0],
      [4000, 0],
      [2667, 4000],
      [0, 4000],
    ]);
  });

  it('refuses a wall moved so far that another wall would be under 100 mm or the walls cross', () => {
    expect(tryMoveWall(owners, 'w3', -2450)).toBeNull(); // w2 would be 50 mm long
    expect(tryMoveWall(owners, 'w2', -2500)).toBeNull(); // the notch's south face would turn round
    const rect = room([
      [0, 0],
      [4000, 0],
      [4000, 3000],
      [0, 3000],
    ]);
    // Past the south wall the room turns inside out: still a simple polygon, so only the direction rule catches it.
    expect(validateGeometry(moveWall(rect, 'w3', -3500))).toEqual([]);
    expect(tryMoveWall(rect, 'w3', -3500)).toBeNull();
    expect(tryMoveWall(owners, 'w2', 500)).not.toBeNull();
  });

  it('reads and sets the width and length, moving the east-most or north-most walls as a block', () => {
    expect(roomSize(owners)).toMatchObject({ widthMm: 5000, lengthMm: 4000 });
    const wider = setRoomSize(owners, 'width', 6200);
    expect(corners(wider)).toEqual([
      [0, 0],
      [6200, 0],
      [6200, 2500],
      [3000, 2500],
      [3000, 4000],
      [0, 4000],
    ]);
    const longer = setRoomSize(owners, 'length', 4600);
    expect(roomSize(longer)).toMatchObject({ widthMm: 5000, lengthMm: 4600 });
    expect(validateGeometry(longer)).toEqual([]);
    expect(trySetRoomSize(owners, 'width', 3050)).toBeNull(); // the east arm would be 50 mm wide
    expect(setRoomSize(owners, 'width', 5000)).toBe(owners);
  });

  it('keeps doors and windows where they were in the room', () => {
    const withOpenings = room(
      [
        [0, 0],
        [4000, 0],
        [4000, 3000],
        [0, 3000],
      ],
      [
        // A window on the moving east wall, and doors on the walls that stretch.
        {
          id: 'o1',
          wallId: 'w2',
          type: 'window',
          offsetMm: 1000,
          widthMm: 1200,
          heightMm: 1200,
          sillMm: 900,
        },
        {
          id: 'o2',
          wallId: 'w1',
          type: 'door',
          offsetMm: 400,
          widthMm: 820,
          heightMm: 2040,
          sillMm: 0,
          door: { hinge: 'left', swing: 'in' },
        },
        {
          id: 'o3',
          wallId: 'w3',
          type: 'door',
          offsetMm: 500,
          widthMm: 820,
          heightMm: 2040,
          sillMm: 0,
          door: { hinge: 'right', swing: 'in' },
          style: 'double',
        },
      ],
    );
    const moved = moveWall(withOpenings, 'w2', 1000);
    const byId = new Map(moved.openings.map((o) => [o.id, o]));
    expect(byId.get('o1')?.offsetMm).toBe(1000); // same distance up the east wall
    expect(byId.get('o2')?.offsetMm).toBe(400); // south wall: measured from the unmoved west end
    // North wall runs east to west, so its start moved 1000 east: the door keeps its place, 1500 from the new start.
    expect(byId.get('o3')).toMatchObject({ offsetMm: 1500, style: 'double' });
    expect(validateGeometry(moved)).toEqual([]);
  });

  it('shrinks an opening that no longer fits a shortened wall', () => {
    const narrow = room(
      [
        [0, 0],
        [4000, 0],
        [4000, 3000],
        [0, 3000],
      ],
      [{ id: 'o1', wallId: 'w1', type: 'window', offsetMm: 0, widthMm: 4000, heightMm: 1000, sillMm: 900 }],
    );
    const moved = moveWall(narrow, 'w2', -1500);
    expect(moved.openings[0]).toMatchObject({ offsetMm: 0, widthMm: 2500 });
    expect(wallFrame(moved, 'w1')?.length).toBe(2500);
  });

  it('reports how far each wall moved straight out', () => {
    const shifts = wallShifts(owners, moveWall(owners, 'w2', 700));
    expect([...shifts]).toEqual([['w2', 700]]);
    expect([...wallShifts(owners, setRoomSize(owners, 'length', 4300))]).toEqual([['w5', 300]]);
  });
});
