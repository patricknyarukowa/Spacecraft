import { describe, expect, it } from 'vitest';
import {
  addOpening,
  removeCorner,
  removeOpening,
  setCeilingHeight,
  setWallLength,
  splitWall,
  updateOpening,
} from './edit';
import { isOpenWall, openWall, openWallOf } from './open-wall';
import { tryMoveWall, trySetRoomSize } from './resize';
import { buildGeometry } from './shapes';
import { validateGeometry } from './validate';

const room = () => buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('nothing there');
  return value;
}

describe("removing a room's own wall", () => {
  it('opens the whole wall, taking its doors and windows with it, and stays a room the server accepts', () => {
    const withDoor = must(addOpening(room(), 'w1', 'door')).geometry;
    const both = must(addOpening(withDoor, 'w2', 'window')).geometry;
    const next = must(openWall(both, 'w1'));
    expect(next.geometry.corners).toEqual(both.corners);
    expect(next.geometry.walls).toEqual(both.walls);
    const openings = next.geometry.openings;
    expect(openings.map((o) => [o.wallId, o.type])).toEqual([
      ['w2', 'window'],
      ['w1', 'passage'],
    ]);
    expect(openings[1]).toMatchObject({ offsetMm: 0, widthMm: 4000, heightMm: 2500, sillMm: 0 });
    expect(isOpenWall(next.geometry, openings[1])).toBe(true);
    expect(isOpenWall(next.geometry, openings[0])).toBe(false);
    expect(openWallOf(next.geometry, 'w1')?.id).toBe(next.openingId);
    expect(openWallOf(next.geometry, 'w2')).toBeNull();
    expect(validateGeometry(next.geometry)).toEqual([]);
  });

  it('is put back by removing the opening, and does nothing twice or to a wall that is not there', () => {
    const open = must(openWall(room(), 'w1'));
    expect(removeOpening(open.geometry, open.openingId)).toEqual(room());
    expect(openWall(open.geometry, 'w1')).toBeNull();
    expect(openWall(room(), 'gone')).toBeNull();
  });

  it('keeps the wall open to its ends and the ceiling when the room changes size', () => {
    const { geometry } = must(openWall(room(), 'w1'));
    for (const changed of [
      must(trySetRoomSize(geometry, 'width', 5000)),
      must(trySetRoomSize(geometry, 'width', 3000)),
      must(tryMoveWall(geometry, 'w4', 500)),
      setCeilingHeight(geometry, 2300),
      setCeilingHeight(geometry, 2900),
      setWallLength(geometry, 'w1', 4600),
    ]) {
      expect(validateGeometry(changed)).toEqual([]);
      expect(openWallOf(changed, 'w1')).not.toBeNull();
    }
  });

  it('split, stays open in both parts, so one can be put back', () => {
    const { geometry } = must(openWall(room(), 'w1'));
    const split = must(splitWall(geometry, 'w1', 1500));
    expect(validateGeometry(split.geometry)).toEqual([]);
    expect(openWallOf(split.geometry, 'w1')?.widthMm).toBe(1500);
    expect(openWallOf(split.geometry, split.wallId)?.widthMm).toBe(2500);
    // Joined up again, it is one removed wall, not two doorways.
    const joined = must(removeCorner(split.geometry, split.cornerId));
    expect(joined.openings).toHaveLength(1);
    expect(openWallOf(joined, 'w1')?.widthMm).toBe(4000);
  });

  it('leaves an ordinary wide doorway alone', () => {
    const { geometry, openingId } = must(addOpening(room(), 'w1', 'passage'));
    const wide = updateOpening(geometry, openingId, { offsetMm: 0, widthMm: 4000 });
    expect(isOpenWall(wide, wide.openings[0])).toBe(false);
    expect(must(trySetRoomSize(wide, 'width', 5000)).openings[0].widthMm).toBe(4000);
  });
});
