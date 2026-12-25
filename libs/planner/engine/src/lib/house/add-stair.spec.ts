import { emptyScene } from '../scene/limits';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import type { SceneItem } from '@spacecraft/shared/models';
import { addStairToHouse, type StairAnswer, stairStartLevel } from './add-stair';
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
      const { stair, room: below } = added(addStairToHouse(doc, { type, level: 1 }, null));
      expect(stair.level).toBe(0);
      expect(below.id).toBe('a');
      expect([stair.x, stair.y]).toEqual([2500, 2500]);
    },
  );

  it('moves off the middle to where the room above has the opening whole', () => {
    // Upstairs covers only the east part of a wide room: the middle has nowhere to arrive.
    const doc = house(2, room('a', 9000, 4000), room('b', 2500, 4000, 6500, 0, 1));
    const { stair } = added(addStairToHouse(doc, { type: 'spiral', level: 0 }, null));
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
    const first = added(addStairToHouse(furnished, { type: 'straight', level: 0 }, null));
    expect([first.stair.x, first.stair.y]).not.toEqual([4000, 3000]);
    const second = added(addStairToHouse(first.doc, { type: 'straight', level: 0 }, null));
    expect(second.doc.layout.stairs).toHaveLength(2);

    const small = house(2, room('a', 2300, 2300), room('b', 2300, 2300, 0, 0, 1));
    const full = {
      ...small,
      scenes: {
        ...small.scenes,
        a: { ...emptyScene(), items: [{ ...bed, position: { x: 1150, y: 1150, elevationMm: 0 } }] },
      },
    };
    added(addStairToHouse(full, { type: 'spiral', level: 0 }, null));
  });

  it('offers a room above an empty floor, and adds it with the stair in one edit', () => {
    const doc = house(2, room('a', 3000, 4000));
    const answer = missing(addStairToHouse(doc, { type: 'straight', level: 1 }, null));
    expect(answer).toMatchObject({
      why: 'no-room-above',
      level: 0,
      offer: { type: 'straight', roomAbove: true, floorAbove: false },
    });
    const { doc: next } = added(addStairToHouse(doc, { type: 'straight', level: 1 }, emptyScene()));
    expect(next.layout.stairs).toHaveLength(1);
    expect(next.rooms[1]).toMatchObject({ name: 'Landing', floorLevel: 1, x: 0, y: 0 });
    expect(next.scenes[next.rooms[1].id].items).toEqual([]);
  });

  it('offers the floor and the room above in a one-floor house', () => {
    const doc = house(1, room('a', 5000, 4000));
    const answer = missing(addStairToHouse(doc, { type: 'u', level: 0 }, null));
    expect(answer.why).toBe('no-floor-above');
    expect(answer.offer).toEqual({ type: 'u', roomAbove: true, floorAbove: true });
    const { doc: next } = added(addStairToHouse(doc, { type: 'u', level: 0 }, emptyScene()));
    expect(next.layout.floors.map((f) => f.level)).toEqual([0, 1]);
  });

  it('offers a stair that fits when the pressed one does not', () => {
    // A 3 x 4 m room with a 4 x 3 m one over its middle: a straight flight needs a longer opening than 3 m.
    const doc = house(2, room('a', 3000, 4000), room('b', 4000, 3000, -500, 500, 1));
    const answer = missing(addStairToHouse(doc, { type: 'straight', level: 0 }, null));
    expect(answer.why).toBe('does-not-fit');
    expect(answer.offer).toMatchObject({ roomAbove: false });
    added(addStairToHouse(doc, { type: answer.offer?.type ?? 'straight', level: 0 }, null));
  });

  it('says when there is no room to start in, and offers nothing where no stair can go', () => {
    expect(missing(addStairToHouse(house(2), { type: 'l', level: 1 }, null)).why).toBe('no-room');
    const cupboard = house(2, room('a', 1200, 1200), room('b', 1200, 1200, 0, 0, 1));
    expect(missing(addStairToHouse(cupboard, { type: 'l', level: 0 }, null))).toMatchObject({
      why: 'does-not-fit',
      offer: null,
    });
  });

  it('answers quickly for the largest house, even when nothing fits', () => {
    const rooms = Array.from({ length: 25 }, (_, i) => [
      room(`a${i}`, 9000, 3000, i * 9100, 0, 0),
      room(`b${i}`, 9000, 1000, i * 9100, 0, 1),
    ]).flat();
    const start = performance.now();
    expect(addStairToHouse(house(2, ...rooms), { type: 'l', level: 0 }, null).kind).toBeDefined();
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
