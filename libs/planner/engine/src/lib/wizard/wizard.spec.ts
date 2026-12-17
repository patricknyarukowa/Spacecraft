import type { RoomGeometry, SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import type { RoomShape } from '../geometry/build';
import { wallFrames } from '../geometry/edit';
import { validateGeometry } from '../geometry/validate';
import { FLOOR_MATERIAL_IDS } from '../scene/floor-materials';
import {
  footprint,
  footprintsOverlap,
  insideRoom,
  itemFootprint,
  layoutWarnings,
  roomPolygon,
} from '../scene/layout';
import { emptyScene } from '../scene/limits';
import { validateScene } from '../scene/validate';
import { wizardDesign } from './design';
import { furnishRoom, seedCatalogue, wizardCatalogue, type FurnishResult } from './furnish';
import { applyLook, WIZARD_LOOKS, wizardLook } from './looks';
import { WIZARD_ROOM_TYPES, WIZARD_RULES, type WizardLevel, type WizardRoomType } from './rules';
import { SEED_ITEMS } from './seed-items.generated';
import {
  defaultWizardOpenings,
  floorAreaM2,
  oppositeWallId,
  wizardOutline,
  wizardRoom,
  wizardSizeProblems,
} from './wizard-room';

// These checks work the rules out again from the geometry, independently of furnish.ts, so a bug there can't hide
// itself: PLAN 19.6.
const DOORWAY_MM = 900;
const WINDOW_DEPTH_MM = 500;
const WALKWAY_TOP_MM = 1200;

function room(shape: RoomShape, w: number, l: number, ceiling = 2500): RoomGeometry {
  const outline = wizardOutline(shape, w, l, ceiling);
  const made = wizardRoom({
    shape,
    widthMm: w,
    lengthMm: l,
    ceilingHeightMm: ceiling,
    ...defaultWizardOpenings(outline),
  });
  expect(made.problems).toEqual([]);
  return made.geometry;
}

function furnish(
  type: WizardRoomType,
  geometry: RoomGeometry,
  level: WizardLevel = 'full',
  seed = 1,
): FurnishResult {
  return furnishRoom({
    roomType: type,
    geometry,
    level,
    seed,
    catalogue: seedCatalogue(),
    scene: emptyScene(),
  });
}

const flat = (i: SceneItem) => i.position.elevationMm === 0 && i.dimensionsMm.h <= 30;
const bottom = (i: SceneItem) => i.position.elevationMm;
const top = (i: SceneItem) => i.position.elevationMm + i.dimensionsMm.h;

/** The floor in front of each opening, `depth` deep, across its width. */
function openingZones(geometry: RoomGeometry, type: 'door' | 'window', depth: (width: number) => number) {
  const frames = wallFrames(geometry);
  return geometry.openings
    .filter((o) => (type === 'door' ? o.type !== 'window' : o.type === 'window'))
    .map((o) => {
      const f = frames.find((x) => x.wall.id === o.wallId);
      if (!f) throw new Error('opening without a wall');
      const along = o.offsetMm + o.widthMm / 2;
      const d = depth(o.widthMm);
      const centre = {
        x: f.from.x + f.ux * along - f.nx * (d / 2),
        y: f.from.y + f.uy * along - f.ny * (d / 2),
      };
      const rotation = (Math.atan2(-f.nx, f.ny) * 180) / Math.PI;
      return { opening: o, zone: footprint(centre, rotation, o.widthMm, d) };
    });
}

/** Every rule of PLAN 19.2, checked from scratch; returns what broke, in words. */
function broken(geometry: RoomGeometry, result: FurnishResult): string[] {
  const scene = result.scene;
  const out: string[] = layoutWarnings(scene, geometry).map((w) => JSON.stringify(w));
  const name = (i: SceneItem) =>
    Object.values(SEED_ITEMS).find((s) => s.id === i.catalogueItemId)?.name ?? i.id;
  for (const item of scene.items) {
    if (top(item) > geometry.ceilingHeightMm) out.push(`${name(item)} goes through the ceiling`);
  }
  for (const { opening, zone } of openingZones(geometry, 'door', (w) => Math.max(w, DOORWAY_MM))) {
    for (const item of scene.items) {
      if (!flat(item) && bottom(item) < opening.heightMm && footprintsOverlap(itemFootprint(item), zone)) {
        out.push(`${name(item)} stands in the doorway`);
      }
    }
  }
  for (const { opening, zone } of openingZones(geometry, 'window', () => WINDOW_DEPTH_MM)) {
    for (const item of scene.items) {
      const clear = top(item) <= opening.sillMm || bottom(item) >= opening.sillMm + opening.heightMm;
      if (!clear && footprintsOverlap(itemFootprint(item), zone))
        out.push(`${name(item)} stands in front of a window`);
    }
  }
  const polygon = roomPolygon(geometry);
  for (const p of result.placements.filter((x) => x.walkwayMm > 0)) {
    const owner = scene.items.find((i) => i.id === p.itemId) as SceneItem;
    const f = itemFootprint(owner);
    const walkway = footprint(
      {
        x: f.centre.x - f.v.x * (f.halfD + p.walkwayMm / 2),
        y: f.centre.y - f.v.y * (f.halfD + p.walkwayMm / 2),
      },
      owner.rotationDeg,
      owner.dimensionsMm.w,
      p.walkwayMm,
    );
    if (!insideRoom(walkway, polygon)) out.push(`the walkway in front of ${name(owner)} goes through a wall`);
    for (const item of scene.items) {
      const companion = result.placements.find((x) => x.itemId === item.id)?.companionOf.includes(owner.id);
      if (item === owner || flat(item) || companion || bottom(item) >= WALKWAY_TOP_MM) continue;
      if (footprintsOverlap(itemFootprint(item), walkway))
        out.push(`${name(item)} blocks the walkway of ${name(owner)}`);
    }
  }
  return out;
}

const ROOMS: [RoomShape, number, number][] = [
  ['rectangle', 3000, 3600],
  ['rectangle', 3600, 4200],
  ['rectangle', 5000, 6000],
  ['rectangle', 1800, 5000],
  ['rectangle', 2300, 4000],
  ['rectangle', 2000, 2600],
  ['l', 5000, 5000],
  ['cut-corner', 4000, 4000],
  ['angled', 4200, 5000],
  ['u', 6000, 5000],
];

describe('room wizard: furnishing', () => {
  it.each(WIZARD_ROOM_TYPES)('keeps every rule in a %s, at every size, level and seed', (type) => {
    const catalogue = seedCatalogue();
    for (const [shape, w, l] of ROOMS) {
      const geometry = room(shape, w, l);
      for (const level of ['essentials', 'full'] as const) {
        for (const seed of [1, 2, 3]) {
          const result = furnish(type, geometry, level, seed);
          const where = `${type} ${shape} ${w}x${l} ${level} seed ${seed}`;
          expect(broken(geometry, result), where).toEqual([]);
          expect(validateScene(result.scene, catalogue), where).toEqual([]);
        }
      }
    }
  });

  it.each(WIZARD_ROOM_TYPES)('furnishes a %s of a usual size with nothing left out', (type) => {
    const geometry = room('rectangle', 3600, 4200);
    for (const level of ['essentials', 'full'] as const) {
      const result = furnish(type, geometry, level);
      expect(result.leftOut, `${type} ${level}`).toEqual([]);
      const pieces = new Set(result.placements.map((p) => p.pieceId));
      const wanted = WIZARD_RULES[type]
        .filter((p) => level === 'full' || p.level === 'essentials')
        .map((p) => p.id);
      expect([...pieces].sort()).toEqual([...wanted].sort());
    }
  });

  it('places a bed with a bedside table each side, a wardrobe and the walkways in a bedroom', () => {
    const geometry = room('rectangle', 3600, 4200);
    const result = furnish('bedroom', geometry, 'essentials');
    const count = (piece: string) => result.placements.filter((p) => p.pieceId === piece).length;
    expect([count('bed'), count('bedside'), count('wardrobe')]).toEqual([1, 2, 1]);
    const bed = result.placements.find((p) => p.pieceId === 'bed');
    expect(bed?.walkwayMm).toBe(600);
    expect(result.placements.find((p) => p.pieceId === 'bedside')?.companionOf).toEqual([bed?.itemId]);
  });

  it('gives the same layout for the same seed, and others for other seeds', () => {
    const geometry = room('rectangle', 4000, 5000);
    for (const type of ['bedroom', 'living', 'office'] as const) {
      expect(furnish(type, geometry, 'full', 7)).toEqual(furnish(type, geometry, 'full', 7));
      const layouts = new Set(
        Array.from({ length: 10 }, (_, seed) =>
          JSON.stringify(furnish(type, geometry, 'full', seed + 1).scene.items),
        ),
      );
      expect(layouts.size, type).toBeGreaterThan(1);
    }
  });

  it('leaves out what does not fit and says so', () => {
    const tiny = room('rectangle', 1500, 1800);
    const result = furnish('bedroom', tiny, 'full');
    expect(result.leftOut).toContain('Bed');
    // The bedside tables and lamps go with the bed, so only the bed is named for them.
    expect(result.leftOut).not.toContain('Bedside tables');
    expect(broken(tiny, result)).toEqual([]);

    const narrow = furnish('living', room('rectangle', 2400, 3000), 'full');
    expect(narrow.leftOut).toContain('TV unit');
    expect(narrow.scene.items.length).toBeGreaterThan(0);
  });

  it('falls back to a smaller item, and never uses a retired one', () => {
    const geometry = room('rectangle', 3600, 4200);
    const all = Object.values(SEED_ITEMS).map((i) => ({ ...i, isActive: i.id !== SEED_ITEMS.bedDouble.id }));
    const result = furnishRoom({
      roomType: 'bedroom',
      geometry,
      level: 'essentials',
      seed: 1,
      catalogue: wizardCatalogue(all),
      scene: emptyScene(),
    });
    const ids = result.scene.items.map((i) => i.catalogueItemId);
    expect(ids).not.toContain(SEED_ITEMS.bedDouble.id);
    expect(ids).toContain(SEED_ITEMS.bedSingle.id);
    expect(result.leftOut).toEqual([]);
  });

  it('places nothing for Empty, and replaces the items of the design it is given', () => {
    const geometry = room('rectangle', 3600, 4200);
    const furnished = furnish('living', geometry, 'full').scene;
    expect(
      furnishRoom({
        roomType: 'living',
        geometry,
        level: 'empty',
        seed: 1,
        catalogue: seedCatalogue(),
        scene: furnished,
      }),
    ).toEqual({
      scene: { ...furnished, items: [] },
      placements: [],
      leftOut: [],
    });
    const again = furnishRoom({
      roomType: 'office',
      geometry,
      level: 'essentials',
      seed: 1,
      catalogue: seedCatalogue(),
      scene: furnished,
    });
    expect(again.scene.items.every((i) => i.id.startsWith('i'))).toBe(true);
    expect(again.scene.finishes).toBe(furnished.finishes);
    expect(again.placements.map((p) => p.pieceId)).toEqual(expect.arrayContaining(['desk', 'chair']));
  });

  it('keeps a kitchen run along one wall, its walkway clear, and the wall cabinets above the worktops', () => {
    const geometry = room('rectangle', 3600, 4200);
    const result = furnish('kitchen', geometry, 'full');
    const run = result.placements.filter((p) =>
      ['fridge', 'sink', 'worktop', 'stove', 'dishwasher', 'drawers'].includes(p.pieceId),
    );
    expect(run).toHaveLength(6);
    expect(run.every((p) => p.walkwayMm === 750)).toBe(true);
    const items = run.map((p) => result.scene.items.find((i) => i.id === p.itemId) as SceneItem);
    expect(new Set(items.map((i) => i.rotationDeg)).size).toBe(1);
    const uppers = result.placements.filter((p) => p.pieceId === 'wallCabinets');
    expect(uppers.length).toBeGreaterThan(0);
    for (const u of uppers) {
      const item = result.scene.items.find((i) => i.id === u.itemId) as SceneItem;
      expect(item.position.elevationMm).toBe(SEED_ITEMS.kitchenCabinetUpper.elevationMm);
    }
  });
});

describe('room wizard: looks and the whole design', () => {
  it('paints every wall, and gives kitchens and bathrooms a tiled floor', () => {
    for (const look of WIZARD_LOOKS) {
      expect(FLOOR_MATERIAL_IDS).toContain(look.floor);
      expect(FLOOR_MATERIAL_IDS).toContain(look.wetFloor);
      const scene = applyLook(
        {
          ...emptyScene(),
          finishes: {
            ...emptyScene().finishes,
            walls: { w1: { kind: 'photo', colour: '#000000', sheen: 'gloss' } },
          },
        },
        look,
        'bedroom',
      );
      expect(scene.finishes.wallDefault).toEqual({
        kind: 'paint',
        colour: look.wallColour,
        sheen: look.sheen,
      });
      expect(scene.finishes.walls).toEqual({});
      expect(scene.finishes.floor.materialId).toBe(look.floor);
      expect(applyLook(emptyScene(), look, 'bathroom').finishes.floor.materialId).toBe(look.wetFloor);
    }
    expect(wizardLook('nonsense')).toBe(WIZARD_LOOKS[0]);
  });

  it('makes a design the scene validator accepts', () => {
    const geometry = room('l', 5000, 5000);
    const result = wizardDesign({
      roomType: 'living',
      geometry,
      lookId: 'dark',
      level: 'full',
      seed: 3,
      catalogue: seedCatalogue(),
    });
    const scene: SceneDocument = result.scene;
    expect(scene.finishes.wallDefault.colour).toBe(wizardLook('dark').wallColour);
    expect(scene.items.length).toBeGreaterThan(5);
    expect(validateScene(scene, seedCatalogue())).toEqual([]);
  });
});

describe('room wizard: the room', () => {
  it('puts the door near the first corner of wall 1 and a window opposite by default', () => {
    const geometry = room('rectangle', 3600, 4200);
    expect(validateGeometry(geometry)).toEqual([]);
    const door = geometry.openings.find((o) => o.type === 'door');
    const window = geometry.openings.find((o) => o.type === 'window');
    expect(door).toMatchObject({ wallId: 'w1', offsetMm: 100 });
    expect(window?.wallId).toBe('w3');
    expect(floorAreaM2(geometry)).toBe(15.12);
  });

  it('moves the door along its wall, and adds a window to each wall asked', () => {
    const outline = wizardOutline('rectangle', 4000, 3000, 2400);
    const end = wizardRoom({
      shape: 'rectangle',
      widthMm: 4000,
      lengthMm: 3000,
      ceilingHeightMm: 2400,
      door: { wallId: 'w2', at: 'end' },
      windowWallIds: ['w1', 'w3', 'w3', 'w9'],
    });
    const door = end.geometry.openings.find((o) => o.type === 'door');
    expect(door).toMatchObject({ wallId: 'w2', offsetMm: 3000 - 820 - 100 });
    expect(end.geometry.openings.filter((o) => o.type === 'window').map((o) => o.wallId)).toEqual([
      'w1',
      'w3',
    ]);
    expect(end.geometry.ceilingHeightMm).toBe(2400);
    const middle = wizardRoom({
      ...defaultWizardOpenings(outline),
      shape: 'rectangle',
      widthMm: 4000,
      lengthMm: 3000,
      ceilingHeightMm: 2400,
      door: { wallId: 'w1', at: 'middle' },
    });
    expect(middle.geometry.openings.find((o) => o.type === 'door')?.offsetMm).toBe(
      Math.round((4000 - 820) / 2),
    );
  });

  it('finds the opposite wall in other shapes', () => {
    const l = wizardOutline('l', 5000, 5000, 2500);
    const opposite = oppositeWallId(l, 'w1');
    const frames = wallFrames(l);
    const n = frames.find((f) => f.wall.id === opposite);
    expect(n?.ny).toBeCloseTo(1);
    expect(n?.length).toBe(3000);
  });

  it('refuses sizes out of range, in words', () => {
    expect(wizardSizeProblems({ widthMm: 1000, lengthMm: 4000, ceilingHeightMm: 2500 })).toEqual([
      'The width must be between 1.5 m and 15 m.',
    ]);
    expect(wizardSizeProblems({ widthMm: 3000, lengthMm: Number.NaN, ceilingHeightMm: 9000 })).toHaveLength(
      2,
    );
    const made = wizardRoom({
      shape: 'rectangle',
      widthMm: 3000,
      lengthMm: 99_000,
      ceilingHeightMm: 2500,
      door: null,
      windowWallIds: [],
    });
    expect(made.problems).toEqual(['The length must be between 1.5 m and 15 m.']);
  });
});
