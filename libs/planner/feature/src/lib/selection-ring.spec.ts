import { addInteriorWall, addOpening, buildGeometry } from '@spacecraft/planner/engine';
import type {
  CatalogueItemResponse,
  RoomGeometry,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import {
  RING_BUTTON,
  type RingContext,
  ringActions,
  ringLayout,
  ringName,
  ringPoints,
  ringShape,
} from './selection-ring';

const room = (): RoomGeometry => buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });

const item = (over: Partial<SceneItem> = {}): SceneItem =>
  ({
    id: 'i1',
    catalogueItemId: 'c1',
    position: { x: 2000, y: 1500, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: 2000, d: 900, h: 800 },
    variant: null,
    locked: false,
    ...over,
  }) as SceneItem;

function context(over: Partial<RingContext> = {}, items: SceneItem[] = [item()]): RingContext {
  return {
    geometry: room(),
    scene: { items } as unknown as SceneDocument,
    catalogue: new Map([
      [
        'c1',
        {
          id: 'c1',
          name: 'Sofa',
          variants: [{ name: 'Grey', colourHex: '#888888' }],
        } as CatalogueItemResponse,
      ],
    ]),
    favourites: new Set(),
    hiddenWalls: new Set(),
    ...over,
  };
}

const view = { width: 1000, height: 700 };

describe('ringActions', () => {
  it('offers an item colour, duplicate, turn, favourite, lock and delete; a locked one only what keeps it still; every ring ends with Close', () => {
    expect(ringActions({ kind: 'item', id: 'i1' }, context()).map((a) => a.id)).toEqual([
      'colour',
      'duplicate',
      'rotate',
      'favourite',
      'lock',
      'delete',
      'close',
    ]);
    const liked = ringActions({ kind: 'item', id: 'i1' }, context({ favourites: new Set(['c1']) }));
    expect(liked.find((a) => a.id === 'favourite')).toMatchObject({
      pressed: true,
      label: 'Remove from favourites',
    });

    const locked = ringActions({ kind: 'item', id: 'i1' }, context({}, [item({ locked: true })]));
    expect(locked.map((a) => a.id)).toEqual(['lock', 'duplicate', 'favourite', 'close']);
    expect(locked[0]).toMatchObject({ label: 'Unlock', pressed: true });
    expect(locked.at(-1)).toMatchObject({ label: 'Close' });
    expect(ringActions({ kind: 'item', id: 'gone' }, context())).toEqual([]);
  });

  it('offers a room wall paint, a door, a window, hiding and removing; an inside wall paint, hiding and delete', () => {
    const g = room();
    const outer = ringActions({ kind: 'wall', id: g.walls[0].id }, context());
    expect(outer.map((a) => a.id)).toEqual(['paint', 'add-door', 'add-window', 'hide', 'delete', 'close']);
    expect(outer.find((a) => a.id === 'delete')?.label).toBe('Remove wall');
    const hidden = ringActions(
      { kind: 'wall', id: g.walls[0].id },
      context({ hiddenWalls: new Set([g.walls[0].id]) }),
    );
    expect(hidden.find((a) => a.id === 'hide')).toMatchObject({ label: 'Show in 3D', pressed: true });

    const inside = addInteriorWall(g, { x: 1000, y: 0 }, { x: 1000, y: 1500 })?.geometry as RoomGeometry;
    const id = inside.interiorWalls?.[0].id ?? '';
    expect(ringActions({ kind: 'wall', id }, context({ geometry: inside })).map((a) => a.id)).toEqual([
      'paint',
      'hide',
      'delete',
      'close',
    ]);
  });

  it('flips a hinged door, but not a window, a double or a garage door', () => {
    const g = room();
    const door = addOpening(g, g.walls[0].id, 'door', 'single');
    const window = addOpening(g, g.walls[0].id, 'window', 'casement');
    const garage = addOpening(g, g.walls[0].id, 'door', 'garage');
    const ids = (r: typeof door) =>
      ringActions({ kind: 'opening', id: r?.openingId ?? '' }, context({ geometry: r?.geometry })).map(
        (a) => a.id,
      );
    expect(ids(door)).toEqual(['flip', 'delete', 'close']);
    expect(ids(window)).toEqual(['delete', 'close']);
    expect(ids(garage)).toEqual(['delete', 'close']);
  });

  it('offers the floor, the walls and the room size for the room', () => {
    expect(ringActions({ kind: 'room' }, context()).map((a) => a.id)).toEqual([
      'floor',
      'walls',
      'size',
      'close',
    ]);
  });
});

describe('ringPoints and ringName', () => {
  it('outlines an item by its box, a wall and an opening by their middle, the room by its centre', () => {
    const points = ringPoints({ kind: 'item', id: 'i1' }, context()) ?? [];
    expect(points).toHaveLength(8);
    expect(Math.min(...points.map((p) => p.x))).toBe(1000);
    expect(Math.max(...points.map((p) => p.h))).toBe(800);

    const g = room();
    const south = g.walls.find((w) => {
      const a = g.corners.find((c) => c.id === w.from);
      const b = g.corners.find((c) => c.id === w.to);
      return a?.y === 0 && b?.y === 0;
    });
    const wall = ringPoints({ kind: 'wall', id: south?.id ?? '' }, context());
    expect(wall).toEqual([{ x: 2000, y: 0, h: g.ceilingHeightMm / 2 }]);

    const door = addOpening(g, south?.id ?? '', 'door', 'single');
    const [o] =
      ringPoints({ kind: 'opening', id: door?.openingId ?? '' }, context({ geometry: door?.geometry })) ?? [];
    expect(o.y).toBe(0);
    expect(o.h).toBeGreaterThan(0);

    expect(ringPoints({ kind: 'room' }, context())).toEqual([{ x: 2000, y: 1500, h: 0 }]);
    expect(ringShape({ kind: 'item', id: 'i1' })).toBe('ring');
    expect(ringShape({ kind: 'wall', id: 'w' })).toBe('arc');
    expect(ringName({ kind: 'item', id: 'i1' }, context())).toBe('Sofa');
    expect(ringName({ kind: 'wall', id: g.walls[2].id }, context())).toBe('wall 3');
  });
});

describe('ringLayout', () => {
  const box = (x: number, y: number, w: number, h: number) => ({
    points: [
      { x, y },
      { x: x + w, y: y + h },
    ],
    ...view,
  });

  it('spaces the buttons evenly round the selection, the first at the top, none touching', () => {
    const layout = ringLayout(box(400, 300, 200, 100), 6, 'ring');
    expect(layout?.centre).toEqual({ x: 500, y: 350 });
    const [first] = layout?.buttons ?? [];
    expect(first.x).toBeCloseTo(0);
    expect(first.y).toBeLessThan(-100 / 2);
    const buttons = layout?.buttons ?? [];
    for (let i = 0; i < buttons.length; i++) {
      const next = buttons[(i + 1) % buttons.length];
      expect(Math.hypot(next.x - buttons[i].x, next.y - buttons[i].y)).toBeGreaterThanOrEqual(RING_BUTTON);
    }
  });

  it('keeps every button in the view, and shows nothing when the selection is off screen', () => {
    const layout = ringLayout(box(5, 5, 20, 20), 5, 'ring');
    for (const b of layout?.buttons ?? []) {
      const x = (layout?.centre.x ?? 0) + b.x;
      const y = (layout?.centre.y ?? 0) + b.y;
      expect(x).toBeGreaterThanOrEqual(RING_BUTTON / 2);
      expect(y).toBeGreaterThanOrEqual(RING_BUTTON / 2);
    }
    expect(ringLayout(box(1200, 300, 10, 10), 5, 'ring')).toBeNull();
    expect(ringLayout({ points: [], ...view }, 5, 'ring')).toBeNull();
  });

  it('fits a huge selection inside the view', () => {
    const layout = ringLayout(box(-2000, -2000, 5000, 5000), 6, 'ring');
    const radius = Math.hypot(layout?.buttons[0].x ?? 0, layout?.buttons[0].y ?? 0);
    expect(radius).toBeLessThanOrEqual(view.height / 2);
  });

  it('keeps the ring above a sheet covering the bottom of the view, even round something under it', () => {
    const covered = 400;
    const layout = ringLayout({ ...box(450, 500, 100, 100), covered }, 6, 'ring');
    expect(layout).not.toBeNull();
    for (const b of layout?.buttons ?? []) {
      expect((layout?.centre.y ?? 0) + b.y).toBeLessThanOrEqual(view.height - covered - RING_BUTTON / 2);
    }
  });

  it('puts an arc above a wall point, or below it near the top of the view', () => {
    const above = ringLayout({ points: [{ x: 500, y: 400 }], ...view }, 4, 'arc');
    expect(above?.buttons.every((b) => b.y < 0)).toBe(true);
    const below = ringLayout({ points: [{ x: 500, y: 30 }], ...view }, 4, 'arc');
    expect(below?.buttons.every((b) => b.y > 0)).toBe(true);
  });
});
