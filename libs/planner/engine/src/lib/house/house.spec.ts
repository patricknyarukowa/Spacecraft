import type { GeometryOpening, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import {
  addFloor,
  canRemoveFloor,
  ceilingProblems,
  defaultFloorName,
  ensureFloors,
  floorElevations,
} from './floors';
import { itemInHouse, placeItemInHouse } from './items';
import { borrowedOpenings, sharedStretches, wallPieces } from './join';
import {
  autoLayout,
  boundsOf,
  fromPlanPosition,
  offsetPolygon,
  overlappingRooms,
  placedPolygon,
  placedWalls,
  polygonsOverlap,
  roomAt,
  snapRoom,
  toHouse,
  toPlanPosition,
  toRoom,
} from './place';
import { DEFAULT_HOUSE_FINISHES, type HouseLayout, type HouseRoom, type QuarterTurn } from './types';
import { validateHouseFinishes, validateHouseLayout } from './validate';

function must<T>(value: T | null | undefined): T {
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  return value as T;
}

/** A w × d rectangle (walls w1 south, w2 east, w3 north, w4 west; 100 mm thick) placed at (x, y). */
function room(
  id: string,
  w: number,
  d: number,
  x = 0,
  y = 0,
  rotationDeg: QuarterTurn = 0,
  extra: Partial<HouseRoom> = {},
  openings: GeometryOpening[] = [],
): HouseRoom {
  return {
    id,
    name: id,
    floorLevel: 0,
    x,
    y,
    rotationDeg,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, openings),
    ...extra,
  };
}

const door = (wallId: string, offsetMm: number, widthMm = 800): GeometryOpening => ({
  id: 'o1',
  wallId,
  type: 'door',
  offsetMm,
  widthMm,
  heightMm: 2000,
  sillMm: 0,
});

describe('placing rooms in the house', () => {
  it('turns room points into the house and back for every quarter turn', () => {
    for (const rotationDeg of [0, 90, 180, 270] as const) {
      const r = room('a', 4000, 3000, 1200, -800, rotationDeg);
      const p = { x: 3000, y: 500 };
      const back = toRoom(r, toHouse(r, p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
    expect(toHouse(room('a', 1, 1, 10, 20, 90), { x: 100, y: 0 })).toEqual({ x: 10, y: 120 });
  });

  it('reads and writes the plan position, whose y runs down', () => {
    expect(fromPlanPosition(1500, 2400)).toEqual({ x: 1500, y: -2400 });
    expect(toPlanPosition({ x: 1500.4, y: -2400 })).toEqual({ planXMm: 1500, planYMm: 2400 });
    expect(Object.is(toPlanPosition({ x: 0, y: 0 }).planYMm, 0)).toBe(true);
  });

  it('turns wall normals with the room', () => {
    const south = must(placedWalls(room('a', 4000, 3000, 0, 0, 90)).find((w) => w.wallId === 'w1'));
    expect(south.n.x).toBeCloseTo(1, 6);
    expect(south.n.y).toBeCloseTo(0, 6);
  });

  it('moves an outline out or in by a distance', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 1000 },
      { x: 0, y: 1000 },
    ];
    expect(boundsOf(offsetPolygon(square, 100))).toEqual({ minX: -100, minY: -100, maxX: 1100, maxY: 1100 });
    expect(boundsOf(offsetPolygon([...square].reverse(), -100))).toEqual({
      minX: 100,
      minY: 100,
      maxX: 900,
      maxY: 900,
    });
  });

  it('lets rooms touch or share a wall line, and refuses an overlap', () => {
    const a = room('a', 4000, 3000);
    expect(polygonsOverlap(placedPolygon(a), placedPolygon(room('b', 3000, 3000, 4000)), 10)).toBe(false);
    expect(polygonsOverlap(placedPolygon(a), placedPolygon(room('b', 3000, 3000, 4100)), 10)).toBe(false);
    expect(polygonsOverlap(placedPolygon(a), placedPolygon(room('b', 3000, 3000, 3900)), 10)).toBe(true);
    // One room inside another, with no edges crossing.
    expect(polygonsOverlap(placedPolygon(a), placedPolygon(room('b', 1000, 1000, 1000, 1000)), 10)).toBe(
      true,
    );
  });

  it('only checks overlaps on the same floor', () => {
    const a = room('a', 4000, 3000);
    const upstairs = room('b', 4000, 3000, 0, 0, 0, { floorLevel: 1 });
    const beside = room('c', 3000, 3000, 3500);
    expect(overlappingRooms(a, [a, upstairs, beside])).toEqual(['c']);
  });

  it('finds the room under a point on a floor', () => {
    const rooms = [room('a', 4000, 3000), room('b', 3000, 3000, 4100)];
    expect(roomAt(rooms, 0, { x: 5000, y: 1000 })?.id).toBe('b');
    expect(roomAt(rooms, 1, { x: 5000, y: 1000 })).toBeUndefined();
    expect(roomAt(rooms, 0, { x: 4050, y: 1000 })).toBeUndefined();
  });

  it('lays rooms with no position out after the placed ones, a metre apart between their outside faces', () => {
    const placed = room('a', 4000, 3000);
    const loose = room('b', 3000, 2000, 99, 99);
    const looseUpstairs = room('c', 2000, 2000, 99, 99, 0, { floorLevel: 1 });
    const [, b, c] = autoLayout([placed, loose, looseUpstairs], new Set(['a']));
    const outsideA = boundsOf(offsetPolygon(placedPolygon(placed), 100));
    const outsideB = boundsOf(offsetPolygon(placedPolygon(b), 100));
    expect(outsideB.minX - outsideA.maxX).toBe(1000);
    expect(outsideB.minY).toBe(outsideA.minY);
    expect(c).toMatchObject({ x: 100, y: 100, rotationDeg: 0 });
  });

  it('snaps a room against an outside wall so the two walls are one, and lines up the ends', () => {
    const a = room('a', 4000, 3000);
    const moving = room('b', 3000, 3000, 4150, 30);
    const snap = snapRoom(moving, [a, moving]);
    expect(snap).toEqual({ x: 4100, y: 0, against: [['w4', 'a', 'w2']] });
  });

  it('leaves a room where it is when no wall is near', () => {
    const snap = snapRoom(room('b', 3000, 3000, 5000, 0), [room('a', 4000, 3000)]);
    expect(snap).toEqual({ x: 5000, y: 0, against: [] });
  });
});

describe('joined rooms', () => {
  it('makes one wall of two snapped walls, drawn once by the room that sorts first', () => {
    const rooms = [room('b', 3000, 3000, 4100), room('a', 4000, 3000)];
    expect(sharedStretches(rooms)).toEqual([
      {
        a: { roomId: 'a', wallId: 'w2', from: 0, to: 3000 },
        b: { roomId: 'b', wallId: 'w4', from: 0, to: 3000 },
        gapMm: 100,
        thicknessMm: 100,
      },
    ]);
    const pieces = wallPieces(rooms);
    expect(pieces).toHaveLength(7);
    const sharedPiece = must(pieces.find((p) => p.kind === 'shared'));
    expect(sharedPiece).toMatchObject({
      roomId: 'a',
      wallId: 'w2',
      other: { roomId: 'b', wallId: 'w4' },
      inner: 0,
      outer: 100,
    });
    expect(pieces.some((p) => p.roomId === 'b' && p.wallId === 'w4')).toBe(false);
  });

  it('centres the shared wall on the joint when traced rooms touch', () => {
    const pieces = wallPieces([room('a', 4000, 3000), room('b', 3000, 3000, 4000)]);
    expect(pieces.find((p) => p.kind === 'shared')).toMatchObject({ inner: -50, outer: 50 });
  });

  it('shares only the stretch two walls run alongside', () => {
    const pieces = wallPieces([room('a', 4000, 3000), room('b', 3000, 2000, 4100, 500)]).filter(
      (p) => p.roomId === 'a' && p.wallId === 'w2',
    );
    expect(pieces.map((p) => [p.kind, p.from, p.to])).toEqual([
      ['outside', 0, 500],
      ['shared', 500, 2500],
      ['outside', 2500, 3000],
    ]);
  });

  it("doesn't join walls further apart than the thicker wall and the tolerance, or on other floors", () => {
    expect(sharedStretches([room('a', 4000, 3000), room('b', 3000, 3000, 4130)])).toHaveLength(0);
    expect(
      sharedStretches([room('a', 4000, 3000), room('b', 3000, 3000, 4100, 0, 0, { floorLevel: 1 })]),
    ).toHaveLength(0);
  });

  it('joins turned rooms', () => {
    // Turned half round, b's east wall (local x = 3000) faces a's east wall.
    const stretches = sharedStretches([room('a', 4000, 3000), room('b', 3000, 3000, 7100, 3000, 180)]);
    expect(stretches).toHaveLength(1);
    expect(stretches[0]).toMatchObject({ a: { wallId: 'w2' }, b: { wallId: 'w2' }, gapMm: 100 });
  });

  it("cuts the other room's door through the shared wall, from its side", () => {
    // b's west wall runs from its north-west corner down; a door 500 mm along it spans house y 2000 to 1200.
    const b = room('b', 3000, 2000, 4100, 500, 0, {}, [door('w4', 500)]);
    const shared = must(wallPieces([room('a', 4000, 3000), b]).find((p) => p.kind === 'shared'));
    expect(shared.openings).toEqual([
      expect.objectContaining({
        roomId: 'b',
        openingId: 'o1',
        offsetMm: 700,
        widthMm: 800,
        fromOtherSide: true,
      }),
    ]);
  });

  it('keeps a room’s own door on its piece, measured from the piece', () => {
    const a = room('a', 4000, 3000, 0, 0, 0, {}, [door('w2', 1000)]);
    const shared = must(wallPieces([a, room('b', 3000, 2000, 4100, 500)]).find((p) => p.kind === 'shared'));
    expect(shared.openings).toEqual([
      expect.objectContaining({ roomId: 'a', offsetMm: 500, fromOtherSide: false }),
    ]);
  });

  it("lends a door to the other room's face on the shared wall, in that wall's coordinates", () => {
    // a's east wall runs south to north from (4000, 0); a door 1000 mm along spans house y 1000 to 1800. b's west
    // wall runs north to south from (4100, 2500), so the door starts 700 mm along it.
    const a = room('a', 4000, 3000, 0, 0, 0, {}, [door('w2', 1000)]);
    const b = room('b', 3000, 2000, 4100, 500);
    expect(borrowedOpenings([a, b])).toEqual([
      {
        roomId: 'b',
        wallId: 'w4',
        ownerRoomId: 'a',
        opening: expect.objectContaining({ id: 'o1', wallId: 'w4', offsetMm: 700, widthMm: 800 }),
      },
    ]);
    // Turned round, the same door lands at the same place.
    const turned = { ...b, x: 7100, y: 2500, rotationDeg: 180 as const };
    expect(borrowedOpenings([a, turned])[0]).toMatchObject({ wallId: 'w2', opening: { offsetMm: 700 } });
    // A door outside the shared stretch is not lent.
    expect(borrowedOpenings([room('a', 4000, 3000, 0, 0, 0, {}, [door('w2', 2600)]), b])).toEqual([]);
  });

  it('makes a shared wall as tall as the taller room', () => {
    const tall = {
      ...room('b', 3000, 3000, 4100),
      geometry: buildGeometry({ kind: 'rectangle', widthMm: 3000, depthMm: 3000 }, 3000),
    };
    expect(wallPieces([room('a', 4000, 3000), tall]).find((p) => p.kind === 'shared')?.heightMm).toBe(3000);
  });
});

describe('floors', () => {
  it('names floors', () => {
    expect([-2, -1, 0, 1, 2, 12].map(defaultFloorName)).toEqual([
      'Basement 2',
      'Basement',
      'Ground floor',
      'First floor',
      'Second floor',
      'Floor 12',
    ]);
  });

  it('fills in every floor from the lowest to the highest with no gaps', () => {
    const floors = ensureFloors(
      [],
      [room('a', 3000, 3000), room('b', 3000, 3000, 0, 0, 0, { floorLevel: 2 })],
    );
    expect(floors).toEqual([
      { level: 0, name: 'Ground floor', heightMm: 2750 },
      { level: 1, name: 'First floor', heightMm: 2600 },
      { level: 2, name: 'Second floor', heightMm: 2750 },
    ]);
  });

  it('stands each floor on the ones below, and basements below the ground', () => {
    const elevations = floorElevations([
      { level: 1, name: 'First floor', heightMm: 2800 },
      { level: -1, name: 'Basement', heightMm: 2600 },
      { level: 0, name: 'Ground floor', heightMm: 2750 },
    ]);
    expect([...elevations.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [-1, -2600],
      [0, 0],
      [1, 2750],
    ]);
  });

  it('says which ceilings are too tall for their floor', () => {
    const problems = ceilingProblems(
      [{ level: 0, name: 'Ground floor', heightMm: 2600 }],
      [room('a', 3000, 3000)],
    );
    expect(problems).toEqual([
      "a's ceiling (2500 mm) is too tall for Ground floor: at most 2350 mm with the floor above.",
    ]);
  });

  it('adds floors above and below, up to the limit', () => {
    const ground = [{ level: 0, name: 'Ground floor', heightMm: 2750 }];
    expect(addFloor(ground, 'above')?.map((f) => f.level)).toEqual([0, 1]);
    expect(addFloor(ground, 'below')?.map((f) => f.level)).toEqual([-1, 0]);
    const twelve = Array.from({ length: 12 }, (_, level) => ({ level, name: 'x', heightMm: 2750 }));
    expect(addFloor(twelve, 'above')).toBeNull();
  });

  it('removes only an empty top or bottom floor, never the ground', () => {
    const floors = ensureFloors([], [room('a', 3000, 3000, 0, 0, 0, { floorLevel: 2 })]);
    const rooms = [room('a', 3000, 3000, 0, 0, 0, { floorLevel: 2 })];
    expect(canRemoveFloor(floors, 2, { rooms, levelsInUse: new Set() })).toBe(false);
    expect(canRemoveFloor(floors, 1, { rooms, levelsInUse: new Set() })).toBe(false);
    expect(canRemoveFloor(floors, 0, { rooms: [], levelsInUse: new Set() })).toBe(false);
    expect(canRemoveFloor(floors, 2, { rooms: [], levelsInUse: new Set([2]) })).toBe(false);
    expect(canRemoveFloor(floors, 2, { rooms: [], levelsInUse: new Set() })).toBe(true);
  });
});

describe('furniture across rooms', () => {
  const sofa = (id: string, x: number, y: number, rotationDeg = 0): SceneItem => ({
    id,
    catalogueItemId: 'sofa',
    variant: null,
    position: { x, y, elevationMm: 0 },
    rotationDeg,
    dimensionsMm: { w: 2000, d: 900, h: 800 },
    locked: false,
  });
  const scene = (...items: SceneItem[]): SceneDocument => ({
    schemaVersion: 1,
    finishes: {
      wallDefault: { kind: 'paint', colour: '#FFFFFF', sheen: 'matte' },
      walls: {},
      floor: { materialId: 'oak', rotationDeg: 0 },
      ceiling: { colour: '#FFFFFF' },
    },
    items,
    lighting: { mode: 'day' },
  });

  it('moves an item within its room without changing its id', () => {
    const rooms = [room('a', 4000, 3000), room('b', 3000, 3000, 4100)];
    const moved = placeItemInHouse(
      rooms,
      { a: scene(sofa('i1', 1000, 1000)), b: scene() },
      'a',
      'i1',
      { x: 2000, y: 1500 },
      0,
    );
    expect(moved?.roomId).toBe('a');
    expect(moved?.itemId).toBe('i1');
    expect(moved?.scenes['a'].items[0].position).toEqual({ x: 2000, y: 1500, elevationMm: 0 });
  });

  it('moves an item dropped in the next room into that room, in its coordinates, with a new id there', () => {
    const rooms = [room('a', 4000, 3000), room('b', 3000, 3000, 4100)];
    const scenes = { a: scene(sofa('i1', 1000, 1000)), b: scene(sofa('i1', 500, 500)) };
    const moved = must(placeItemInHouse(rooms, scenes, 'a', 'i1', { x: 4500, y: 1500 }, 0));
    expect(moved.roomId).toBe('b');
    expect(moved.itemId).not.toBe('i1');
    expect(moved.scenes['a'].items).toHaveLength(0);
    const arrived = must(moved.scenes['b'].items.find((i) => i.id === moved.itemId));
    expect(arrived.position).toEqual({ x: 400, y: 1500, elevationMm: 0 });
  });

  it('keeps the item facing the same way in the house when the new room is turned', () => {
    const rooms = [room('a', 4000, 3000), room('b', 3000, 3000, 7100, 0, 90)];
    const scenes = { a: scene(sofa('i1', 1000, 1000)), b: scene() };
    const moved = must(placeItemInHouse(rooms, scenes, 'a', 'i1', { x: 6000, y: 1500 }, 0));
    const arrived = moved.scenes['b'].items[0];
    expect(arrived.rotationDeg).toBe(270);
    const back = itemInHouse(rooms[1], arrived);
    expect(back.rotationDeg).toBe(0);
    expect(back.at.x).toBeCloseTo(6000, 6);
    expect(back.at.y).toBeCloseTo(1500, 6);
  });

  it('refuses a drop outside every room', () => {
    const rooms = [room('a', 4000, 3000)];
    expect(
      placeItemInHouse(rooms, { a: scene(sofa('i1', 1000, 1000)) }, 'a', 'i1', { x: 9000, y: 0 }, 0),
    ).toBeNull();
  });
});

describe('house layout rules', () => {
  const layout = (over: Partial<HouseLayout> = {}): HouseLayout => ({
    schemaVersion: 1,
    floors: [
      { level: 0, name: 'Ground floor', heightMm: 2750 },
      { level: 1, name: 'First floor', heightMm: 2750 },
    ],
    stairs: [
      {
        id: 's1',
        level: 0,
        type: 'straight',
        x: 1000,
        y: 1000,
        rotationDeg: 0,
        widthMm: 900,
        turn: 'left',
        handrails: 'both',
        colour: '#A0522D',
      },
    ],
    roofs: [
      {
        id: 'r1',
        level: 1,
        type: 'gable',
        x: 2000,
        y: 1500,
        widthMm: 4200,
        depthMm: 3200,
        rotationDeg: 0,
        pitchDeg: 35,
        overhangMm: 300,
      },
    ],
    ...over,
  });

  it('accepts a sensible house', () => {
    expect(validateHouseLayout(layout())).toEqual([]);
  });

  it('refuses gaps between floors, repeated levels and floors out of range', () => {
    expect(
      validateHouseLayout(
        layout({
          floors: [
            { level: 0, name: 'G', heightMm: 2750 },
            { level: 2, name: 'S', heightMm: 2750 },
          ],
          stairs: [],
          roofs: [],
        }),
      ),
    ).toContain('Floors must follow on from each other with no gaps.');
    expect(
      validateHouseLayout(
        layout({
          floors: [
            { level: 0, name: 'G', heightMm: 2750 },
            { level: 0, name: 'H', heightMm: 2750 },
          ],
          stairs: [],
          roofs: [],
        }),
      ),
    ).toContain('Each floor level can appear only once.');
    expect(
      validateHouseLayout(
        layout({ floors: [{ level: 0, name: ' ', heightMm: 9000 }], stairs: [], roofs: [] }),
      ),
    ).toEqual(['Each floor needs a name of up to 50 characters.', 'Floor heights are from 2050 to 6500 mm.']);
  });

  it('refuses a stair with no floor above, a repeated id and a roof turned off the quarter', () => {
    const errors = validateHouseLayout(
      layout({
        stairs: [{ ...layout().stairs[0], level: 1 }],
        roofs: [{ ...layout().roofs[0], id: 's1', rotationDeg: 45 as QuarterTurn }],
      }),
    );
    expect(errors).toEqual([
      'A stair needs its floor and the floor above it.',
      'The id s1 is used twice.',
      'A roof piece turns in 90 degree steps.',
    ]);
  });

  it('checks the outside finishes', () => {
    expect(validateHouseFinishes(DEFAULT_HOUSE_FINISHES)).toEqual([]);
    expect(
      validateHouseFinishes({
        schemaVersion: 1,
        outsideWalls: { colour: 'red' },
        roof: { materialId: 'straw', colour: '#123456' },
      }),
    ).toEqual([
      'The outside wall colour is a hex colour such as #E9E4DA.',
      'Choose one of the roof materials.',
    ]);
  });
});
