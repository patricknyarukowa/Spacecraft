import { emptyScene } from '../scene/limits';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import type { SceneItem } from '@spacecraft/shared/models';
import { addStairToHouse, placeStair, type StairAnswer, stairStartLevel, turnStair } from './add-stair';
import type { HouseDocument } from './document';
import { stairProblem } from './stairs';
import { DEFAULT_HOUSE_FINISHES, EMPTY_GARDEN, type HouseRoom, STAIR_TYPES } from './types';
import { validateHouseLayout } from './validate';

function room(id: string, w: number, d: number, x = 0, y = 0, level = 0): HouseRoom {
  return {
    id,
    name: id,
    floorLevel: level,
    x,
    y,
    rotationDeg: 0,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, []),
  };
}

function house(levels: number, ...rooms: HouseRoom[]): HouseDocument {
  return {
    layout: {
      schemaVersion: 1,
      floors: Array.from({ length: levels }, (_, level) => ({ level, name: `F${level}`, heightMm: 2750 })),
      stairs: [],
      roofs: [],
    },
    rooms,
    scenes: Object.fromEntries(rooms.map((r) => [r.id, emptyScene()])),
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
  };
}

const added = (answer: StairAnswer) => {
  if (answer.kind !== 'added') throw new Error(`not added: ${answer.why} ${answer.reason}`);
  const { doc, stair } = answer;
  expect(stairProblem(stair, doc.layout.floors, doc.rooms, doc.layout.stairs)).toBeNull();
  expect(validateHouseLayout(doc.layout)).toEqual([]);
  return answer;
};
const missing = (answer: StairAnswer) => {
  if (answer.kind !== 'missing') throw new Error('added');
  return answer;
};

describe('adding a stair from its tile', () => {
  it('starts on the edited floor, or on the one below from the top floor and from a floor with no rooms', () => {
    const { layout, rooms } = house(3, room('a', 5000, 5000), room('b', 5000, 5000, 0, 0, 1));
    expect(stairStartLevel(layout.floors, rooms, 0)).toBe(0);
    expect(stairStartLevel(layout.floors, rooms, 1)).toBe(1);
    expect(stairStartLevel(layout.floors, rooms, 2)).toBe(1);
    expect(stairStartLevel(layout.floors, [rooms[0]], 1)).toBe(0);
    expect(stairStartLevel(layout.floors.slice(0, 1), rooms, 0)).toBe(0);
  });

  it.each(STAIR_TYPES)(
    'adds a %s stair from the ground floor when the top floor is the edited one',
    (type) => {
      const doc = house(2, room('a', 5000, 5000), room('b', 5000, 5000, 0, 0, 1));
      const { stair, room: below } = added(addStairToHouse(doc, { type, level: 1 }, emptyScene()));
      expect(stair.level).toBe(0);
      expect(below.id).toBe('a');
      expect([stair.x, stair.y]).toEqual([2500, 2500]);
    },
  );

  it('moves off the middle to where the room above has the opening whole', () => {
    // Upstairs covers only the east part of a wide room: the middle has nowhere to arrive.
    const doc = house(2, room('a', 9000, 4000), room('b', 2500, 4000, 6500, 0, 1));
    const { stair } = added(addStairToHouse(doc, { type: 'spiral', level: 0 }, emptyScene()));
    expect(stair.x).toBeGreaterThan(7000);
  });

  it('goes beside another stair and beside furniture, and over the furniture only when nothing is clear', () => {
    const bed: SceneItem = {
      id: 'i1',
      catalogueItemId: '00000000-0000-0000-0000-000000000001',
      variant: null,
      position: { x: 4000, y: 3000, elevationMm: 0 },
      rotationDeg: 0,
      dimensionsMm: { w: 1000, d: 1000, h: 500 },
      locked: false,
    };
    const doc = house(2, room('a', 8000, 6000), room('b', 8000, 6000, 0, 0, 1));
    const furnished = { ...doc, scenes: { ...doc.scenes, a: { ...emptyScene(), items: [bed] } } };
    const first = added(addStairToHouse(furnished, { type: 'straight', level: 0 }, emptyScene()));
    expect([first.stair.x, first.stair.y]).not.toEqual([4000, 3000]);
    const second = added(addStairToHouse(first.doc, { type: 'straight', level: 0 }, emptyScene()));
    expect(second.doc.layout.stairs).toHaveLength(2);

    const small = house(2, room('a', 2300, 2300), room('b', 2300, 2300, 0, 0, 1));
    const full = {
      ...small,
      scenes: {
        ...small.scenes,
        a: { ...emptyScene(), items: [{ ...bed, position: { x: 1150, y: 1150, elevationMm: 0 } }] },
      },
    };
    added(addStairToHouse(full, { type: 'spiral', level: 0 }, emptyScene()));
  });

  it.each([1, 2])('adds a landing, and the floor if need be, in the same edit (%i floors)', (levels) => {
    const doc = house(levels, room('a', 3000, 4000));
    const {
      doc: next,
      landing,
      room: below,
    } = added(addStairToHouse(doc, { type: 'straight', level: levels - 1 }, emptyScene()));
    expect(below.id).toBe('a');
    expect(next.layout.floors.map((f) => f.level)).toEqual([0, 1]);
    expect(next.layout.stairs).toHaveLength(1);
    expect(landing).toMatchObject({ name: 'Landing', floorLevel: 1, x: 0, y: 0 });
    expect(next.rooms[1]).toEqual(landing);
    expect(next.scenes[next.rooms[1].id].items).toEqual([]);
  });

  it('stands in the selected room even when only another has a room above', () => {
    // The owner's house: an L-shaped room with the only room upstairs over part of it, and two rooms beside it.
    const doc = house(
      2,
      room('kids', 4000, 8100, 7320, -4140),
      room('living', 3600, 4000, 3620, -40),
      room('bath', 3600, 4000, 3620, 4060),
      room('up', 3600, 4000, 7340, 10, 1),
    );
    for (const [id, x0, y0] of [
      ['living', 3620, -40],
      ['bath', 3620, 4060],
    ] as const) {
      const answer = added(
        addStairToHouse(doc, { type: 'straight', level: 0, preferRoomId: id }, emptyScene()),
      );
      expect(answer.room.id).toBe(id);
      expect(answer.stair.x).toBeGreaterThan(x0);
      expect(answer.stair.x).toBeLessThan(x0 + 3600);
      expect(answer.stair.y).toBeGreaterThan(y0);
      expect(answer.landing).toMatchObject({ x: x0, y: y0, floorLevel: 1 });
    }
    // Nothing selected, or the room upstairs: it uses what is there.
    expect(added(addStairToHouse(doc, { type: 'u', level: 0 }, emptyScene()))).toMatchObject({
      landing: null,
      room: { id: 'kids' },
    });
    expect(
      added(addStairToHouse(doc, { type: 'u', level: 1, preferRoomId: 'up' }, emptyScene())).landing,
    ).toBeNull();
  });

  it('makes a smaller landing when a room upstairs leaves no space for a full one', () => {
    // Upstairs covers the west half of the room below; the stair is dropped in the east half.
    const doc = house(2, room('a', 8000, 4000), room('b', 3900, 4000, 0, 0, 1));
    const { stair, doc: first } = added(addStairToHouse(doc, { type: 'spiral', level: 0 }, emptyScene()));
    const placed = placeStair(first, { ...stair, x: 6500, y: 2000 }, emptyScene());
    if (!placed.ok) throw new Error(placed.reason);
    expect(placed.stair).toMatchObject({ x: 6500, y: 2000 });
    expect(placed.landing?.x).toBeGreaterThan(3900);
    expect(placed.doc.rooms).toHaveLength(3);
  });

  it('puts another type of stair in when only that fits', () => {
    const doc = house(1, room('a', 3000, 3000));
    const answer = missing(addStairToHouse(doc, { type: 'straight', level: 0 }, emptyScene()));
    expect(answer.why).toBe('does-not-fit');
    added(addStairToHouse(doc, { type: answer.offer ?? 'straight', level: 0 }, emptyScene()));
  });

  it('says when there is no room to start in, and offers nothing where no stair can go', () => {
    expect(missing(addStairToHouse(house(2), { type: 'l', level: 1 }, emptyScene())).why).toBe('no-room');
    const cupboard = house(2, room('a', 1200, 1200), room('b', 1200, 1200, 0, 0, 1));
    expect(missing(addStairToHouse(cupboard, { type: 'l', level: 0 }, emptyScene()))).toMatchObject({
      why: 'does-not-fit',
      offer: null,
    });
  });

  it.each(STAIR_TYPES)('turns a %s stair by a wall, sliding it to where it fits', (type) => {
    const doc = house(2, room('a', 4000, 8100), room('b', 4000, 4000, 0, 4100, 1));
    const { doc: first, stair } = added(addStairToHouse(doc, { type, level: 0 }, emptyScene()));
    let now = { doc: first, stair };
    for (let i = 1; i <= 4; i++) {
      const placed = turnStair(now.doc, now.stair, 1, emptyScene());
      if (!placed.ok) throw new Error(placed.reason);
      expect(placed.stair.rotationDeg).toBe((stair.rotationDeg + i * 90) % 360);
      expect(
        stairProblem(placed.stair, placed.doc.layout.floors, placed.doc.rooms, placed.doc.layout.stairs),
      ).toBeNull();
      now = placed;
    }
  });

  it('turns the other way round where a quarter turn has no space, and says when nothing does', () => {
    const corridor = house(1, room('a', 1200, 6000));
    const { doc, stair } = added(addStairToHouse(corridor, { type: 'straight', level: 0 }, emptyScene()));
    const placed = turnStair(doc, stair, 1, emptyScene());
    expect(placed.ok && placed.stair.rotationDeg).toBe((stair.rotationDeg + 180) % 360);
  });

  it('drops a stair in another room, and against the wall when it is let go over it', () => {
    const doc = house(1, room('a', 4000, 4000), room('b', 4000, 4000, 4100, 0));
    const { doc: first, stair } = added(
      addStairToHouse(doc, { type: 'spiral', level: 0, preferRoomId: 'a' }, emptyScene()),
    );
    const placed = placeStair(first, { ...stair, x: 9000, y: 2000 }, emptyScene());
    if (!placed.ok) throw new Error(placed.reason);
    expect(placed.stair.x).toBe(7080);
    expect(placed.landing).toMatchObject({ name: 'Landing 2', x: 4100 });
  });

  it('answers quickly for the largest house, even when nothing fits', () => {
    const rooms = Array.from({ length: 25 }, (_, i) => [
      room(`a${i}`, 9000, 3000, i * 9100, 0, 0),
      room(`b${i}`, 9000, 1000, i * 9100, 0, 1),
    ]).flat();
    const start = performance.now();
    expect(addStairToHouse(house(2, ...rooms), { type: 'l', level: 0 }, emptyScene()).kind).toBeDefined();
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
