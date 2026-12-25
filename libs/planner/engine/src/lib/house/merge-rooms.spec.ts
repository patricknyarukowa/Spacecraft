import type { GeometryOpening, RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { area } from '../geometry/math';
import { buildGeometry } from '../geometry/shapes';
import { validateGeometry } from '../geometry/validate';
import { emptyScene } from '../scene/limits';
import { type HouseDocument, removeHouseWall } from './document';
import { wallPieces } from './join';
import { mergedPoint } from './merge-rooms';
import { placedPolygon, placedWalls, toHouse } from './place';
import { DEFAULT_HOUSE_FINISHES, EMPTY_GARDEN, type HouseRoom, type QuarterTurn } from './types';

// Walls w1 south, w2 east, w3 north, w4 west; 100 mm thick, so a room 100 mm past another's side shares the wall.
const room = (
  id: string,
  [x, y, w, d]: readonly [number, number, number, number],
  openings: GeometryOpening[] = [],
  ceiling = 2500,
): HouseRoom => ({
  id,
  name: id.toUpperCase(),
  floorLevel: 0,
  x,
  y,
  rotationDeg: 0,
  geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, ceiling, openings),
});
const door = (id: string, wallId: string, offsetMm: number): GeometryOpening => ({
  id,
  wallId,
  type: 'door',
  offsetMm,
  widthMm: 800,
  heightMm: 2000,
  sillMm: 0,
  door: { hinge: 'left', swing: 'in' },
});
const item = (id: string, x: number, y: number, rotationDeg = 0): SceneItem => ({
  id,
  catalogueItemId: '00000000-0000-0000-0000-000000000001',
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg,
  dimensionsMm: { w: 500, d: 400, h: 800 },
  locked: false,
});
const doc = (rooms: HouseRoom[], scenes: Record<string, SceneDocument> = {}): HouseDocument => ({
  rooms,
  layout: {
    schemaVersion: 1,
    floors: [{ level: 0, name: 'Ground floor', heightMm: 3500 }],
    stairs: [],
    roofs: [],
  },
  finishes: DEFAULT_HOUSE_FINISHES,
  scenes: Object.fromEntries(rooms.map((r) => [r.id, scenes[r.id] ?? emptyScene()])),
  garden: EMPTY_GARDEN,
});
const removed = (d: HouseDocument, roomId: string, wallId: string) => {
  const edit = removeHouseWall(d, roomId, wallId);
  if (!edit.ok) throw new Error(edit.reason);
  return edit;
};
const m2 = (g: RoomGeometry): number => area(g.corners) / 1e6;
const merged = (d: HouseDocument, roomId: string, wallId: string) => {
  const edit = removed(d, roomId, wallId);
  expect(edit.apart).toBeUndefined();
  for (const r of edit.doc.rooms) expect(validateGeometry(r.geometry)).toEqual([]);
  return edit;
};

describe('removing the wall between two rooms', () => {
  it('makes one room of two that line up, the bigger one staying whichever side it is removed from', () => {
    const d = doc([room('a', [0, 0, 4000, 3000]), room('b', [4100, 0, 5000, 3000])]);
    for (const [r, w] of [
      ['a', 'w2'],
      ['b', 'w4'],
    ]) {
      const { doc: next, merged: into } = merged(d, r, w);
      expect(into).toEqual({ roomId: 'b', names: ['A'] });
      expect(next.rooms.map((x) => x.name)).toEqual(['B']);
      expect(Object.keys(next.scenes)).toEqual(['b']);
      // Four walls, over both rooms and where the wall stood; nothing else in the house moved.
      expect(next.rooms[0].geometry.walls).toHaveLength(4);
      expect(m2(next.rooms[0].geometry)).toBeCloseTo(9.1 * 3, 3);
      const xs = placedPolygon(next.rooms[0]).map((p) => p.x);
      expect([Math.min(...xs), Math.max(...xs)]).toEqual([0, 9100]);
      expect(wallPieces(next.rooms).every((p) => p.kind === 'outside' && !p.open)).toBe(true);
    }
  });

  it('leaves the part of a longer wall the rooms did not share', () => {
    const d = doc([room('a', [0, 0, 4000, 5000]), room('b', [4100, 1000, 3000, 2000])]);
    const { doc: next } = merged(d, 'a', 'w2');
    const [only] = next.rooms;
    expect(only.geometry.walls).toHaveLength(8);
    expect(m2(only.geometry)).toBeCloseTo(20 + 3.1 * 2, 3);
    expect(
      placedWalls(only)
        .filter((w) => w.a.x === 4000 && w.b.x === 4000)
        .map((w) => w.length),
    ).toEqual([2000, 1000]);
  });

  it('keeps doors where they were, except in the wall that went, and brings the furniture of a turned room', () => {
    const b: HouseRoom = {
      // Turned a quarter: its own x runs up the plan, so its east wall is the top one.
      ...room('b', [7100, 0, 3000, 3000], [door('o1', 'w3', 1000), door('o2', 'w1', 500)]),
      rotationDeg: 90 as QuarterTurn,
    };
    const a = room('a', [0, 0, 4000, 3000], [door('o1', 'w4', 700), door('o2', 'w2', 1500)]);
    const sceneB = { ...emptyScene(), items: [item('i1', 1000, 500, 90)] };
    const d = doc([a, b], { a: { ...emptyScene(), items: [item('i1', 500, 500)] }, b: sceneB });
    // b's north wall (local w3) faces a.
    const { doc: next } = merged(d, 'a', 'w2');
    const [only] = next.rooms;
    expect(only.id).toBe('a');
    const where = (r: HouseRoom, id: string) => {
      const w = placedWalls(r).find((x) => x.openings.some((o) => o.id === id));
      const o = w?.openings.find((x) => x.id === id);
      if (!w || !o) throw new Error(`no ${id}`);
      return { x: Math.round(w.a.x + w.u.x * o.offsetMm), y: Math.round(w.a.y + w.u.y * o.offsetMm) };
    };
    // a's west door, and b's door on its far wall under a new id.
    expect(only.geometry.openings).toHaveLength(2);
    expect(where(only, 'o1')).toEqual(where(a, 'o1'));
    const theirs = only.geometry.openings.find((o) => o.id !== 'o1');
    expect(where(only, theirs?.id ?? '')).toEqual(where(b, 'o2'));

    const [mine, moved] = next.scenes['a'].items;
    expect(mine).toEqual(item('i1', 500, 500));
    expect(moved.id).toBe('i2');
    expect(toHouse(only, moved.position)).toEqual(toHouse(b, { x: 1000, y: 500 }));
    expect(moved.rotationDeg).toBe(180);
    // What the server is told gives the same place.
    const [merge] = next.merges ?? [];
    expect(merge).toMatchObject({ from: 'b', into: 'a', rotationDeg: 90 });
    expect(mergedPoint(merge, { x: 1000, y: 500 })).toEqual({ x: moved.position.x, y: moved.position.y });
  });

  it("paints the other room's walls as they were, never under an id the room that stayed has used", () => {
    const red = { kind: 'paint', colour: '#AA0000', sheen: 'matte' };
    const blue = { kind: 'paint', colour: '#0000AA', sheen: 'gloss' };
    const base = emptyScene();
    const d = doc([room('a', [0, 0, 4000, 5000]), room('b', [4100, 1000, 3000, 2000])], {
      a: { ...base, finishes: { ...base.finishes, walls: { w2: red } } },
      b: { ...base, finishes: { ...base.finishes, wallDefault: blue, walls: { w2: red } } },
    });
    const { doc: next } = merged(d, 'a', 'w2');
    const walls = next.scenes['a'].finishes.walls;
    const [merge] = next.merges ?? [];
    expect(Object.keys(merge.walls).sort()).toEqual(['w1', 'w2', 'w3']);
    for (const id of Object.values(merge.walls)) expect(['w1', 'w2', 'w3', 'w4']).not.toContain(id);
    expect(walls[merge.walls['w1']]).toEqual(blue);
    expect(walls[merge.walls['w2']]).toEqual(red);
    // Both pieces left of a's red wall are red.
    const pieces = placedWalls(next.rooms[0]).filter((w) => w.a.x === 4000 && w.b.x === 4000);
    expect(pieces.map((w) => walls[w.wallId])).toEqual([red, red]);
  });

  it('takes the higher ceiling, and refuses nothing that fits the floor', () => {
    const d = doc([room('a', [0, 0, 4000, 3000]), room('b', [4100, 0, 3000, 3000], [], 3000)]);
    expect(merged(d, 'a', 'w2').doc.rooms[0].geometry.ceilingHeightMm).toBe(3000);
  });

  it('makes one room of three along a wall, with the wall between the other two standing inside it', () => {
    const d = doc([
      room('a', [0, 0, 4000, 6100]),
      room('b', [4100, 0, 3000, 3000]),
      room('c', [4100, 3100, 3000, 3000]),
    ]);
    const { doc: next, merged: into } = merged(d, 'a', 'w2');
    expect(into?.names).toEqual(['B', 'C']);
    const [only] = next.rooms;
    expect(only.geometry.walls).toHaveLength(4);
    expect(only.geometry.interiorWalls).toMatchObject([{ thicknessMm: 100 }]);
    const [wall] = only.geometry.interiorWalls ?? [];
    const ends = [wall.from, wall.to].map((p) => toHouse(only, p)).sort((p, q) => p.x - q.x);
    expect(ends[0].y).toBe(3050);
    expect(ends[1]).toEqual({ x: 7100, y: 3050 });
    expect(ends[0].x).toBeGreaterThanOrEqual(4000);
    expect(ends[0].x).toBeLessThanOrEqual(4100);
  });

  it('keeps the other wall of a room that sits in the corner of an L as a wall inside', () => {
    const corners = [
      [0, 0],
      [6000, 0],
      [6000, 3000],
      [3000, 3000],
      [3000, 6000],
      [0, 6000],
    ];
    const l: HouseRoom = {
      ...room('l', [0, 0, 1000, 1000]),
      geometry: {
        ...room('l', [0, 0, 1000, 1000]).geometry,
        corners: corners.map(([x, y], i) => ({ id: `c${i + 1}`, x, y })),
        walls: corners.map((_, i) => ({
          id: `w${i + 1}`,
          from: `c${i + 1}`,
          to: `c${((i + 1) % 6) + 1}`,
          thicknessMm: 100,
        })),
      },
    };
    const d = doc([l, room('b', [3100, 3100, 2900, 2900])]);
    for (const w of ['w3', 'w4']) {
      const { doc: next } = merged(d, 'l', w);
      const [only] = next.rooms;
      expect(only.geometry.walls).toHaveLength(4);
      expect(m2(only.geometry)).toBeCloseTo(36, 1);
      expect(only.geometry.interiorWalls).toHaveLength(1);
    }
  });

  it('joins rooms traced against each other with no gap', () => {
    const d = doc([
      room('a', [0, 0, 4000, 6000]),
      room('b', [4000, 0, 3000, 3000]),
      room('c', [4000, 3000, 3000, 3000]),
    ]);
    const { doc: next } = merged(d, 'a', 'w2');
    expect(next.rooms[0].geometry.walls).toHaveLength(4);
    expect(next.rooms[0].geometry.interiorWalls).toMatchObject([{ thicknessMm: 100 }]);
  });

  it('leaves the rooms apart, says why and opens the wall when a door would be lost or items would not fit', () => {
    const three = doc([
      room('a', [0, 0, 4000, 6100]),
      room('b', [4100, 0, 3000, 3000], [door('o1', 'w3', 1000)]),
      room('c', [4100, 3100, 3000, 3000]),
    ]);
    const kept = removed(three, 'a', 'w2');
    expect(kept.apart).toContain('door');
    expect(kept.merged).toBeUndefined();
    expect(kept.doc.rooms).toHaveLength(3);
    expect(kept.doc.merges).toBeUndefined();
    expect(wallPieces(kept.doc.rooms).some((p) => p.open)).toBe(true);

    const many = {
      ...emptyScene(),
      items: Array.from({ length: 101 }, (_, i) => item(`i${i + 1}`, 500, 500)),
    };
    const full = doc([room('a', [0, 0, 4000, 3000]), room('b', [4100, 0, 4000, 3000])], { a: many, b: many });
    expect(removed(full, 'a', 'w2').apart).toContain('200');
  });

  it('opens an outside wall as before', () => {
    const d = doc([room('a', [0, 0, 4000, 3000]), room('b', [4100, 0, 4000, 3000])]);
    const edit = removed(d, 'a', 'w4');
    expect(edit.merged).toBeUndefined();
    expect(edit.apart).toBeUndefined();
    expect(edit.doc.rooms).toHaveLength(2);
    expect(wallPieces(edit.doc.rooms).filter((p) => p.open)).toHaveLength(1);
  });

  it('keeps a saved room rather than a bigger new one, so its photos have somewhere to stay', () => {
    const d = doc([room('saved', [0, 0, 3000, 3000]), room('new-1', [3100, 0, 5000, 3000])]);
    expect(merged(d, 'new-1', 'w4').merged?.roomId).toBe('saved');
  });
});
