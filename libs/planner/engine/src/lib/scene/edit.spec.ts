import { describe, expect, it } from 'vitest';
import {
  addItem,
  addMeasure,
  duplicateItem,
  moveItem,
  nextItemId,
  type PlaceableItem,
  pushRecentColour,
  removeItem,
  removeMeasure,
  replaceItem,
  resetItemSize,
  resizeItem,
  rotateItem,
  setCeilingColour,
  setElevation,
  setFloor,
  setLabel,
  setLighting,
  setLocked,
  setVariant,
  setWallFinish,
  snapDegrees,
  updateMeasure,
  wallFinishFor,
} from './edit';
import { emptyScene, SCENE_LIMITS } from './limits';
import { labelProblem, validateScene } from './validate';

const sofa: PlaceableItem = {
  id: '0193a4f0-0000-7000-8000-c00000000014',
  widthMm: 1900,
  depthMm: 900,
  heightMm: 850,
  minScale: 0.6,
  maxScale: 1.6,
  variants: ['Sage', 'Navy'],
  elevationMm: 0,
};
const cabinet: PlaceableItem = { ...sofa, id: 'cab', variants: [], elevationMm: 1450 };
const lookup = (id: string) => [sofa, cabinet].find((c) => c.id === id);

function withSofa() {
  const added = addItem(emptyScene(), sofa, { x: 2000.4, y: 1499.6 }, 370);
  if (!added) throw new Error('not added');
  return added;
}

describe('adding and identifying items', () => {
  it('places an item at its catalogue size, first variant and mounting height, in whole units', () => {
    const { scene, id } = withSofa();

    expect(id).toBe('i1');
    expect(scene.items[0]).toEqual({
      id: 'i1',
      catalogueItemId: sofa.id,
      variant: 'Sage',
      position: { x: 2000, y: 1500, elevationMm: 0 },
      rotationDeg: 10,
      dimensionsMm: { w: 1900, d: 900, h: 850 },
      locked: false,
    });
    expect(addItem(scene, cabinet, { x: 0, y: 0 })?.scene.items[1].position.elevationMm).toBe(1450);
    expect(validateScene(scene, lookup)).toEqual([]);
  });

  it('reuses the lowest free id', () => {
    const scene = { ...emptyScene(), items: [{ ...withSofa().scene.items[0], id: 'i2' }] };
    expect(nextItemId(scene)).toBe('i1');
  });

  it('stops at 200 items', () => {
    let scene = emptyScene();
    for (let i = 0; i < SCENE_LIMITS.maxItems; i++) {
      scene = addItem(scene, sofa, { x: 0, y: 0 })?.scene ?? scene;
    }
    expect(scene.items).toHaveLength(200);
    expect(addItem(scene, sofa, { x: 0, y: 0 })).toBeNull();
    expect(duplicateItem(scene, 'i1')).toBeNull();
  });
});

describe('moving, turning and resizing', () => {
  it('keeps positions inside the validator limits', () => {
    const { scene } = withSofa();
    const moved = moveItem(scene, 'i1', { x: 250_000, y: -3.7 });

    expect(moved.items[0].position).toEqual({ x: 100_000, y: -4, elevationMm: 0 });
    expect(setElevation(scene, 'i1', 9000).items[0].position.elevationMm).toBe(6000);
  });

  it('normalises and snaps angles', () => {
    const { scene } = withSofa();

    expect(rotateItem(scene, 'i1', -90).items[0].rotationDeg).toBe(270);
    expect(snapDegrees(52)).toBe(45);
    expect(snapDegrees(353)).toBe(0);
  });

  it('clamps sizes to the scale range and resets to the catalogue size', () => {
    const { scene } = withSofa();
    const resized = resizeItem(scene, 'i1', { w: 9999, d: 10 }, sofa);

    expect(resized.items[0].dimensionsMm).toEqual({ w: 3040, d: 540, h: 850 });
    expect(validateScene(resized, lookup)).toEqual([]);
    expect(resetItemSize(resized, 'i1', sofa).items[0].dimensionsMm).toEqual({ w: 1900, d: 900, h: 850 });
  });

  it('returns the same document when nothing changes, so undo skips it', () => {
    const { scene } = withSofa();

    expect(moveItem(scene, 'i1', { x: 2000, y: 1500 })).toBe(scene);
    expect(rotateItem(scene, 'i1', 370)).toBe(scene);
    expect(moveItem(scene, 'nope', { x: 1, y: 1 })).toBe(scene);
    expect(setVariant(scene, 'i1', 'Sage')).toBe(scene);
  });

  it('locked items refuse to move, turn, resize or be deleted', () => {
    const locked = setLocked(withSofa().scene, 'i1', true);

    expect(moveItem(locked, 'i1', { x: 0, y: 0 })).toBe(locked);
    expect(rotateItem(locked, 'i1', 90)).toBe(locked);
    expect(resizeItem(locked, 'i1', { w: 1200 }, sofa)).toBe(locked);
    expect(removeItem(locked, 'i1')).toBe(locked);
    expect(removeItem(setLocked(locked, 'i1', false), 'i1').items).toEqual([]);
  });

  it('duplicates as an unlocked copy, offset so it shows', () => {
    const locked = setLocked(withSofa().scene, 'i1', true);
    const copy = duplicateItem(locked, 'i1');

    expect(copy?.id).toBe('i2');
    expect(copy?.scene.items[1]).toMatchObject({
      locked: false,
      position: { x: 2250, y: 1250 },
      variant: 'Sage',
    });
  });
});

describe('finishes', () => {
  it('paints one wall, or every wall by replacing the default', () => {
    const one = setWallFinish(emptyScene(), 'w2', { kind: 'paint', colour: '#7a8f7b', sheen: 'satin' });

    expect(wallFinishFor(one, 'w2')).toEqual({ kind: 'paint', colour: '#7A8F7B', sheen: 'satin' });
    expect(wallFinishFor(one, 'w1')).toEqual(emptyScene().finishes.wallDefault);

    const all = setWallFinish(one, null, { kind: 'paint', colour: '#C46F4E', sheen: 'matte' });
    expect(all.finishes.walls).toEqual({});
    expect(wallFinishFor(all, 'w2').colour).toBe('#C46F4E');
    expect(setWallFinish(one, 'w2', { kind: 'paint', colour: '#7A8F7B', sheen: 'satin' })).toBe(one);
  });

  it('sets the floor, ceiling and lighting', () => {
    const scene = setLighting(setCeilingColour(setFloor(emptyScene(), 'walnut', 450), '#fafafa'), 'evening');

    expect(scene.finishes.floor).toEqual({ materialId: 'walnut', rotationDeg: 90 });
    expect(scene.finishes.ceiling.colour).toBe('#FAFAFA');
    expect(scene.lighting.mode).toBe('evening');
    expect(setLighting(scene, 'evening')).toBe(scene);
  });

  it('keeps recent colours first, unique and capped', () => {
    const many = Array.from({ length: 16 }, (_, i) => `#0000${i.toString().padStart(2, '0')}`);

    expect(pushRecentColour(['#AAAAAA', '#7A8F7B'], '#7a8f7b')).toEqual(['#7A8F7B', '#AAAAAA']);
    expect(pushRecentColour(many, '#ffffff')).toHaveLength(16);
    expect(pushRecentColour(many, '#ffffff')[0]).toBe('#FFFFFF');
  });
});

describe('labels and replacing (ADR-119)', () => {
  it('names an item, trims the name, refuses markup and removes the name when empty', () => {
    const { scene, id } = withSofa();
    const named = setLabel(scene, id, '  Reading corner ');
    expect(named.items[0].label).toBe('Reading corner');
    expect(validateScene(named, lookup)).toEqual([]);
    expect(setLabel(named, id, 'Reading corner')).toBe(named);
    expect(setLabel(named, id, '<b>Sofa</b>')).toBe(named);
    expect(setLabel(named, id, 'x'.repeat(61))).toBe(named);
    const cleared = setLabel(named, id, ' ');
    expect('label' in cleared.items[0]).toBe(false);
    expect(labelProblem('Fan')).toBeNull();
    expect(labelProblem('<script>')).toBe('Use plain text, without < or >.');
    expect(labelProblem('')).toBe('Use 1 to 60 characters.');
  });

  it('replaces an item in the same spot at the new model size, dropping its label, unless locked', () => {
    const { scene, id } = withSofa();
    const named = setLabel(scene, id, 'Fan');
    const before = named.items[0];
    const replaced = replaceItem(named, id, cabinet);
    const after = replaced.items[0];
    expect(after.catalogueItemId).toBe('cab');
    expect(after.position).toEqual({ x: before.position.x, y: before.position.y, elevationMm: 1450 });
    expect(after.rotationDeg).toBe(before.rotationDeg);
    expect(after.dimensionsMm).toEqual({ w: 1900, d: 900, h: 850 });
    expect(after.variant).toBeNull();
    expect('label' in after).toBe(false);
    expect(validateScene(replaced, lookup)).toEqual([]);
    expect(replaceItem(replaced, id, cabinet)).toBe(replaced);
    expect(replaceItem(setLocked(named, id, true), id, cabinet).items[0].catalogueItemId).toBe(sofa.id);
  });

  it('normalises a version 1 scene to version 2', () => {
    const { scene } = withSofa();
    expect(validateScene({ ...scene, schemaVersion: 1 }, lookup)).toEqual([]);
    expect(validateScene({ ...scene, schemaVersion: 3 }, lookup)).toEqual(['schemaVersion must be 1 or 2.']);
  });
});

describe('dimension lines (ADR-126)', () => {
  it('add, move and remove lines in whole millimetres, numbering them m1, m2', () => {
    const first = addMeasure(emptyScene(), { x: 0.4, y: 0 }, { x: 2400.6, y: 0 });
    expect(first?.scene.measures).toEqual([{ id: 'm1', a: { x: 0, y: 0 }, b: { x: 2401, y: 0 } }]);
    const second = addMeasure(first?.scene ?? emptyScene(), { x: 0, y: 0 }, { x: 0, y: 3000 });
    expect(second?.id).toBe('m2');
    expect(validateScene(second?.scene ?? emptyScene(), lookup)).toEqual([]);

    const moved = updateMeasure(second?.scene ?? emptyScene(), 'm1', { x: 0, y: 0 }, { x: 3000, y: 0 });
    expect(moved.measures?.[0]?.b).toEqual({ x: 3000, y: 0 });
    expect(updateMeasure(moved, 'm1', { x: 0, y: 0 }, { x: 5, y: 0 })).toBe(moved);
    expect(updateMeasure(moved, 'm9', { x: 0, y: 0 }, { x: 900, y: 0 })).toBe(moved);

    const one = removeMeasure(moved, 'm1');
    expect(one.measures?.map((m) => m.id)).toEqual(['m2']);
    expect('measures' in removeMeasure(one, 'm2')).toBe(false);
    expect(removeMeasure(one, 'm9')).toBe(one);
  });

  it('refuse a line too short to mean anything and a design already full of them', () => {
    expect(addMeasure(emptyScene(), { x: 0, y: 0 }, { x: 9, y: 0 })).toBeNull();
    let scene = emptyScene();
    for (let i = 0; i < SCENE_LIMITS.maxMeasures; i++) {
      scene = addMeasure(scene, { x: 0, y: i * 10 }, { x: 1000, y: i * 10 })?.scene ?? scene;
    }
    expect(scene.measures).toHaveLength(SCENE_LIMITS.maxMeasures);
    expect(addMeasure(scene, { x: 0, y: 0 }, { x: 1000, y: 0 })).toBeNull();
  });
});
