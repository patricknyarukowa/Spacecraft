import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { area, type Point } from '../geometry/math';
import { buildGeometry } from '../geometry/shapes';
import { canUndo, createHistory, record, undo } from '../history';
import { emptyScene } from '../scene/limits';
import {
  addHouseFloor,
  addRoom,
  coverHouse,
  type HouseDocument,
  houseChanges,
  hasHouseChanges,
  moveItemInHouse,
  moveRoom,
  newRoomKey,
  paintFloor,
  putStair,
  removeHouseFloor,
  removeRoom,
  turnRoom,
  updateFloor,
} from './document';
import { fitFloorsToCeilings } from './floors';
import { placedPolygon } from './place';
import { coverFloor, roofFaces, roofOutline, roofRise, splitIntoRectangles } from './roofs';
import {
  DEFAULT_STAIR,
  holesIn,
  itemsOnStairs,
  polygonInside,
  STAIR_RULES,
  stairPlan,
  stairProblem,
  stepRule,
  stepRuleProblem,
} from './stairs';
import {
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  type HouseFloor,
  type HouseRoof,
  type HouseRoom,
  type HouseStair,
  type QuarterTurn,
  STAIR_TYPES,
} from './types';

function must<T>(value: T | null | undefined): T {
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  return value as T;
}

function room(
  id: string,
  w: number,
  d: number,
  x = 0,
  y = 0,
  level = 0,
  rotationDeg: QuarterTurn = 0,
): HouseRoom {
  return {
    id,
    name: id,
    floorLevel: level,
    x,
    y,
    rotationDeg,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: w, depthMm: d }, 2500, []),
  };
}

const floors = (...heights: number[]): HouseFloor[] =>
  heights.map((heightMm, level) => ({ level, name: `F${level}`, heightMm }));

const stair = (extra: Partial<HouseStair> = {}): HouseStair => ({
  ...DEFAULT_STAIR,
  id: 's1',
  level: 0,
  x: 2500,
  y: 2500,
  ...extra,
});

const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const ok = (edit: { ok: boolean; doc?: HouseDocument; reason?: string }): HouseDocument => {
  expect(edit.reason).toBeUndefined();
  return must(edit.doc);
};
const refused = (edit: { ok: boolean; reason?: string }): string => {
  expect(edit.ok).toBe(false);
  return must(edit.reason);
};

describe('stair step rules', () => {
  it('keeps every riser, going and stride in range for every floor height the house allows', () => {
    for (let h = 2050; h <= 6500; h += 50) {
      const rule = stepRule(h);
      expect(stepRuleProblem(rule)).toBeNull();
      expect(rule.riserMm * rule.risers).toBeCloseTo(h, 6);
      expect(rule.riserMm).toBeGreaterThanOrEqual(STAIR_RULES.minRiserMm);
      expect(rule.riserMm).toBeLessThanOrEqual(STAIR_RULES.maxRiserMm);
      expect(rule.goingMm).toBeGreaterThanOrEqual(STAIR_RULES.minGoingMm);
      expect(rule.goingMm).toBeLessThanOrEqual(STAIR_RULES.maxGoingMm);
    }
  });

  it('refuses steps that rise too much or stride badly', () => {
    expect(stepRuleProblem({ risers: 10, riserMm: 250, goingMm: 220 })).toMatch(/rise 250 mm/);
    expect(stepRuleProblem({ risers: 10, riserMm: 150, goingMm: 220 })).toMatch(/uncomfortable/);
  });

  it.each(STAIR_TYPES)(
    'lays out a %s stair whose treads climb one riser at a time to the floor above',
    (type) => {
      for (const h of [2600, 2800, 3200]) {
        const plan = stairPlan(stair({ type }), h);
        const tops = plan.treads.map((t) => t.topMm);
        expect(tops.length).toBe(plan.rule.risers - 1);
        tops.forEach((top, i) => expect(top).toBeCloseTo((i + 1) * plan.rule.riserMm, 6));
        // The last riser lands on the floor above.
        expect(h - tops[tops.length - 1]).toBeCloseTo(plan.rule.riserMm, 6);
        // Every tread is inside the footprint, and the hole too.
        for (const t of plan.treads) {
          expect(polygonInside(t.outline, plan.footprint, 2)).toBe(true);
        }
        expect(polygonInside(plan.hole, plan.footprint, 2)).toBe(true);
        // The railing runs round the hole except where the stair arrives.
        expect(plan.railings.length).toBe(plan.hole.length - 1);
      }
    },
  );

  it('sizes the footprint from the steps: straight, L, U and spiral', () => {
    const rule = stepRule(2800);
    const treads = rule.risers - 1;
    const straight = stairPlan(stair({ type: 'straight', widthMm: 900 }), 2800);
    expect(straight.widthMm).toBe(900);
    expect(straight.depthMm).toBeCloseTo(treads * rule.goingMm, 6);
    const l = stairPlan(stair({ type: 'l', widthMm: 900 }), 2800);
    expect(l.treads.filter((t) => t.landing)).toHaveLength(1);
    expect(l.widthMm).toBeLessThan(straight.depthMm);
    const u = stairPlan(stair({ type: 'u', widthMm: 900 }), 2800);
    expect(u.widthMm).toBe(2 * 900 + STAIR_RULES.wellMm);
    expect(u.depthMm).toBeLessThan(straight.depthMm);
    const spiral = stairPlan(stair({ type: 'spiral', widthMm: 800 }), 2800);
    expect(spiral.widthMm).toBe(2 * 800 + STAIR_RULES.spiralColumnMm);
  });

  it('cuts a hole long enough for headroom over a straight stair, and the whole well for the others', () => {
    const h = 2800;
    const plan = stairPlan(stair({ type: 'straight', rotationDeg: 0 }), h);
    const holeStartY = Math.min(...plan.hole.map((p) => p.y));
    const footStartY = Math.min(...plan.footprint.map((p) => p.y));
    // Every tread under the slab with less than the headroom is under the hole.
    const underSlab = h - 250;
    for (const t of plan.treads) {
      const startY = Math.min(...t.outline.map((p) => p.y));
      if (t.topMm + STAIR_RULES.headroomMm > underSlab) {
        expect(startY).toBeGreaterThanOrEqual(holeStartY - 1);
      }
    }
    expect(holeStartY).toBeGreaterThan(footStartY);
    const u = stairPlan(stair({ type: 'u' }), h);
    expect(area(u.hole)).toBeCloseTo(area(u.footprint), 0);
  });

  it('turns and mirrors: the footprint keeps its area at every turn, and a left L is the mirror of a right one', () => {
    const base = area(stairPlan(stair({ type: 'l' }), 2800).footprint);
    for (const rotationDeg of [0, 90, 180, 270]) {
      expect(area(stairPlan(stair({ type: 'l', rotationDeg }), 2800).footprint)).toBeCloseTo(base, 3);
    }
    const right = stairPlan(stair({ type: 'l', turn: 'right' }), 2800).treads.at(-1);
    const left = stairPlan(stair({ type: 'l', turn: 'left' }), 2800).treads.at(-1);
    const cx = (t: Point[]) => t.reduce((s, p) => s + p.x, 0) / t.length;
    expect(cx(must(right).outline) - 2500).toBeCloseTo(-(cx(must(left).outline) - 2500), 3);
  });

  it('refuses a stair with no floor above, outside its room, with no room above, at a bad turn or on another stair', () => {
    const below = room('a', 5000, 5000);
    const above = room('b', 5000, 5000, 0, 0, 1);
    const two = floors(2800, 2800);
    expect(stairProblem(stair(), floors(2800), [below], [])).toMatch(/floor above/);
    expect(stairProblem(stair(), two, [below, above], [])).toBeNull();
    expect(stairProblem(stair({ x: 4800 }), two, [below, above], [])).toMatch(/fit inside one room/);
    expect(stairProblem(stair(), two, [below, room('b', 1500, 1500, 0, 0, 1)], [])).toMatch(/room above/);
    expect(stairProblem(stair({ rotationDeg: 45 }), two, [below, above], [])).toMatch(/90 degree/);
    expect(stairProblem(stair({ type: 'spiral', rotationDeg: 40 }), two, [below, above], [])).toMatch(
      /15 degree/,
    );
    expect(stairProblem(stair({ type: 'spiral', rotationDeg: 30 }), two, [below, above], [])).toBeNull();
    const other = stair({ id: 's2', x: 2700 });
    expect(stairProblem(stair(), two, [below, above], [stair(), other])).toMatch(/another stair/);
  });

  it('cuts the hole in the floor the stair arrives on only', () => {
    const two = floors(2800, 2800);
    expect(holesIn(1, two, [stair()])).toHaveLength(1);
    expect(holesIn(0, two, [stair()])).toHaveLength(0);
  });

  it('finds the items standing on a stair or over its hole, not those beside it or hung on a wall', () => {
    const two = floors(2800, 2800);
    const item = (id: string, x: number, y: number, elevationMm = 0): SceneItem => ({
      id,
      catalogueItemId: 'c',
      variant: null,
      position: { x, y, elevationMm },
      rotationDeg: 0,
      dimensionsMm: { w: 600, d: 600, h: 800 },
      locked: false,
    });
    const scene = (...items: SceneItem[]): SceneDocument => ({ ...emptyScene(), items });
    // The default straight stair at (2500, 2500) runs north: its footprint covers x 2050 to 2950.
    const below = room('a', 5000, 5000);
    const onIt = item('on', 2500, 2500);
    const beside = item('beside', 600, 600);
    const shelf = item('shelf', 2500, 2500, 1500);
    expect(itemsOnStairs(below, scene(onIt, beside, shelf), two, [stair()])).toEqual(['on']);
    // Upstairs, a room moved 1000 mm east: the hole is 1000 mm further west in its own terms.
    const above = room('b', 5000, 5000, 1000, 0, 1);
    expect(
      itemsOnStairs(above, scene(item('over', 1500, 3500), item('clear', 4000, 600)), two, [stair()]),
    ).toEqual(['over']);
    expect(itemsOnStairs(below, scene(onIt), two, [])).toEqual([]);
  });
});

describe('fitting floors to ceilings', () => {
  it('raises only the floors whose rooms no longer fit, as far as the tallest floor allows', () => {
    const tall = (level: number, ceilingMm: number): HouseRoom => ({
      ...room(`r${level}`, 3000, 3000, 0, 0, level),
      geometry: buildGeometry({ kind: 'rectangle', widthMm: 3000, depthMm: 3000 }, ceilingMm, []),
    });
    const { floors: fitted, raised } = fitFloorsToCeilings(floors(2800, 2800, 2800), [
      tall(0, 2500),
      tall(1, 3000),
      tall(2, 6400),
    ]);
    expect(fitted.map((f) => f.heightMm)).toEqual([2800, 3250, 6500]);
    expect(raised.map((f) => f.level)).toEqual([1, 2]);
    expect(fitFloorsToCeilings(floors(2800), [tall(0, 2550)]).raised).toEqual([]);
  });
});

describe('roofs', () => {
  const roof = (type: HouseRoof['type'], extra: Partial<HouseRoof> = {}): HouseRoof => ({
    id: 'r1',
    level: 0,
    type,
    x: 0,
    y: 0,
    widthMm: 8000,
    depthMm: 6000,
    rotationDeg: 0,
    pitchDeg: 30,
    overhangMm: 300,
    ...extra,
  });

  it('rises half the depth at the pitch, a shed the full depth, and a flat roof by its thickness', () => {
    const t = Math.tan(Math.PI / 6);
    expect(roofRise(roof('gable'))).toBeCloseTo(3000 * t, 6);
    expect(roofRise(roof('shed'))).toBeCloseTo(6000 * t, 6);
    expect(roofRise(roof('flat'))).toBe(150);
  });

  it('builds each shape with its ridge at the rise and its eaves below the wall tops by the overhang', () => {
    const base = 2800;
    const t = Math.tan(Math.PI / 6);
    for (const type of ['gable', 'hip', 'pyramid'] as const) {
      const faces = roofFaces(roof(type), base);
      const zs = faces.filter((f) => f.kind === 'roof').flatMap((f) => f.points.map((p) => p.z));
      expect(Math.max(...zs)).toBeCloseTo(base + 3000 * t, 6);
      expect(Math.min(...zs)).toBeCloseTo(base - 300 * t, 6);
    }
    expect(roofFaces(roof('gable'), base).filter((f) => f.kind === 'gable')).toHaveLength(2);
    expect(roofFaces(roof('hip'), base).filter((f) => f.kind === 'gable')).toHaveLength(0);
    expect(roofFaces(roof('hip'), base)).toHaveLength(4);
    // A hip's ridge is as long as the width exceeds the depth.
    const ridge = roofFaces(roof('hip'), base)
      .flatMap((f) => f.points)
      .filter((p) => Math.abs(p.z - (base + 3000 * t)) < 1e-6);
    expect(Math.max(...ridge.map((p) => p.x)) - Math.min(...ridge.map((p) => p.x))).toBeCloseTo(2000, 6);
  });

  it('turns a quarter turn: the outline swaps its sides', () => {
    const outline = roofOutline(roof('gable', { rotationDeg: 90, x: 1000, y: 2000 }));
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6600, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(8600, 6);
  });

  it('splits a rectangle into 1 piece, an L or T into 2 and a U into 3, covering exactly the outline', () => {
    const cases: Array<[string, Point[][], number]> = [
      ['rectangle', [box(0, 0, 6000, 4000)], 1],
      ['L', [box(0, 0, 6000, 3000), box(0, 3000, 3000, 6000)], 2],
      ['T', [box(0, 3000, 9000, 6000), box(3000, 0, 6000, 3000)], 2],
      ['U', [box(0, 0, 9000, 3000), box(0, 3000, 3000, 7000), box(6000, 3000, 9000, 7000)], 3],
    ];
    for (const [, outlines, pieces] of cases) {
      const rects = splitIntoRectangles(outlines);
      expect(rects).toHaveLength(pieces);
      const covered = rects.reduce((s, r) => s + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
      expect(covered).toBeCloseTo(
        outlines.reduce((s, o) => s + area(o), 0),
        0,
      );
    }
  });

  it('leaves out the area under the floor above', () => {
    const rects = splitIntoRectangles([box(0, 0, 8000, 4000)], [box(0, 0, 4000, 4000)]);
    expect(rects).toEqual([{ x0: 4000, y0: 0, x1: 8000, y1: 4000 }]);
  });

  it('covers a floor to the walls’ outside faces, ridges along the longer side, with fresh ids', () => {
    const rooms = [room('a', 6000, 3000), room('b', 3000, 3000, 0, 3100)];
    let n = 0;
    const roofs = coverFloor(rooms, 0, 'gable', () => `r${++n}`);
    expect(roofs.map((r) => r.id)).toEqual(['r1', 'r2']);
    const outline = roofs.reduce((s, r) => s + r.widthMm * r.depthMm, 0);
    // Room a's outside is 6200 × 3200 and b's 3200 × 3200, overlapping 100 mm where they share a wall.
    expect(outline).toBeCloseTo(6200 * 3200 + 3200 * 3200 - 3200 * 100, -3);
    for (const r of roofs) {
      expect(r.widthMm).toBeGreaterThanOrEqual(r.depthMm);
      expect(r.pitchDeg).toBe(35);
    }
    expect(coverFloor(rooms, 1, 'flat', () => 'x')).toEqual([]);
  });
});

describe('the house document', () => {
  const sofa: SceneItem = {
    id: 'i1',
    catalogueItemId: '00000000-0000-0000-0000-000000000001',
    variant: null,
    position: { x: 1000, y: 1000, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: 800, d: 800, h: 800 },
    locked: false,
  };
  const scene = (...items: SceneItem[]): SceneDocument => ({ ...emptyScene(), items });
  const house = (): HouseDocument => ({
    layout: { schemaVersion: 1, floors: floors(2800), stairs: [], roofs: [] },
    rooms: [room('a', 4000, 3000), room('b', 3000, 3000, 4100, 0)],
    scenes: { a: scene(sofa), b: scene() },
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
  });

  it('adds a room with a new key, and refuses one that overlaps', () => {
    const doc = house();
    const key = newRoomKey(doc);
    expect(key).toBe('new-1');
    const added = ok(addRoom(doc, room(key, 2000, 2000, 0, 3100), scene()));
    expect(newRoomKey(added)).toBe('new-2');
    expect(refused(addRoom(doc, room('new-1', 2000, 2000, 1000, 1000), scene()))).toMatch(/would overlap a/);
  });

  it('adds the floor a room is put on, and refuses a ceiling too tall for its floor', () => {
    const upstairs = ok(addRoom(house(), room('new-1', 3000, 3000, 0, 0, 1), scene()));
    expect(upstairs.layout.floors.map((f) => f.level)).toEqual([0, 1]);
    expect(refused(updateFloor(upstairs, 0, { heightMm: 2600 }))).toMatch(/too tall/);
    expect(ok(updateFloor(upstairs, 0, { heightMm: 2750 })).layout.floors[0].heightMm).toBe(2750);
  });

  it('moves and turns rooms, refusing overlaps, and turns about the room’s centre', () => {
    const doc = house();
    expect(refused(moveRoom(doc, 'b', 3000, 0))).toMatch(/b would overlap a/);
    const turned = ok(turnRoom(ok(moveRoom(doc, 'b', 8000, 0)), 'b'));
    const b = must(turned.rooms.find((r) => r.id === 'b'));
    expect(b.rotationDeg).toBe(90);
    const centre = (poly: Point[]) => ({
      x: (Math.min(...poly.map((p) => p.x)) + Math.max(...poly.map((p) => p.x))) / 2,
      y: (Math.min(...poly.map((p) => p.y)) + Math.max(...poly.map((p) => p.y))) / 2,
    });
    expect(centre(placedPolygon(b))).toEqual({ x: 9500, y: 1500 });
  });

  it('moves furniture into the next room as one undo step', () => {
    let history = createHistory(house());
    const moved = moveItemInHouse(history.present, 'a', 'i1', { x: 5500, y: 1500 }, 0);
    expect(moved.ok && moved.roomId).toBe('b');
    history = record(history, ok(moved));
    expect(history.present.scenes['a'].items).toHaveLength(0);
    expect(history.present.scenes['b'].items).toHaveLength(1);
    history = undo(history);
    expect(history.present.scenes['a'].items).toHaveLength(1);
    expect(canUndo(history)).toBe(false);
    expect(refused(moveItemInHouse(house(), 'a', 'i1', { x: 4050, y: 1500 }, 0))).toMatch(/inside the rooms/);
  });

  it('paints every room on the floor in one step', () => {
    const doc = ok(paintFloor(house(), 0, { kind: 'paint', colour: '#aabbcc', sheen: 'matte' }));
    expect(doc.scenes['a'].finishes.wallDefault.colour).toBe('#AABBCC');
    expect(doc.scenes['b'].finishes.wallDefault.colour).toBe('#AABBCC');
  });

  it('places a stair only where it fits, and removing its room above removes it', () => {
    const doc = ok(addRoom(ok(addHouseFloor(house(), 'above')), room('new-1', 4000, 3000, 0, 0, 1), scene()));
    expect(refused(putStair(doc, stair({ x: 2000, y: 1500 })))).toMatch(/fit inside one room/);
    const withStair = ok(putStair(doc, stair({ type: 'u', x: 2000, y: 1500 })));
    expect(withStair.layout.stairs).toHaveLength(1);
    expect(refused(removeHouseFloor(withStair, 1))).toMatch(/empty top or bottom floor/);
    expect(ok(removeRoom(withStair, 'new-1')).layout.stairs).toHaveLength(0);
  });

  it('covers a floor, replacing its roof pieces', () => {
    const once = ok(coverHouse(house(), 0, 'hip'));
    expect(once.layout.roofs.map((r) => r.id)).toEqual(['r1']);
    expect(once.layout.roofs[0].widthMm).toBe(7300);
    const twice = ok(coverHouse(once, 0, 'flat'));
    expect(twice.layout.roofs).toHaveLength(1);
    expect(twice.layout.roofs[0].type).toBe('flat');
    expect(refused(coverHouse(house(), 3, 'flat'))).toMatch(/no rooms/);
  });

  it('lists what a save must send', () => {
    const saved = house();
    expect(hasHouseChanges(houseChanges(saved, saved))).toBe(false);
    let doc = ok(addRoom(saved, room('new-1', 2000, 2000, 0, 3100), scene()));
    doc = ok(moveRoom(doc, 'b', 4100, -500));
    doc = ok(removeRoom(doc, 'a'));
    doc = ok(coverHouse(doc, 0, 'flat'));
    const changes = houseChanges(saved, doc);
    expect(changes).toEqual({
      layout: true,
      finishes: false,
      garden: false,
      created: ['new-1'],
      deleted: ['a'],
      rooms: ['b'],
      scenes: ['new-1'],
    });
  });
});
