import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FLOOR_MATERIAL_IDS } from './floor-materials';
import { type CatalogueBounds, emptyScene, SCENE_LIMITS } from './limits';
import { normaliseScene, scaleRange, validateScene } from './validate';

interface Cases {
  readonly floorMaterials: readonly string[];
  readonly catalogue: readonly (CatalogueBounds & { id: string })[];
  readonly valid: readonly { name: string; document: SceneDocument; normalised: SceneDocument }[];
  readonly invalid: readonly { name: string; document: SceneDocument; error: string }[];
}

// The same file drives the server's SceneDocumentFixtureTests, so the two validators can't drift apart.
const cases = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../../../fixtures/scene-document/cases.json'), 'utf8'),
) as Cases;
const catalogue = new Map(cases.catalogue.map((c) => [c.id, c]));
const lookup = (id: string) => catalogue.get(id);
const [sofa, lamp] = cases.catalogue;

const lampAt = (n: number): SceneItem => ({
  id: `i${n}`,
  catalogueItemId: lamp.id,
  variant: null,
  position: { x: 0, y: 0, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 400, d: 400, h: 1600 },
  locked: false,
});

describe('SceneDocument v1 shared cases', () => {
  it('loads a meaningful set of cases', () => {
    expect(cases.valid.length).toBeGreaterThanOrEqual(5);
    expect(cases.invalid.length).toBeGreaterThanOrEqual(25);
  });

  it('ships exactly the floor materials both validators accept', () => {
    expect(FLOOR_MATERIAL_IDS).toEqual(cases.floorMaterials);
  });

  it.each(cases.valid.map((c) => [c.name, c] as const))('accepts %s', (_name, c) => {
    expect(validateScene(c.document, lookup)).toEqual([]);
    expect(normaliseScene(c.document)).toEqual(c.normalised);
    expect(validateScene(c.normalised, lookup)).toEqual([]);
  });

  it.each(cases.invalid.map((c) => [c.name, c] as const))('refuses %s', (_name, c) => {
    expect(validateScene(c.document, lookup)[0]).toBe(c.error);
  });
});

describe('validateScene', () => {
  it('matches the server document for a new design', () => {
    expect(validateScene(emptyScene(), lookup)).toEqual([]);
    expect(emptyScene()).toEqual(cases.valid[0].normalised);
  });

  it('holds up to 200 items', () => {
    const full = {
      ...emptyScene(),
      items: Array.from({ length: SCENE_LIMITS.maxItems }, (_, i) => lampAt(i)),
    };

    expect(validateScene(full, lookup)).toEqual([]);
    expect(validateScene({ ...full, items: [...full.items, lampAt(SCENE_LIMITS.maxItems)] }, lookup)).toEqual(
      ['A design can have at most 200 items.'],
    );
  });

  it('refuses fractions, which the server JSON binding would refuse', () => {
    const scene = { ...emptyScene(), items: [{ ...lampAt(1), rotationDeg: 12.5 }] };

    expect(validateScene(scene, lookup)).toEqual(['Positions, sizes and angles must be whole numbers.']);
  });
});

describe('scaleRange', () => {
  it('gives whole millimetres inside the range', () => {
    expect(scaleRange(sofa.widthMm, sofa)).toEqual([1000, 4000]);
    expect(scaleRange(333, { minScale: 0.75, maxScale: 1.5 })).toEqual([250, 499]);
  });
});
