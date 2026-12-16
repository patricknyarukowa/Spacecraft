import type { RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { geometryFromPoints } from '../geometry/edit';
import { moveWall, setRoomSize } from '../geometry/resize';
import { buildGeometry } from '../geometry/shapes';
import { insideRoom, itemFootprint, roomPolygon } from './layout';
import { emptyScene } from './limits';
import { duplicateGroups, followRoomChange, moveInside } from './room-change';

const base = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });
const room = (points: [number, number][]): RoomGeometry =>
  geometryFromPoints(
    points.map(([x, y]) => ({ x, y })),
    base,
  );
const rect = room([
  [0, 0],
  [4000, 0],
  [4000, 3000],
  [0, 3000],
]);
const item = (
  id: string,
  x: number,
  y: number,
  w: number,
  d: number,
  rotationDeg = 0,
  extra: Partial<SceneItem> = {},
): SceneItem => ({
  id,
  catalogueItemId: extra.catalogueItemId ?? `cat-${id}`,
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg,
  dimensionsMm: { w, d, h: 800 },
  locked: false,
  ...extra,
});
const scene = (...items: SceneItem[]): SceneDocument => ({ ...emptyScene(), items });
const pos = (s: SceneDocument, id: string) => {
  const p = s.items.find((i) => i.id === id)?.position;
  return p ? [p.x, p.y] : null;
};
const sizes = (s: SceneDocument) => s.items.map((i) => i.dimensionsMm);

describe('furniture when the room changes (ADR-121)', () => {
  it('moves items standing against a moved wall with it, and leaves the rest', () => {
    // A wardrobe with its back on the east wall (rotated 90: its back faces +x), a bed in the middle.
    const before = scene(item('wardrobe', 3700, 1500, 1200, 600, 90), item('bed', 2000, 1500, 1600, 2000));
    const after = moveWall(rect, 'w2', 800);
    const result = followRoomChange(before, rect, after);
    expect(pos(result.scene, 'wardrobe')).toEqual([4500, 1500]);
    expect(pos(result.scene, 'bed')).toEqual([2000, 1500]);
    expect(result.followed).toEqual(['wardrobe']);
    expect(sizes(result.scene)).toEqual(sizes(before));
  });

  it('moves an item in a corner with both walls', () => {
    // A 600 x 600 cabinet in the north-east corner, 20 mm off each wall.
    const before = scene(item('cab', 3680, 2680, 600, 600));
    const after = setRoomSize(setRoomSize(rect, 'width', 4500), 'length', 3400);
    expect(pos(followRoomChange(before, rect, after).scene, 'cab')).toEqual([4180, 3080]);
  });

  it('moves an item left outside a shrunk room just inside, without changing its size', () => {
    // A sofa (1900 wide along y, 800 deep) 300 mm from the east wall; the wall moves in 700, so it pokes 400 through.
    const before = scene(item('sofa', 3300, 1500, 1900, 800, 90));
    const after = moveWall(rect, 'w2', -700);
    const result = followRoomChange(before, rect, after);
    expect(result.followed).toEqual([]);
    expect(result.movedInside).toEqual(['sofa']);
    expect(pos(result.scene, 'sofa')).toEqual([2900, 1500]);
    expect(insideRoom(itemFootprint(result.scene.items[0]), roomPolygon(after))).toBe(true);
    expect(sizes(result.scene)).toEqual(sizes(before));
  });

  it('leaves an item too big for the room where it is, so the warning still shows', () => {
    const tiny = room([
      [0, 0],
      [1000, 0],
      [1000, 1000],
      [0, 1000],
    ]);
    const before = scene(item('bed', 500, 500, 1600, 2000));
    expect(moveInside(before, tiny)).toEqual({ scene: before, moved: [] });
  });

  it('moves only the listed items inside when asked', () => {
    const before = scene(item('a', 4100, 1500, 400, 400), item('b', 4100, 500, 400, 400));
    const { scene: after, moved } = moveInside(before, rect, new Set(['b']));
    expect(moved).toEqual(['b']);
    expect(pos(after, 'a')).toEqual([4100, 1500]);
    expect(pos(after, 'b')).toEqual([3800, 500]);
  });

  it('finds the same model placed more than once close together', () => {
    const tall = { catalogueItemId: 'tall-cupboard' };
    const s = scene(
      item('t1', 573, 3680, 600, 600, 0, tall),
      item('t2', 1035, 3680, 600, 600, 0, tall),
      item('t3', 1503, 3700, 600, 600, 0, tall),
      item('t4', 3000, 1000, 600, 600, 0, tall),
      item('bed', 600, 3600, 1600, 2000),
    );
    // t1-t2 are 462 mm apart: two real cupboards side by side are 600 apart, so a 300 mm limit keeps them.
    expect(duplicateGroups(s)).toEqual([]);
    expect(duplicateGroups(s, 500)).toEqual([['t1', 't2', 't3']]);
    const twice = scene(item('f1', 1000, 1000, 600, 600, 0, tall), item('f2', 1150, 1100, 600, 600, 0, tall));
    expect(duplicateGroups(twice)).toEqual([['f1', 'f2']]);
    // A wall cabinet above a base cabinet of the same model is not a duplicate.
    const stacked = scene(
      item('base', 1000, 1000, 600, 600, 0, tall),
      item('wall', 1000, 1000, 600, 600, 0, { ...tall, position: { x: 1000, y: 1000, elevationMm: 1400 } }),
    );
    expect(duplicateGroups(stacked)).toEqual([]);
  });
});
