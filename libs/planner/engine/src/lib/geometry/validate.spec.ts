import type { RoomGeometry } from '@spacecraft/shared/models';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normaliseCounterClockwise, validateGeometry } from './validate';

interface Cases {
  readonly valid: readonly { name: string; geometry: RoomGeometry; normalised: RoomGeometry }[];
  readonly invalid: readonly { name: string; geometry: RoomGeometry; error: string }[];
}

// The same file drives the server's RoomGeometryFixtureTests (ADR-018), so the two validators can't drift apart.
const cases = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../../../fixtures/room-geometry/cases.json'), 'utf8'),
) as Cases;

describe('RoomGeometry v1 shared cases', () => {
  it('loads a meaningful set of cases', () => {
    expect(cases.valid.length).toBeGreaterThanOrEqual(5);
    expect(cases.invalid.length).toBeGreaterThanOrEqual(25);
  });

  it.each(cases.valid.map((c) => [c.name, c] as const))('accepts %s', (_name, c) => {
    expect(validateGeometry(c.geometry)).toEqual([]);
    expect(normaliseCounterClockwise(c.geometry)).toEqual(c.normalised);
    // What is stored must load again (a Phase 5 regression: reversed walls no longer matched their corners).
    expect(validateGeometry(c.normalised)).toEqual([]);
  });

  it.each(cases.invalid.map((c) => [c.name, c] as const))('refuses %s', (_name, c) => {
    expect(validateGeometry(c.geometry)[0]).toBe(c.error);
  });
});

describe('validateGeometry (editor-only rules)', () => {
  it('refuses fractional millimetres, which the server JSON binding would refuse', () => {
    const geometry = cases.valid[0].geometry;
    const fractional = {
      ...geometry,
      corners: geometry.corners.map((c, i) => (i === 1 ? { ...c, x: c.x + 0.5 } : c)),
    };

    expect(validateGeometry(fractional)).toEqual(['Lengths must be whole millimetres.']);
  });

  it('normalising twice changes nothing more', () => {
    for (const c of cases.valid) {
      const once = normaliseCounterClockwise(c.geometry);
      expect(normaliseCounterClockwise(once)).toBe(once);
    }
  });
});
