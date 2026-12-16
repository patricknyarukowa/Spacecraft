import type { RoomGeometry } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { canRedo, canUndo, createHistory, record, redo, seal, undo } from '../history';
import {
  addOpening,
  freeSpans,
  geometryFromPoints,
  moveCorner,
  moveOpening,
  nextId,
  removeCorner,
  removedWallIds,
  resizeOpening,
  setWallLength,
  setWallThickness,
  splitWall,
  translate,
  updateOpening,
  wallFrame,
  wallFrames,
  withFreshIds,
} from './edit';
import { area } from './math';
import { buildGeometry } from './shapes';
import { neighbourCorners, snapAngle, snapPoint, snapToGrid } from './snap';
import { normaliseCounterClockwise, validateGeometry } from './validate';

/** Narrows away null in tests (a failing expectation reads better than a lint suppression). */
function must<T>(value: T | null | undefined): T {
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  return value as T;
}

const room = () => buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

describe('wall frames', () => {
  it('point walls outward for either winding', () => {
    const ccw = room();
    const south = wallFrame(ccw, 'w1');
    expect(south).toMatchObject({ length: 4000, ux: 1, uy: 0 });
    expect(south?.ny).toBe(-1); // The south wall's thickness goes south, out of the room.

    const cw = { ...ccw, corners: [...ccw.corners].reverse() };
    const frames = wallFrames({
      ...cw,
      walls: cw.corners.map((c, i) => ({ ...ccw.walls[i], from: c.id, to: cw.corners[(i + 1) % 4].id })),
    });
    const southCw = frames.find((f) => f.from.y === 0 && f.to.y === 0);
    expect(southCw?.ny).toBe(-1);
  });
});

describe('editing operations', () => {
  it('set a wall length by moving its end corner, keeping its direction', () => {
    const edited = setWallLength(room(), 'w1', 3620);

    expect(edited.corners.find((c) => c.id === 'c2')).toMatchObject({ x: 3620, y: 0 });
    expect(wallFrame(edited, 'w1')?.length).toBe(3620);
    expect(validateGeometry(edited)).toEqual([]);
  });

  it('never mutate their input', () => {
    const original = room();
    const snapshot = structuredClone(original);

    moveCorner(original, 'c1', { x: 10, y: 10 });
    setWallLength(original, 'w2', 1000);
    splitWall(original, 'w1');
    removeCorner(original, 'c1');
    translate(original, 5, 5);

    expect(original).toEqual(snapshot);
  });

  it('round and clamp moved corners to the coordinate limit', () => {
    const moved = moveCorner(room(), 'c3', { x: 250_000.4, y: 1234.6 });

    expect(moved.corners.find((c) => c.id === 'c3')).toMatchObject({ x: 100_000, y: 1235 });
  });

  it('split a wall, keeping its id on the first half and moving later openings across', () => {
    const withWindows = {
      ...room(),
      openings: [
        { id: 'o1', wallId: 'w1', type: 'window', offsetMm: 200, widthMm: 1000, heightMm: 1000, sillMm: 900 },
        {
          id: 'o2',
          wallId: 'w1',
          type: 'window',
          offsetMm: 2800,
          widthMm: 1000,
          heightMm: 1000,
          sillMm: 900,
        },
      ],
    };

    const result = splitWall(withWindows, 'w1');

    expect(result).not.toBeNull();
    const { geometry, cornerId, wallId } = result as NonNullable<typeof result>;
    expect(cornerId).toBe('c5');
    expect(wallId).toBe('w5');
    expect(geometry.corners.map((c) => c.id)).toEqual(['c1', 'c5', 'c2', 'c3', 'c4']);
    expect(geometry.walls.slice(0, 2)).toEqual([
      { id: 'w1', from: 'c1', to: 'c5', thicknessMm: 100 },
      { id: 'w5', from: 'c5', to: 'c2', thicknessMm: 100 },
    ]);
    expect(geometry.openings).toMatchObject([
      { id: 'o1', wallId: 'w1', offsetMm: 200 },
      { id: 'o2', wallId: 'w5', offsetMm: 800 },
    ]);
    expect(validateGeometry(geometry)).toEqual([]);
  });

  it('refuse to split a wall into pieces shorter than the minimum', () => {
    expect(splitWall(room(), 'w1', 50)).toBeNull();
    expect(splitWall(room(), 'w9')).toBeNull();
  });

  it('remove a corner by joining its walls and re-measuring openings', () => {
    const split = must(splitWall(room(), 'w1')).geometry;
    const withDoor = must(addOpening(split, 'w5', 'door')).geometry;

    const joined = removeCorner(withDoor, 'c5');

    expect(joined?.corners.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(joined?.walls[0]).toEqual({ id: 'w1', from: 'c1', to: 'c2', thicknessMm: 100 });
    expect(joined?.openings[0]).toMatchObject({ wallId: 'w1', offsetMm: 2000 + (2000 - 820) / 2 });
    expect(validateGeometry(must(joined))).toEqual([]);
  });

  it('keep at least three corners', () => {
    const triangle = geometryFromPoints(
      [
        { x: 0, y: 0 },
        { x: 3000, y: 0 },
        { x: 0, y: 3000 },
      ],
      room(),
    );
    expect(removeCorner(triangle, 'c1')).toBeNull();
  });

  it('add openings in the widest free stretch, sized to fit', () => {
    let geometry = room();
    const door = addOpening(geometry, 'w1', 'door');
    expect(door?.geometry.openings[0]).toEqual({
      id: 'o1',
      wallId: 'w1',
      type: 'door',
      offsetMm: 1590,
      widthMm: 820,
      heightMm: 2040,
      sillMm: 0,
      door: { hinge: 'left', swing: 'in' },
    });
    geometry = must(door).geometry;
    const window = addOpening(geometry, 'w1', 'window');
    expect(window?.geometry.openings[1]).toMatchObject({
      id: 'o2',
      offsetMm: 195,
      widthMm: 1200,
      sillMm: 900,
    });
    expect(validateGeometry(must(window).geometry)).toEqual([]);

    expect(freeSpans(must(window).geometry, 'w1')).toEqual([
      { start: 0, end: 195 },
      { start: 1395, end: 1590 },
      { start: 2410, end: 4000 },
    ]);
  });

  it('fit a window under a low ceiling and refuse when a wall is full', () => {
    const low = { ...room(), ceilingHeightMm: 1800 };
    const window = addOpening(low, 'w2', 'window')?.geometry.openings[0];
    expect(window).toMatchObject({ sillMm: 900, heightMm: 900 });

    const full = {
      ...room(),
      openings: [
        { id: 'o1', wallId: 'w2', type: 'passage', offsetMm: 0, widthMm: 3000, heightMm: 2100, sillMm: 0 },
      ],
    };
    expect(addOpening(full, 'w2', 'door')).toBeNull();
  });

  it('slide openings along their wall without leaving it', () => {
    const geometry = must(addOpening(room(), 'w1', 'door')).geometry;

    expect(moveOpening(geometry, 'o1', -500).openings[0].offsetMm).toBe(0);
    expect(moveOpening(geometry, 'o1', 9999).openings[0].offsetMm).toBe(4000 - 820);
    expect(updateOpening(geometry, 'o1', { widthMm: 900.6 }).openings[0].widthMm).toBe(901);
  });

  it('add styled openings at the width of their style (ADR-122)', () => {
    const double = must(addOpening(room(), 'w1', 'door', 'double')).geometry.openings[0];
    expect(double).toMatchObject({ style: 'double', widthMm: 1400, door: { hinge: 'left', swing: 'in' } });
    expect(must(addOpening(room(), 'w1', 'door', 'sliding')).geometry.openings[0]).toMatchObject({
      style: 'sliding',
      widthMm: 820,
    });
    expect(must(addOpening(room(), 'w1', 'window', 'sliding')).geometry.openings[0]).toMatchObject({
      style: 'sliding',
      widthMm: 1500,
    });
    expect(must(addOpening(room(), 'w1', 'window', 'fixed')).geometry.openings[0]).toMatchObject({
      style: 'fixed',
      widthMm: 1200,
    });
    const onW2 = must(addOpening(room(), 'w2', 'door', 'double')).geometry;
    expect(validateGeometry(onW2)).toEqual([]);
    expect(updateOpening(onW2, 'o1', { style: 'sliding' }).openings[0]?.style).toBe('sliding');
    expect(
      must(addOpening(room(), 'w2', 'passage', 'double' as never)).geometry.openings[0]?.style,
    ).toBeUndefined();
  });

  it('resize an opening by one end, short of the wall ends and its neighbours', () => {
    const geometry: RoomGeometry = {
      ...room(),
      openings: [
        { id: 'o1', wallId: 'w1', type: 'window', offsetMm: 500, widthMm: 1000, heightMm: 1200, sillMm: 900 },
        {
          id: 'o2',
          wallId: 'w1',
          type: 'window',
          offsetMm: 2500,
          widthMm: 1000,
          heightMm: 1200,
          sillMm: 900,
        },
      ],
    };
    const o1 = (g: RoomGeometry) => g.openings[0];

    expect(o1(resizeOpening(geometry, 'o1', 'start', 300))).toMatchObject({ offsetMm: 300, widthMm: 1200 });
    expect(o1(resizeOpening(geometry, 'o1', 'start', -400))).toMatchObject({ offsetMm: 0, widthMm: 1500 });
    expect(o1(resizeOpening(geometry, 'o1', 'start', 1480))).toMatchObject({ offsetMm: 1400, widthMm: 100 });
    expect(o1(resizeOpening(geometry, 'o1', 'end', 1800.4))).toMatchObject({ offsetMm: 500, widthMm: 1300 });
    // Stops at o2, and at the corner.
    expect(o1(resizeOpening(geometry, 'o1', 'end', 3000))).toMatchObject({ widthMm: 2000 });
    expect(resizeOpening(geometry, 'o2', 'end', 9000).openings[1]).toMatchObject({ widthMm: 1500 });
    expect(validateGeometry(resizeOpening(geometry, 'o1', 'end', 3000))).toEqual([]);
  });

  it('number new elements with the smallest free id', () => {
    expect(nextId(room(), 'c')).toBe('c5');
    expect(nextId(room(), 'o')).toBe('o1');
  });

  it('set wall thickness for one wall or all of them', () => {
    expect(setWallThickness(room(), 'w2', 230).walls.map((w) => w.thicknessMm)).toEqual([100, 230, 100, 100]);
    expect(setWallThickness(room(), null, 150).walls.every((w) => w.thicknessMm === 150)).toBe(true);
  });

  it('build a new outline from drawn points and report the walls it drops', () => {
    const drawn = geometryFromPoints(
      [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
        { x: 5000, y: 4000 },
      ],
      setWallThickness(room(), null, 150),
    );

    expect(drawn.walls.map((w) => w.thicknessMm)).toEqual([150, 150, 150]);
    expect(drawn.ceilingHeightMm).toBe(2500);
    expect(area(drawn.corners)).toBe(10_000_000);
    expect(removedWallIds(room(), drawn)).toEqual(['w4']);
    expect(validateGeometry(normaliseCounterClockwise(drawn))).toEqual([]);
  });
});

describe('snapping', () => {
  it('aligns with a neighbour before falling back to the grid', () => {
    const result = snapPoint({ x: 3970, y: 1234 }, [{ x: 4000, y: 0 }], { gridMm: 100, toleranceMm: 50 });

    expect(result.point).toEqual({ x: 4000, y: 1200 });
    expect(result.guides).toEqual([{ kind: 'vertical', from: { x: 4000, y: 0 }, to: { x: 4000, y: 1200 } }]);
  });

  it('snaps to 45 degree angles from a neighbour', () => {
    const result = snapPoint({ x: 1010, y: 980 }, [{ x: 0, y: 0 }], {
      gridMm: 100,
      toleranceMm: 40,
      angleStepDeg: 45,
    });

    expect(result.guides[0].kind).toBe('angle');
    expect(result.point.x).toBe(result.point.y);
  });

  it('rounds to the grid and rotates to angle steps', () => {
    expect(snapToGrid(149, 100)).toBe(100);
    expect(snapToGrid(151.4, 0)).toBe(151);
    const p = snapAngle({ x: 0, y: 0 }, { x: 1000, y: 100 }, 90);
    expect(p.x).toBeCloseTo(Math.hypot(1000, 100));
    expect(p.y).toBeCloseTo(0);
  });

  it('finds the corners either side of a corner', () => {
    expect(neighbourCorners(room(), 'c1').map((c) => c.id)).toEqual(['c4', 'c2']);
  });
});

describe('history', () => {
  it('undoes and redoes snapshots, merging a gesture into one step', () => {
    let h = createHistory('a');
    h = record(h, 'b');
    h = record(h, 'c1', 'drag');
    h = record(h, 'c2', 'drag');
    h = record(h, 'c3', 'drag');
    h = seal(h);
    h = record(h, 'd', 'drag');

    expect(h.past).toEqual(['a', 'b', 'c3']);
    h = undo(undo(h));
    expect(h.present).toBe('b');
    expect(canRedo(h)).toBe(true);
    h = redo(h);
    expect(h.present).toBe('c3');
    h = record(h, 'e');
    expect(canRedo(h)).toBe(false);
    expect(canUndo(createHistory(1))).toBe(false);
  });

  it('caps the number of undo steps and ignores no-op records', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 150; i++) {
      h = record(h, i);
    }
    expect(h.past.length).toBe(100);
    expect(h.past[0]).toBe(50);
    expect(record(h, h.present)).toBe(h);
  });
});

describe('withFreshIds', () => {
  it('renumbers past every id the previous plan used and keeps references intact', () => {
    const previous = buildGeometry({ kind: 'rectangle', widthMm: 3000, depthMm: 4000 });
    const template = must(
      addOpening(buildGeometry({ kind: 'rectangle', widthMm: 5000, depthMm: 5000 }), 'w2', 'door'),
    );
    const fresh = withFreshIds(template.geometry, previous);
    expect(fresh.corners.map((c) => c.id)).toEqual(['c5', 'c6', 'c7', 'c8']);
    expect(fresh.walls.map((w) => [w.id, w.from, w.to])).toEqual([
      ['w5', 'c5', 'c6'],
      ['w6', 'c6', 'c7'],
      ['w7', 'c7', 'c8'],
      ['w8', 'c8', 'c5'],
    ]);
    expect(fresh.openings.map((o) => [o.id, o.wallId])).toEqual([['o1', 'w6']]);
    expect(validateGeometry(fresh)).toEqual([]);
    expect(removedWallIds(previous, fresh)).toEqual(['w1', 'w2', 'w3', 'w4']);
  });
});
