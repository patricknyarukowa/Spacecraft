import type { SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import { emptyScene } from './limits';
import {
  footprint,
  footprintsOverlap,
  freeSpot,
  insideRoom,
  layoutWarnings,
  roomCentre,
  roomPolygon,
  roomWalls,
  snapToWalls,
  WALL_DRAG_SNAP_MM,
  itemClearances,
  wallClearances,
  warnedItemIds,
} from './layout';

// 4 m x 3 m: w1 runs along the south wall (y = 0), w2 east, w3 north, w4 west.
const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });
// 6 m x 5 m with the north-east 3 m x 2 m cut away.
const lShape = buildGeometry({
  kind: 'l-shape',
  widthMm: 6000,
  depthMm: 5000,
  cutWidthMm: 3000,
  cutDepthMm: 2000,
});

function item(
  id: string,
  x: number,
  y: number,
  w = 1000,
  d = 500,
  h = 800,
  rotationDeg = 0,
  elevationMm = 0,
): SceneItem {
  return {
    id,
    catalogueItemId: 'c',
    variant: null,
    position: { x, y, elevationMm },
    rotationDeg,
    dimensionsMm: { w, d, h },
    locked: false,
  };
}

describe('room outline', () => {
  it('orders walls counter-clockwise with outward normals, whatever the stored winding', () => {
    const reversed = { ...room, walls: room.walls.map((w) => ({ ...w, from: w.to, to: w.from })).reverse() };

    for (const geometry of [room, reversed]) {
      const south = roomWalls(geometry).find((w) => w.id === 'w1');
      expect(south?.outward.x).toBeCloseTo(0);
      expect(south?.outward.y).toBeCloseTo(-1);
    }
    expect(roomPolygon(room)).toHaveLength(4);
  });

  it('drops new items in the middle of the room, or inside an L', () => {
    expect(roomCentre(room)).toEqual({ x: 2000, y: 1500 });
    const centre = roomCentre(lShape);
    expect(insideRoom(footprint(centre, 0, 10, 10), roomPolygon(lShape))).toBe(true);
  });
});

describe('layout warnings', () => {
  it('flags items outside the walls, including across the notch of an L', () => {
    const scene = {
      ...emptyScene(),
      items: [item('i1', 500, 250), item('i2', 3900, 1500), item('i3', 4000, 3000, 3000, 400)],
    };
    const lScene = { ...emptyScene(), items: [item('i4', 4500, 2900, 400, 400), item('i5', 1500, 4000)] };

    expect(layoutWarnings(scene, room)).toEqual([
      { kind: 'outside', itemId: 'i2' },
      { kind: 'outside', itemId: 'i3' },
    ]);
    expect(layoutWarnings(lScene, lShape)).toEqual([{ kind: 'outside', itemId: 'i4' }]);
  });

  it('flags overlapping items, but not touching ones, stacked ones or rugs underneath', () => {
    const scene = {
      ...emptyScene(),
      items: [
        item('a', 1000, 1000),
        item('b', 1000, 1300), // overlaps a
        item('c', 2000, 1000), // touches a's right side exactly
        item('cab', 1000, 1000, 1000, 500, 700, 0, 1450), // wall cabinet above a
        item('rug', 1200, 1200, 2000, 1400, 10), // under everything
      ],
    };

    const warnings = layoutWarnings(scene, room);

    expect(warnings).toEqual([{ kind: 'overlap', itemIds: ['a', 'b'] }]);
    expect(warnedItemIds(warnings)).toEqual(new Set(['a', 'b']));
  });

  it('uses rotated footprints, not bounding boxes', () => {
    const diamond = footprint({ x: 0, y: 0 }, 45, 1000, 1000);
    // Inside the diamond's bounding box but past its edge.
    expect(footprintsOverlap(diamond, footprint({ x: 650, y: 650 }, 0, 200, 200))).toBe(false);
    expect(footprintsOverlap(diamond, footprint({ x: 300, y: 300 }, 0, 200, 200))).toBe(true);
  });
});

describe('snapping against walls', () => {
  it('pushes the back of an item flush against a nearby wall and squares it up', () => {
    // A sofa turned 184 degrees, its back 100 mm from the south wall.
    const snap = snapToWalls({ x: 2000, y: 550 }, 184, 1800, 900, room);

    expect(snap).toEqual({ position: { x: 2000, y: 450 }, rotationDeg: 180, wallIds: ['w1'] });
  });

  it('snaps a side against a wall, and settles into a corner', () => {
    const snap = snapToWalls({ x: 3600, y: 2650 }, 0, 600, 600, room);

    expect(snap?.position).toEqual({ x: 3700, y: 2700 });
    expect(snap?.wallIds).toHaveLength(2);
  });

  it('pulls an item back in that went slightly through a wall', () => {
    expect(snapToWalls({ x: 2000, y: 2600 }, 0, 1000, 1000, room)?.position).toEqual({ x: 2000, y: 2500 });
  });

  it('can hold less from inside the room than from the far side of a wall (dragging)', () => {
    const dragged = (y: number) => snapToWalls({ x: 2000, y }, 0, 1000, 500, room, 150, WALL_DRAG_SNAP_MM);
    // 100 mm clear of the north wall: follows the pointer. 50 mm clear: flush.
    expect(dragged(2650)).toBeNull();
    expect(dragged(2700)?.position.y).toBe(2750);
    // Pushed into the wall it still comes back.
    expect(dragged(2880)?.position.y).toBe(2750);
  });

  it('leaves items alone that are far from walls or at an angle to them', () => {
    expect(snapToWalls({ x: 2000, y: 1500 }, 0, 1000, 500, room)).toBeNull();
    expect(snapToWalls({ x: 2000, y: 300 }, 30, 1000, 500, room)).toBeNull();
  });
});

describe('wall clearances', () => {
  it('measures straight out from each face', () => {
    expect(wallClearances(item('i1', 1000, 1000, 1000, 500), room)).toEqual({
      back: 1750,
      front: 750,
      right: 2500,
      left: 500,
    });
  });

  it('follows the item when it is turned', () => {
    // Turned 90 degrees, the item's back faces west.
    expect(wallClearances(item('i1', 1000, 1000, 1000, 500, 800, 90), room)).toMatchObject({
      back: 750,
      front: 2750,
    });
  });
});

describe('gaps to other furniture', () => {
  it('measures from each face to the nearest item straight ahead', () => {
    const sofa = item('s', 1000, 1000, 1000, 500);
    const scene = {
      ...emptyScene(),
      items: [
        sofa,
        item('t', 1000, 2000, 600, 400), // north: the table's front edge is at y = 1800
        item('c', 2500, 1000, 500, 500), // east: the chair's west edge is at x = 2250
        item('r', 1000, 500, 2000, 1000, 10), // a rug under it all: not in the way
        item('w', 100, 1000, 200, 200, 300, 0, 1500), // a shelf above, to the west: not in the way
      ],
    };

    expect(itemClearances(sofa, scene)).toEqual({ back: 550, front: null, right: 750, left: null });
  });
});

describe('free spot for a new item', () => {
  const size = (w: number, d: number, h = 800, elevationMm = 0) => ({
    rotationDeg: 0,
    dimensionsMm: { w, d, h },
    elevationMm,
  });
  const scene = (...items: SceneItem[]) => ({ ...emptyScene(), items });
  const centre = { x: 2000, y: 1500 };

  it('uses the preferred point when it is free', () => {
    expect(freeSpot(scene(), room, size(1000, 500), centre)).toEqual(centre);
  });

  it('moves to the nearest spot that does not overlap, inside the walls', () => {
    const taken = scene(item('bed', 2000, 1500, 1600, 2000));
    const spot = freeSpot(taken, room, size(1000, 500), centre);
    const placed = { ...item('new', spot.x, spot.y), dimensionsMm: { w: 1000, d: 500, h: 800 } };
    expect(spot).not.toEqual(centre);
    expect(layoutWarnings(scene(taken.items[0], placed), room)).toEqual([]);
    // Nearest: just clear of the bed's 800 mm half-width plus its own 500 mm.
    expect(Math.abs(spot.x - 2000)).toBeLessThanOrEqual(1500);
  });

  it('ignores rugs, stacks by height, and puts rugs anywhere', () => {
    expect(freeSpot(scene(item('rug', 2000, 1500, 2000, 1500, 10)), room, size(1000, 500), centre)).toEqual(
      centre,
    );
    const shelf = size(1000, 300, 400, 1500);
    expect(freeSpot(scene(item('desk', 2000, 1500, 1200, 600, 750)), room, shelf, centre)).toEqual(centre);
    expect(freeSpot(scene(item('sofa', 2000, 1500, 2000, 900)), room, size(1600, 1600, 10), centre)).toEqual(
      centre,
    );
  });

  it('falls back to the preferred point when nothing fits', () => {
    expect(freeSpot(scene(), room, size(5000, 500), centre)).toEqual(centre);
    const full = scene(item('a', 2000, 1500, 4000, 3000));
    expect(freeSpot(full, room, size(500, 500), centre)).toEqual(centre);
  });

  it('works in an L-shaped room', () => {
    const spot = freeSpot(scene(item('a', 1500, 1500, 2800, 2800)), lShape, size(1000, 1000), {
      x: 1500,
      y: 1500,
    });
    const placed = { ...item('new', spot.x, spot.y), dimensionsMm: { w: 1000, d: 1000, h: 800 } };
    expect(layoutWarnings(scene(item('a', 1500, 1500, 2800, 2800), placed), lShape)).toEqual([]);
  });
});
