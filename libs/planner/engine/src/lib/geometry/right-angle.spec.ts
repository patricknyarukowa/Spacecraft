import { describe, expect, it } from 'vitest';
import {
  type RightAngleShape,
  type ShapeProblem,
  addWallFeature,
  closeShape,
  lShapeWalls,
  rectangleWalls,
  rightAngleGeometry,
  rightAngleShapeOf,
  setRightAngleWallLength,
  shapeProblems,
  workedOutWalls,
} from './right-angle';
import { buildGeometry } from './shapes';
import { validateGeometry } from './validate';

const lengths = (shape: RightAngleShape) => shape.map((w) => w.lengthMm);
const headings = (shape: RightAngleShape) => shape.map((w) => w.heading);
const asShape = (result: RightAngleShape | ShapeProblem): RightAngleShape => {
  if (!Array.isArray(result)) throw new Error((result as ShapeProblem).message);
  return result;
};

describe('right-angled room shapes (ADR-120)', () => {
  it('builds the same rectangle and L-shape as the templates', () => {
    expect(rightAngleGeometry(rectangleWalls(4000, 3000)).corners).toEqual(
      buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }).corners,
    );
    expect(rightAngleGeometry(lShapeWalls(5000, 4000, 2000, 1500)).corners).toEqual(
      buildGeometry({ kind: 'l-shape', widthMm: 5000, depthMm: 4000, cutWidthMm: 2000, cutDepthMm: 1500 })
        .corners,
    );
  });

  it('works out the last wall across and the last wall up or down, so the shape always closes', () => {
    const rect = rectangleWalls(4000, 3000);
    expect(workedOutWalls(rect)).toEqual([2, 3]);
    const longer = setRightAngleWallLength(rect, 0, 4500);
    expect(lengths(longer)).toEqual([4500, 3000, 4500, 3000]);
    expect(setRightAngleWallLength(rect, 2, 1)).toBe(rect); // worked-out walls aren't typed
    expect(lengths(closeShape(lShapeWalls(5000, 4000, 2000, 1500)))).toEqual([
      5000, 2500, 2000, 1500, 3000, 4000,
    ]);
  });

  it('adds a box-out in the middle of a wall as five walls, and a recess going the other way', () => {
    const boxOut = asShape(
      addWallFeature(rectangleWalls(4000, 3000), 0, {
        kind: 'box-out',
        offsetMm: 1000,
        widthMm: 600,
        depthMm: 400,
      }),
    );
    expect(headings(boxOut)).toEqual([0, 1, 0, 3, 0, 1, 2, 3]);
    expect(lengths(boxOut)).toEqual([1000, 400, 600, 400, 2400, 3000, 4000, 3000]);
    expect(shapeProblems(boxOut)).toEqual([]);
    expect(validateGeometry(rightAngleGeometry(boxOut))).toEqual([]);

    const recess = asShape(
      addWallFeature(rectangleWalls(4000, 3000), 1, {
        kind: 'recess',
        offsetMm: 500,
        widthMm: 900,
        depthMm: 300,
      }),
    );
    expect(headings(recess)).toEqual([0, 1, 0, 1, 2, 1, 2, 3]);
    expect(lengths(recess)).toEqual([4000, 500, 300, 900, 300, 1600, 4000, 3000]);
  });

  it('merges a feature at a corner into the neighbouring wall (a boxed-in column in a corner)', () => {
    // A 600 x 500 column boxed in at the start corner of wall 1: wall 4 gets shorter, no zero-length walls.
    const column = asShape(
      addWallFeature(rectangleWalls(2500, 2000), 0, {
        kind: 'box-out',
        offsetMm: 0,
        widthMm: 600,
        depthMm: 500,
      }),
    );
    expect(column.every((w) => w.lengthMm >= 100)).toBe(true);
    expect(column).toHaveLength(6);
    expect(shapeProblems(column)).toEqual([]);
    const geometry = rightAngleGeometry(column);
    expect(validateGeometry(geometry)).toEqual([]);
    const xs = geometry.corners.map((c) => c.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(2500);

    // A recess reaching the end corner lengthens the next wall instead.
    const alcove = asShape(
      addWallFeature(rectangleWalls(3000, 2000), 0, {
        kind: 'recess',
        offsetMm: 2000,
        widthMm: 1000,
        depthMm: 400,
      }),
    );
    expect(alcove).toHaveLength(6);
    expect(shapeProblems(alcove)).toEqual([]);
  });

  it('explains features that do not fit and walls that would not meet', () => {
    expect(
      addWallFeature(rectangleWalls(2000, 2000), 0, {
        kind: 'recess',
        offsetMm: 1500,
        widthMm: 900,
        depthMm: 300,
      }),
    ).toMatchObject({ wallIndex: 0, message: expect.stringContaining("doesn't fit") });

    const tooLong = setRightAngleWallLength(lShapeWalls(5000, 4000, 2000, 1500), 2, 5200);
    const problems = shapeProblems(tooLong);
    expect(problems[0].wallIndex).toBe(4);
    expect(problems[0].message).toMatch(/Wall 5 would be -0\.20 m long.*walls 1 and 3/);

    const crossing = asShape(
      addWallFeature(rectangleWalls(3000, 2000), 0, {
        kind: 'box-out',
        offsetMm: 1000,
        widthMm: 500,
        depthMm: 2500,
      }),
    );
    expect(shapeProblems(crossing)[0].message).toMatch(/cross/);
  });

  it('reads an existing right-angled plan in either winding, and refuses a slanted one', () => {
    const plan = buildGeometry({
      kind: 'l-shape',
      widthMm: 5000,
      depthMm: 4000,
      cutWidthMm: 2000,
      cutDepthMm: 1500,
    });
    expect(lengths(rightAngleShapeOf(plan) ?? [])).toEqual([5000, 2500, 2000, 1500, 3000, 4000]);
    const reversed = [plan.corners[0], ...plan.corners.slice(1).reverse()];
    const clockwise = {
      ...plan,
      corners: reversed,
      walls: reversed.map((c, i) => ({
        ...plan.walls[i],
        from: c.id,
        to: reversed[(i + 1) % reversed.length].id,
      })),
    };
    expect(rightAngleShapeOf(clockwise)).not.toBeNull();
    const slanted = { ...plan, corners: plan.corners.map((c, i) => (i === 2 ? { ...c, x: c.x + 300 } : c)) };
    expect(rightAngleShapeOf(slanted)).toBeNull();
  });
});
