import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { openWall } from '../geometry/open-wall';
import { buildGeometry } from '../geometry/shapes';
import { layoutWarnings, snapToWalls } from './layout';
import { emptyScene } from './limits';

// 4 x 3 m: w1 south, w2 east (x 4000), w3 north, w4 west.
const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);
const opened = openWall(room, 'w2')?.geometry ?? room;
const item = (x: number, y: number): SceneItem => ({
  id: 'i1',
  catalogueItemId: 'c',
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 1000, d: 600, h: 800 },
  locked: false,
});
const scene = (x: number, y: number): SceneDocument => ({ ...emptyScene(), items: [item(x, y)] });

describe('furniture at a wall that was removed', () => {
  it('is not taken hold of by it, from either side, and still is by the walls that stand', () => {
    for (const x of [3460, 3600]) {
      expect(snapToWalls({ x, y: 1500 }, 0, 1000, 600, room)?.wallIds).toEqual(['w2']);
      expect(snapToWalls({ x, y: 1500 }, 0, 1000, 600, opened)).toBeNull();
    }
    expect(snapToWalls({ x: 3460, y: 330 }, 0, 1000, 600, opened)?.wallIds).toEqual(['w1']);
  });

  it('is not taken hold of where the neighbour removed the wall, only beside it', () => {
    const open = new Map([['w2', [{ from: 0, to: 2000 }]]]);
    expect(snapToWalls({ x: 3460, y: 1000 }, 0, 1000, 600, room, 150, 150, open)).toBeNull();
    expect(snapToWalls({ x: 3460, y: 2400 }, 0, 1000, 600, room, 150, 150, open)?.wallIds).toEqual(['w2']);
  });

  it('may stand across the line, but not through a wall that stands', () => {
    expect(layoutWarnings(scene(3800, 1500), room)).toHaveLength(1);
    expect(layoutWarnings(scene(3800, 1500), opened)).toEqual([]);
    const open = new Map([['w2', [{ from: 0, to: 2000 }]]]);
    expect(layoutWarnings(scene(3800, 1000), room, open)).toEqual([]);
    expect(layoutWarnings(scene(3800, 1900), room, open)).toHaveLength(1);
    // Through the south wall, near the open side; and wholly outside.
    expect(layoutWarnings(scene(3800, 200), opened)).toHaveLength(1);
    expect(layoutWarnings(scene(4600, 1500), opened)).toHaveLength(1);
  });

  it('reads the open stretch from the right end when the outline is stored clockwise', () => {
    const clockwise = {
      ...room,
      walls: [...room.walls].reverse().map((w) => ({ ...w, from: w.to, to: w.from })),
    };
    // Now measured from the north end of the east wall.
    const open = new Map([['w2', [{ from: 0, to: 1000 }]]]);
    expect(layoutWarnings(scene(3800, 2500), clockwise, open)).toEqual([]);
    expect(layoutWarnings(scene(3800, 500), clockwise, open)).toHaveLength(1);
  });
});
