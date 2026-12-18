import type { GeometryOpening } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import type { Point } from '../geometry/math';
import { buildGeometry } from '../geometry/shapes';
import { DEFAULT_STAIR, stairPlan } from './stairs';
import type { HouseLayout, HouseRoom, HouseStair } from './types';
import { type Ground, groundsAt, stepTo, walkMap, type WalkMap } from './walk';

function room(
  id: string,
  w: number,
  d: number,
  x = 0,
  y = 0,
  floorLevel = 0,
  openings: GeometryOpening[] = [],
): HouseRoom {
  return {
    id,
    name: id,
    floorLevel,
    x,
    y,
    rotationDeg: 0,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, openings),
  };
}

const door = (wallId: string, offsetMm: number): GeometryOpening => ({
  id: 'd1',
  wallId,
  type: 'door',
  offsetMm,
  widthMm: 900,
  heightMm: 2000,
  sillMm: 0,
});

const FLOOR = 2800;
const layout = (stairs: HouseStair[] = []): HouseLayout => ({
  schemaVersion: 1,
  floors: [
    { level: 0, name: 'Ground floor', heightMm: FLOOR },
    { level: 1, name: 'First floor', heightMm: FLOOR },
  ],
  stairs,
  roofs: [],
});

/** Walks from `from` to `to` in 50 mm steps; the ground it ends on, or null where it was stopped. */
function walk(map: WalkMap, from: Point, to: Point, startMm = 0): Ground | null {
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 50);
  let height = startMm;
  let ground: Ground | null = null;
  let at = from;
  for (let i = 1; i <= steps; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
    ground = stepTo(map, at, p, height);
    if (!ground) return null;
    height = ground.heightMm;
    at = p;
  }
  return ground;
}

describe('walking through a house', () => {
  it('goes from room to room through a door, and not through the wall beside it', () => {
    // a's east wall runs south to north; the door is 1000 to 1900 mm along it.
    const withDoor = walkMap({
      rooms: [room('a', 4000, 3000, 0, 0, 0, [door('w2', 1000)]), room('b', 4000, 3000, 4100)],
      layout: layout(),
    });
    expect(walk(withDoor, { x: 2000, y: 1450 }, { x: 6000, y: 1450 })).toEqual({ level: 0, heightMm: 0 });
    expect(walk(withDoor, { x: 2000, y: 600 }, { x: 6000, y: 600 })).toBeNull();

    const noDoor = walkMap({ rooms: [room('a', 4000, 3000), room('b', 4000, 3000, 4100)], layout: layout() });
    expect(walk(noDoor, { x: 2000, y: 1450 }, { x: 6000, y: 1450 })).toBeNull();
  });

  it('goes through a door the other room owns, and between rooms traced against each other', () => {
    const traced = walkMap({
      rooms: [room('a', 4000, 3000), room('b', 4000, 3000, 4000, 0, 0, [door('w4', 1000)])],
      layout: layout(),
    });
    expect(walk(traced, { x: 6000, y: 1550 }, { x: 2000, y: 1550 })).toEqual({ level: 0, heightMm: 0 });
  });

  describe('with a stair', () => {
    const stair: HouseStair = { ...DEFAULT_STAIR, id: 's1', level: 0, x: 1000, y: 2500 };
    const plan = stairPlan(stair, FLOOR);
    const map = walkMap({
      rooms: [room('down', 4000, 5000), room('up', 4000, 5000, 0, 0, 1)],
      layout: layout([stair]),
    });
    // The straight stair climbs north from y = 2500 - depth / 2, 900 wide centred on x = 1000.
    const foot = { x: 1000, y: 2500 - plan.depthMm / 2 - 300 };
    const beyond = { x: 1000, y: 2500 + plan.depthMm / 2 + 400 };

    it('climbs to the floor above and comes back down', () => {
      expect(walk(map, foot, beyond)).toEqual({ level: 1, heightMm: FLOOR });
      expect(walk(map, beyond, foot, FLOOR)).toEqual({ level: 0, heightMm: 0 });
    });

    it('stands on the tread under it', () => {
      const third = plan.treads[2];
      const centre = {
        x: third.outline.reduce((s, p) => s + p.x, 0) / 4,
        y: third.outline.reduce((s, p) => s + p.y, 0) / 4,
      };
      expect(groundsAt(map, centre)).toEqual([{ level: 0, heightMm: third.topMm }]);
    });

    it("can't step onto the side of the stair halfway up, or into the hole from the floor above", () => {
      expect(walk(map, { x: 2500, y: 2500 }, { x: 1000, y: 2500 })).toBeNull();
      expect(walk(map, { x: 2500, y: 4200 }, { x: 1000, y: 4200 }, FLOOR)).toBeNull();
    });
  });
});
