import type { SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import { emptyScene } from '../scene/limits';
import {
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  type GardenPool,
  type HousePlot,
  type HouseRoom,
  OUTDOOR_LIMITS,
} from './types';
import {
  GARDEN,
  type HouseDocument,
  houseChanges,
  inGarden,
  moveItemInHouse,
  putGardenShape,
  setGround,
  setPlotOutline,
} from './document';
import {
  addGardenItem,
  gardenWarnings,
  moveGardenElement,
  nextGardenId,
  poolOutline,
  putGardenElement,
  removeGardenElement,
  scatterRocks,
} from './garden';
import {
  addHill,
  flattenArea,
  groundCellMm,
  groundGrid,
  heightAt,
  naturalHeight,
  setHeightPoint,
  slopeAt,
  smoothGround,
  tiltPlot,
} from './ground';
import { isSimpleOutline, lineLength, outlineErrors, PLOT_WORDS, pointAlong } from './outline';
import { placedPolygon } from './place';
import {
  addPlotCorner,
  emptyPlot,
  firstPlotOutline,
  housePad,
  isAxisRectangle,
  movePlotCorner,
  movePlotSide,
  onPlot,
  plotAreaM2,
  rectangle,
  removePlotCorner,
  resizePlotRectangle,
  sideLengths,
  withPlot,
} from './plot';
import { validateGarden, validateHouseLayout } from './validate';

function must<T>(value: T | null | undefined): T {
  expect(value).toBeDefined();
  expect(value).not.toBeNull();
  return value as T;
}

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

const sloped = (outline = rectangle(-20000, -20000, 20000, 20000)): HousePlot => ({
  outline,
  ground: { mode: 'sloped', points: [], cover: 'grass', areas: [] },
});

const tree = (id: string, x: number, y: number, extra: Partial<SceneItem> = {}): SceneItem => ({
  id,
  catalogueItemId: 'tree',
  variant: null,
  position: { x, y, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 1000, d: 1000, h: 3000 },
  locked: false,
  ...extra,
});

describe('outlines', () => {
  it('measures and walks along a line', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 3000, y: 0 },
      { x: 3000, y: 4000 },
    ];
    expect(lineLength(line)).toBe(7000);
    const at = pointAlong(line, 5000);
    expect(at.point).toEqual({ x: 3000, y: 2000 });
    expect(at.angle).toBeCloseTo(Math.PI / 2);
  });

  it('tells a simple outline from a bow tie', () => {
    expect(isSimpleOutline(rectangle(0, 0, 1000, 1000))).toBe(true);
    expect(
      isSimpleOutline([
        { x: 0, y: 0 },
        { x: 1000, y: 1000 },
        { x: 1000, y: 0 },
        { x: 0, y: 1000 },
      ]),
    ).toBe(false);
    expect(outlineErrors(rectangle(0, 0, 1000, 1000), PLOT_WORDS)).toEqual([]);
  });
});

describe('the plot', () => {
  it('starts 5 m outside the walls of every room, on 100 mm', () => {
    const rooms = [room('a', 4000, 3000), room('b', 3000, 3000, 4100, 0, 1)];
    const outline = firstPlotOutline(rooms);
    const corners = rooms.flatMap(placedPolygon);
    const minX = Math.min(...corners.map((p) => p.x));
    const maxX = Math.max(...corners.map((p) => p.x));
    expect(isAxisRectangle(outline)).toBe(true);
    expect(outline[0].x).toBeLessThanOrEqual(minX - 5000);
    expect(outline[1].x).toBeGreaterThanOrEqual(maxX + 5000);
    expect(outline.every((p) => p.x % 100 === 0 && p.y % 100 === 0)).toBe(true);
  });

  it('is 10 by 10 m round the origin with no rooms', () => {
    expect(firstPlotOutline([])).toEqual(rectangle(-5000, -5000, 5000, 5000));
    expect(plotAreaM2(firstPlotOutline([]))).toBe(100);
  });

  it('gets an outline on open only when it has none, as layout version 2', () => {
    const layout = { schemaVersion: 1 as const, floors: [], stairs: [], roofs: [] };
    const opened = withPlot(layout, []);
    expect(opened.schemaVersion).toBe(2);
    expect(opened.plot?.outline).toHaveLength(4);
    expect(opened.plot?.ground.mode).toBe('flat');
    const kept = withPlot(
      { ...opened, plot: { ...must(opened.plot), outline: rectangle(0, 0, 2000, 2000) } },
      [],
    );
    expect(kept.plot?.outline).toEqual(rectangle(0, 0, 2000, 2000));
  });

  it('moves a corner on 100 mm and squares it up with its neighbours', () => {
    const square = rectangle(0, 0, 10000, 10000);
    expect(movePlotCorner(square, 2, { x: 12240, y: 10180 })[2]).toEqual({ x: 12200, y: 10000 });
    expect(movePlotCorner(square, 2, { x: 10250, y: 14000 })[2]).toEqual({ x: 10000, y: 14000 });
  });

  it('adds a corner halfway along a side and removes one', () => {
    const square = rectangle(0, 0, 10000, 10000);
    const more = addPlotCorner(square, 0);
    expect(more).toHaveLength(5);
    expect(more[1]).toEqual({ x: 5000, y: 0 });
    expect(removePlotCorner(more, 1)).toEqual(square);
  });

  it('moves a side outward along its normal', () => {
    const square = rectangle(0, 0, 10000, 10000);
    const wider = movePlotSide(square, 1, 2000);
    expect(wider[1]).toEqual({ x: 12000, y: 0 });
    expect(wider[2]).toEqual({ x: 12000, y: 10000 });
    expect(sideLengths(wider)).toEqual([12000, 10000, 12000, 10000]);
  });

  it('takes a typed size, centred where it was', () => {
    expect(resizePlotRectangle(rectangle(0, 0, 10000, 10000), 20000, 30000)).toEqual(
      rectangle(-5000, -10000, 15000, 20000),
    );
  });

  it('counts anywhere as on the plot until it has an outline', () => {
    expect(onPlot(null, { x: 1e6, y: 0 })).toBe(true);
    expect(onPlot(emptyPlot(), { x: 1e6, y: 0 })).toBe(true);
    expect(onPlot(sloped(), { x: 0, y: 0 })).toBe(true);
    expect(onPlot(sloped(), { x: 25000, y: 0 })).toBe(false);
  });
});

describe('the ground', () => {
  it('uses cells of at least 500 mm and at most 128 a side', () => {
    expect(groundCellMm(10000)).toBe(500);
    expect(groundCellMm(500000)).toBe(4000);
    expect(Math.ceil(500000 / groundCellMm(500000))).toBeLessThanOrEqual(OUTDOOR_LIMITS.maxGroundCells);
  });

  it('is level at 0 when flat, whatever its points say', () => {
    const plot: HousePlot = {
      ...sloped(),
      ground: { ...sloped().ground, mode: 'flat', points: [{ id: 'h1', x: 0, y: 0, heightMm: 5000 }] },
    };
    const grid = groundGrid(plot);
    expect(grid.sloped).toBe(false);
    expect(heightAt(grid, { x: 0, y: 0 })).toBe(0);
  });

  it('passes through its points and stays between them', () => {
    const points = [
      { id: 'h1', x: -20000, y: 0, heightMm: 0 },
      { id: 'h2', x: 20000, y: 0, heightMm: 4000 },
    ];
    expect(naturalHeight(points, { x: 20000, y: 0 })).toBe(4000);
    expect(naturalHeight(points, { x: 0, y: 0 })).toBeCloseTo(2000);
    const grid = groundGrid({ ...sloped(), ground: { ...sloped().ground, points } });
    const h = heightAt(grid, { x: 10000, y: 5000 });
    expect(h).toBeGreaterThan(2000);
    expect(h).toBeLessThan(4000);
  });

  it('lets a hill shape only the ground round it, not the ground by the house', () => {
    // Corners at 0 and a 3 m hill 6 m across at the far corner of a 40 m plot.
    const flat = rectangle(-20000, -20000, 20000, 20000).map((c, i) => ({ id: `c${i}`, ...c, heightMm: 0 }));
    const plot = { ...sloped(), ground: { ...sloped().ground, points: flat } };
    const hill = addHill(plot, { x: 14000, y: 14000 }, 3000, 3000);
    if (!hill.ok) throw new Error(hill.reason);
    const grid = groundGrid({ ...plot, ground: { ...plot.ground, points: hill.points } });
    expect(heightAt(grid, { x: 14000, y: 14000 })).toBeCloseTo(3000, 0);
    expect(Math.abs(heightAt(grid, { x: 0, y: 0 }))).toBeLessThan(20);
  });

  it('has no seams where the nearest points change', () => {
    // 40 points scattered over 20 m with heights up to 2.5 m, sampled every 10 mm along a line.
    const points = Array.from({ length: 40 }, (_, i) => ({
      id: `h${i}`,
      x: ((i * 7919) % 20000) - 10000,
      y: ((i * 104729) % 20000) - 10000,
      heightMm: (i * 613) % 2500,
    }));
    let before = naturalHeight(points, { x: -10000, y: 1234 });
    let worst = 0;
    for (let x = -9990; x <= 10000; x += 10) {
      const h = naturalHeight(points, { x, y: 1234 });
      worst = Math.max(worst, Math.abs(h - before));
      before = h;
    }
    // A smooth surface changes a few millimetres in 10 mm; a point joining or leaving the nearest unweighted jumps.
    expect(worst).toBeLessThan(15);
    // Two points far apart: a smooth blend from one to the other across the plot.
    const two = [
      { id: 'h1', x: -20000, y: 0, heightMm: 0 },
      { id: 'h2', x: 20000, y: 0, heightMm: 4000 },
    ];
    const grid = groundGrid({ ...sloped(), ground: { ...sloped().ground, points: two } });
    expect(heightAt(grid, { x: 0, y: 0 })).toBeCloseTo(2000);
  });

  it('works out the largest grid from the most points quickly enough to redraw while editing', () => {
    const points = Array.from({ length: 400 }, (_, i) => ({
      id: `h${i}`,
      x: -63000 + (i % 20) * 6600,
      y: -63000 + Math.floor(i / 20) * 6600,
      heightMm: (i * 37) % 3000,
    }));
    const big = {
      ...sloped(rectangle(-64000, -64000, 64000, 64000)),
      ground: { ...sloped().ground, points },
    };
    const started = performance.now();
    const grid = groundGrid(big);
    expect(grid.cols).toBe(128);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('keeps the house pad level at 0, 1 m past the walls', () => {
    const rooms = [room('a', 4000, 3000), room('up', 4000, 3000, 0, 0, 1)];
    const pad = housePad(rooms);
    expect(pad).toHaveLength(1);
    const points = [{ id: 'h1', x: 0, y: 0, heightMm: 3000 }];
    const grid = groundGrid({ ...sloped(), ground: { ...sloped().ground, points } });
    expect(heightAt(grid, { x: 2000, y: 1500 }, pad)).toBe(0);
    expect(heightAt(grid, { x: -900, y: 1500 }, pad)).toBe(0);
    expect(heightAt(grid, { x: -8000, y: 1500 }, pad)).toBeGreaterThan(0);
    // Just past the pad the natural ground begins: a step (the retaining edge), not a ramp across a cell.
    expect(heightAt(grid, { x: -1200, y: 1500 }, pad)).toBeCloseTo(3000, 6);
  });

  it('tilts the plot through the house, falling towards the direction given', () => {
    const tilted = tiltPlot(sloped(), 0, 0.1, { x: 0, y: 0 });
    expect(tilted.ok).toBe(true);
    if (!tilted.ok) return;
    const east = must(tilted.points.find((p) => p.x === 20000 && p.y === -20000));
    const west = must(tilted.points.find((p) => p.x === -20000 && p.y === -20000));
    expect(east.heightMm).toBe(-2000);
    expect(west.heightMm).toBe(2000);
    const grid = groundGrid({ ...sloped(), ground: { ...sloped().ground, points: tilted.points } });
    expect(slopeAt(grid, { x: 0, y: 0 })).toBeGreaterThan(0.02);
  });

  it('raises a hill with its rim on today’s ground, and a hollow below it', () => {
    const hill = addHill(sloped(), { x: 0, y: 0 }, 5000, 3000);
    expect(hill.ok).toBe(true);
    if (!hill.ok) return;
    const top = must(hill.points.find((p) => p.x === 0 && p.y === 0));
    expect(top.heightMm).toBe(3000);
    expect(hill.points.filter((p) => p.heightMm === 0).length).toBeGreaterThanOrEqual(8);
    const hollow = addHill(sloped(), { x: 0, y: 0 }, 5000, -2000);
    expect(hollow.ok && hollow.points.find((p) => p.x === 0 && p.y === 0)?.heightMm).toBe(-2000);
    expect(addHill(sloped(), { x: 0, y: 0 }, 500, 3000).ok).toBe(false);
  });

  it('flattens an area: the points inside go and a level ring replaces them', () => {
    const plot = {
      ...sloped(),
      ground: { ...sloped().ground, points: [{ id: 'h1', x: 100, y: 100, heightMm: 4000 }] },
    };
    const flat = flattenArea(plot, { x: 0, y: 0 }, 3000, 500);
    expect(flat.ok).toBe(true);
    if (!flat.ok) return;
    expect(flat.points.some((p) => p.id === 'h1')).toBe(false);
    expect(flat.points.every((p) => p.heightMm === 500)).toBe(true);
    expect(new Set(flat.points.map((p) => p.id)).size).toBe(flat.points.length);
  });

  it('smooths a sharp bump', () => {
    const points = [
      { id: 'a', x: 0, y: 0, heightMm: 0 },
      { id: 'b', x: 1000, y: 0, heightMm: 4000 },
      { id: 'c', x: 2000, y: 0, heightMm: 0 },
    ];
    const smooth = smoothGround(points);
    expect(smooth.ok && smooth.points[1].heightMm).toBeLessThan(4000);
  });

  it('places or moves single points, and refuses past 400', () => {
    const one = setHeightPoint([], { x: 0, y: 0 }, 70000);
    expect(one.ok && one.points[0]).toEqual({ id: 'h1', x: 0, y: 0, heightMm: 50000 });
    const moved = setHeightPoint(one.ok ? one.points : [], { x: 200, y: 0 }, 1000);
    expect(moved.ok && moved.points).toHaveLength(1);
    const full = Array.from({ length: 400 }, (_, i) => ({ id: `h${i + 1}`, x: i * 1000, y: 0, heightMm: 0 }));
    const refused = setHeightPoint(full, { x: 0, y: 5000 }, 0);
    expect(refused).toEqual({ ok: false, reason: 'A plot has at most 400 height points.' });
  });
});

describe('the layout and garden limits that are too bulky for the shared cases', () => {
  const layout = (plot: HousePlot) => ({
    schemaVersion: 2 as const,
    floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
    stairs: [],
    roofs: [],
    plot,
  });

  it('refuses a 401st height point and a 51st ground area', () => {
    const points = Array.from({ length: 401 }, (_, i) => ({ id: `h${i}`, x: i * 100, y: 0, heightMm: 0 }));
    expect(validateHouseLayout(layout({ ...sloped(), ground: { ...sloped().ground, points } }))[0]).toBe(
      'A plot has at most 400 height points.',
    );
    const areas = Array.from({ length: 51 }, (_, i) => ({
      id: `a${i}`,
      cover: 'sand' as const,
      outline: rectangle(0, 0, 1000, 1000),
    }));
    expect(validateHouseLayout(layout({ ...sloped(), ground: { ...sloped().ground, areas } }))[0]).toBe(
      'A plot has at most 50 ground areas.',
    );
  });

  it('refuses a 201st surface and a 401st item', () => {
    const surfaces = Array.from({ length: 201 }, (_, i) => ({
      id: `s${i}`,
      material: 'lawn' as const,
      outline: rectangle(0, 0, 1000, 1000),
      raisedMm: 0,
      edging: false,
    }));
    expect(validateGarden({ ...EMPTY_GARDEN, surfaces }, () => undefined)[0]).toBe(
      'A garden has at most 200 surfaces.',
    );
    const items = Array.from({ length: 401 }, (_, i) => tree(`g${i}`, 0, 0));
    expect(validateGarden({ ...EMPTY_GARDEN, items }, () => undefined)[0]).toBe(
      'A garden has at most 400 items.',
    );
  });
});

describe('the garden', () => {
  it('gives each kind its own id prefix, never reusing a gate id', () => {
    let garden = putGardenElement(EMPTY_GARDEN, 'paths', {
      id: nextGardenId(EMPTY_GARDEN, 'paths'),
      material: 'gravel',
      points: [
        { x: 0, y: 0 },
        { x: 3000, y: 0 },
      ],
      widthMm: 900,
    });
    expect(garden.paths[0].id).toBe('pa1');
    garden = putGardenElement(garden, 'fences', {
      id: 'fe1',
      style: 'picket',
      points: [
        { x: 0, y: 0 },
        { x: 5000, y: 0 },
      ],
      heightMm: 1200,
      colour: '#FFFFFF',
      gates: [{ id: 'ga1', type: 'single', atMm: 2500, widthMm: 1000 }],
    });
    expect(nextGardenId(garden, 'gates')).toBe('ga2');
    expect(nextGardenId(garden, 'paths')).toBe('pa2');
    expect(removeGardenElement(garden, 'paths', 'pa1').paths).toEqual([]);
  });

  it('moves a whole element', () => {
    const path = {
      id: 'pa1',
      material: 'gravel' as const,
      points: [
        { x: 0, y: 0 },
        { x: 1000, y: 0 },
      ],
      widthMm: 900,
    };
    expect(moveGardenElement('paths', path, 500, -200).points[1]).toEqual({ x: 1500, y: -200 });
  });

  const pool = (extra: Partial<GardenPool> = {}): GardenPool => ({
    id: 'po1',
    kind: 'pool',
    shape: 'rectangle',
    x: 0,
    y: 0,
    widthMm: 4000,
    lengthMm: 8000,
    rotationDeg: 0,
    outline: [],
    depthMm: 1200,
    deepEndMm: null,
    surroundMm: 0,
    surround: 'concrete',
    rimMm: 0,
    ...extra,
  });

  it('outlines rectangle, rounded, oval and turned pools', () => {
    expect(poolOutline(pool())).toEqual(rectangle(-2000, -4000, 2000, 4000));
    expect(poolOutline(pool({ shape: 'oval' }))).toHaveLength(32);
    const rounded = poolOutline(pool({ shape: 'rounded' }));
    expect(Math.max(...rounded.map((p) => p.x))).toBeCloseTo(2000);
    const turned = poolOutline(pool({ rotationDeg: 90 }));
    expect(Math.max(...turned.map((p) => p.x))).toBeCloseTo(4000);
  });

  it('scatters the same rocks every time, all inside the area', () => {
    const area = rectangle(0, 0, 6000, 6000);
    const rocks = [
      { catalogueItemId: 'rock', widthMm: 600, depthMm: 500, heightMm: 400, minScale: 0.5, maxScale: 2 },
    ];
    const a = scatterRocks(area, rocks);
    expect(a.length).toBeGreaterThan(5);
    expect(scatterRocks(area, rocks)).toEqual(a);
    expect(
      a.every((r) => r.position.x > 0 && r.position.x < 6000 && r.position.y > 0 && r.position.y < 6000),
    ).toBe(true);
    expect(a.every((r) => r.dimensionsMm.w >= 300 && r.dimensionsMm.w <= 1200)).toBe(true);
    expect(scatterRocks(area, [])).toEqual([]);
  });

  it('warns about overlaps, items in pools and anything past the plot', () => {
    const garden = {
      ...EMPTY_GARDEN,
      pools: [pool({ x: 10000 })],
      items: [
        tree('g1', 0, 0),
        tree('g2', 300, 0),
        tree('g3', 10000, 0),
        tree('g4', 25000, 0),
        tree('g5', -5000, 0),
      ],
    };
    const warned = gardenWarnings(garden, sloped());
    expect([...warned].sort()).toEqual(['g1', 'g2', 'g3', 'g4']);
    expect(gardenWarnings(garden, sloped(), (id) => id === 'tree').has('g3')).toBe(false);
  });

  it('refuses the 401st item', () => {
    const items = Array.from({ length: 400 }, (_, i) => tree(`g${i + 1}`, 0, 0));
    expect(addGardenItem({ ...EMPTY_GARDEN, items }, tree('x', 0, 0))).toBeNull();
    expect(addGardenItem(EMPTY_GARDEN, tree('x', 400000, 0))?.garden.items[0].position.x).toBe(300000);
  });
});

describe('the house document outdoors', () => {
  const sofa = tree('i1', 1000, 1000, { catalogueItemId: 'sofa' });
  const house = (): HouseDocument => ({
    layout: {
      schemaVersion: 2,
      floors: [
        { level: 0, name: 'Ground', heightMm: 2800 },
        { level: 1, name: 'First', heightMm: 2800 },
      ],
      stairs: [],
      roofs: [],
      plot: sloped(),
    },
    rooms: [room('a', 4000, 3000), room('up', 4000, 3000, 0, 0, 1)],
    scenes: {
      a: { ...emptyScene(), items: [sofa] },
      up: { ...emptyScene(), items: [{ ...sofa, id: 'i1' }] },
    },
    finishes: DEFAULT_HOUSE_FINISHES,
    garden: EMPTY_GARDEN,
  });

  it('carries furniture out of a ground-floor room onto the plot, and back in', () => {
    const out = moveItemInHouse(house(), 'a', 'i1', { x: 8000, y: 1000 }, 30);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.roomId).toBe(GARDEN);
    expect(out.doc.scenes['a'].items).toEqual([]);
    expect(out.doc.garden.items[0]).toMatchObject({
      id: 'g1',
      position: { x: 8000, y: 1000 },
      rotationDeg: 30,
    });
    expect(houseChanges(house(), out.doc).garden).toBe(true);

    const along = moveItemInHouse(out.doc, GARDEN, 'g1', { x: 9000, y: 2000 }, 45);
    expect(along.ok && along.doc.garden.items[0].position).toMatchObject({ x: 9000, y: 2000 });

    const back = moveItemInHouse(out.doc, GARDEN, 'g1', { x: 2000, y: 1500 }, 0);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.roomId).toBe('a');
    expect(back.doc.garden.items).toEqual([]);
    expect(back.doc.scenes['a'].items).toHaveLength(1);
  });

  it('keeps furniture upstairs and on the plot', () => {
    expect(moveItemInHouse(house(), 'up', 'i1', { x: 8000, y: 1000 }, 0)).toEqual({
      ok: false,
      reason: 'Upstairs, furniture stays inside the rooms.',
    });
    expect(moveItemInHouse(house(), 'a', 'i1', { x: 30000, y: 0 }, 0)).toEqual({
      ok: false,
      reason: 'Furniture stays inside the rooms or on the plot.',
    });
  });

  it('knows where the garden is: on the plot, outside the walls, once the plot has an outline', () => {
    expect(inGarden(house(), { x: 2000, y: 1500 })).toBe(false);
    expect(inGarden(house(), { x: 4050, y: 1500 })).toBe(false);
    expect(inGarden(house(), { x: -50, y: 1500 })).toBe(false);
    const plotless = { ...house(), layout: { ...house().layout, plot: null } };
    expect(inGarden(plotless, { x: 8000, y: 1500 })).toBe(false);
    expect(moveItemInHouse(plotless, 'a', 'i1', { x: 8000, y: 1000 }, 0)).toEqual({
      ok: false,
      reason: 'Furniture stays inside the rooms.',
    });
    expect(inGarden(house(), { x: 8000, y: 1500 })).toBe(true);
    expect(inGarden(house(), { x: 30000, y: 1500 })).toBe(false);
  });

  it('edits the plot and ground through the layout rules', () => {
    const smaller = setPlotOutline(house(), rectangle(-10000, -10000, 10000, 10000));
    expect(smaller.ok && smaller.doc.layout.plot?.outline).toEqual(rectangle(-10000, -10000, 10000, 10000));
    expect(setPlotOutline(house(), rectangle(0, 0, 500, 500))).toEqual({
      ok: false,
      reason: 'Each side of the plot is at least 1000 mm.',
    });
    const rocky = setGround(house(), { cover: 'rock' });
    expect(rocky.ok && rocky.doc.layout.plot?.ground.cover).toBe('rock');
  });

  it('refuses a garden shape the server would refuse', () => {
    const bad = putGardenShape(house(), 'paths', {
      id: 'pa1',
      material: 'gravel',
      points: [{ x: 0, y: 0 }],
      widthMm: 900,
    });
    expect(bad).toEqual({ ok: false, reason: 'A path has 2 to 64 points.' });
  });
});
