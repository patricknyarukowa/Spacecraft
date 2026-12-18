import type { GeometryOpening } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import type { Point } from '../geometry/math';
import { buildGeometry } from '../geometry/shapes';
import { DEFAULT_STAIR, stairPlan } from './stairs';
import { heightAt } from './ground';
import { rectangle } from './plot';
import {
  EMPTY_GARDEN,
  type GardenFence,
  type GardenPool,
  type GardenSurface,
  type HeightPoint,
  type HouseGarden,
  type HouseLayout,
  type HouseRoom,
  type HouseStair,
} from './types';
import {
  type Ground,
  groundsAt,
  MAX_OUTDOOR_STEP_MM,
  openStretches,
  stepTo,
  walkMap,
  type WalkMap,
} from './walk';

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

describe('walking outside (PLAN section 21.7)', () => {
  // Room a is 4 x 3 m at the origin with a door in its east wall; the plot runs 5 m past it.
  const rooms = [room('a', 4000, 3000, 0, 0, 0, [door('w2', 1000)])];
  const plotted = (points: HeightPoint[] = []): HouseLayout => ({
    ...layout(),
    schemaVersion: 2,
    plot: {
      outline: rectangle(-5000, -5000, 15000, 10000),
      ground: { mode: points.length ? 'sloped' : 'flat', points, cover: 'grass', areas: [] },
    },
  });
  const inside = { x: 2000, y: 1450 };
  // Level by the house, then a plane rising eastwards from x 5500, sampled every 500 mm (1.5 in 1 is 75 mm a
  // 50 mm stride, which the step rule alone would let through).
  const rise = (gradient: number): HeightPoint[] =>
    Array.from({ length: 21 }, (_, i) => 3000 + i * 500).flatMap((x) =>
      [-2000, -1000, 0, 1000, 2000, 3000, 4000, 5000].map((y) => ({
        id: `h${x}_${y}`,
        x,
        y,
        heightMm: Math.round(gradient * Math.max(0, x - 5500)),
      })),
    );
  const garden = (g: Partial<HouseGarden>): HouseGarden => ({ ...EMPTY_GARDEN, ...g });
  const fence = (gates: GardenFence['gates'] = []): GardenFence => ({
    id: 'fe1',
    style: 'picket',
    points: [
      { x: 7000, y: -5000 },
      { x: 7000, y: 10000 },
    ],
    heightMm: 1200,
    colour: '#FFFFFF',
    gates,
  });

  it('goes out through the door onto the plot, and not through a wall or past the plot', () => {
    const map = walkMap({ rooms, layout: plotted() });
    expect(walk(map, inside, { x: 9000, y: 1450 })).toEqual({ level: 0, heightMm: 0, outdoors: true });
    expect(walk(map, { x: 9000, y: 1450 }, { x: 9000, y: -4000 })).toMatchObject({ outdoors: true });
    expect(walk(map, inside, { x: -3000, y: 1450 }), 'the west wall has no door').toBeNull();
    expect(walk(map, { x: 9000, y: 1450 }, { x: 16000, y: 1450 }), 'past the plot').toBeNull();
    // Round the house from outside, but never through it.
    expect(walk(map, { x: 9000, y: -4000 }, { x: -4000, y: -4000 })).toMatchObject({ outdoors: true });
    expect(walk(map, { x: -4000, y: 1450 }, { x: 2000, y: 1450 })).toBeNull();
  });

  it('stays indoors when the house has no plot', () => {
    expect(walk(walkMap({ rooms, layout: layout() }), inside, { x: 9000, y: 1450 })).toBeNull();
  });

  it('is stopped by a fence, a wall or a hedge, and passes through its gate', () => {
    const shut = walkMap({ rooms, layout: plotted() }, garden({ fences: [fence()] }));
    expect(walk(shut, inside, { x: 9000, y: 1450 })).toBeNull();
    // The gate is centred 6450 mm along the fence (at y 1450) and 1 m wide.
    const gated = walkMap(
      { rooms, layout: plotted() },
      garden({ fences: [fence([{ id: 'ga1', type: 'single', atMm: 6450, widthMm: 1000 }])] }),
    );
    expect(walk(gated, inside, { x: 9000, y: 1450 })).toMatchObject({ outdoors: true });
    expect(walk(gated, { x: 6000, y: 3000 }, { x: 9000, y: 3000 }), 'beside the gate').toBeNull();
  });

  it('keeps out of pools and ponds', () => {
    const pool: GardenPool = {
      id: 'po1',
      kind: 'pool',
      shape: 'rectangle',
      x: 11000,
      y: 1450,
      widthMm: 3000,
      lengthMm: 2000,
      rotationDeg: 0,
      outline: [],
      depthMm: 1500,
      deepEndMm: null,
      surroundMm: 0,
      surround: 'concrete',
      rimMm: 0,
    };
    const map = walkMap({ rooms, layout: plotted() }, garden({ pools: [pool] }));
    expect(walk(map, inside, { x: 8500, y: 1450 })).toMatchObject({ outdoors: true });
    expect(walk(map, inside, { x: 13000, y: 1450 })).toBeNull();
  });

  it("walks up a gentle slope at the ground's height, but not up a steep one", () => {
    const map = walkMap({ rooms, layout: plotted(rise(0.1)) });
    const end = { x: 14000, y: 1450 };
    const reached = walk(map, inside, end);
    expect(reached).toMatchObject({ outdoors: true });
    expect(reached?.heightMm).toBeGreaterThan(100);
    const out = map.outdoors;
    if (!out) throw new Error('the plot has an outdoor walk');
    expect(reached?.heightMm).toBeCloseTo(heightAt(out.grid, end, out.pad), 6);

    // Ground well above the house's level pad: the retaining edge is too high a step.
    const cliff: HeightPoint[] = [{ id: 'h1', x: 9000, y: 1450, heightMm: 2000 }];
    expect(walk(walkMap({ rooms, layout: plotted(cliff) }), inside, { x: 9000, y: 1450 })).toBeNull();
  });

  it('is stopped by ground steeper than 45 degrees, even in steps small enough to climb', () => {
    // Starting out on the slope, clear of the step at the house's pad.
    const climb = (gradient: number): Ground | null => {
      const map = walkMap({ rooms, layout: plotted(rise(gradient)) });
      const out = map.outdoors;
      if (!out) throw new Error('the plot has an outdoor walk');
      const from = { x: 6000, y: 1450 };
      return walk(map, from, { x: 8000, y: 1450 }, heightAt(out.grid, from, out.pad));
    };
    expect(climb(1.5)).toBeNull();
    expect(climb(0.6)).toMatchObject({ outdoors: true });
  });

  it('steps onto a low deck but not onto a high one', () => {
    const deck = (raisedMm: number): GardenSurface => ({
      id: 'sf1',
      material: 'decking',
      outline: rectangle(8000, 0, 11000, 3000),
      raisedMm,
      edging: false,
    });
    const low = walkMap({ rooms, layout: plotted() }, garden({ surfaces: [deck(MAX_OUTDOOR_STEP_MM - 50)] }));
    expect(walk(low, inside, { x: 9500, y: 1450 })).toEqual({ level: 0, heightMm: 150, outdoors: true });
    const high = walkMap({ rooms, layout: plotted() }, garden({ surfaces: [deck(600)] }));
    expect(walk(high, inside, { x: 9500, y: 1450 })).toBeNull();
  });
});

describe('openStretches', () => {
  it('leaves out the gates and splits at the corners', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 3000 },
    ];
    expect(openStretches(line, [[1000, 2000]])).toEqual([
      [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
      ],
      [
        { x: 2000, y: 0 },
        { x: 4000, y: 0 },
      ],
      [
        { x: 4000, y: 0 },
        { x: 4000, y: 3000 },
      ],
    ]);
    expect(openStretches(line, [[-500, 7500]])).toEqual([]);
  });
});
