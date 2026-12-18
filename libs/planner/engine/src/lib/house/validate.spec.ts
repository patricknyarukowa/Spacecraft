import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HouseFinishes, HouseLayout } from './types';
import { validateHouseFinishes, validateHouseLayout } from './validate';

/** The shared cases (fixtures/house-layout/cases.json) that the server's HouseJson also runs (ADR-080). */
interface Case<T> {
  readonly name: string;
  readonly document: T;
  readonly error?: string;
}
interface Group<T> {
  readonly valid: Case<T>[];
  readonly invalid: Case<T>[];
}
const cases = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../../../fixtures/house-layout/cases.json'), 'utf8'),
) as { layout: Group<HouseLayout>; finishes: Group<HouseFinishes> };

describe('shared house layout cases', () => {
  it('has a meaningful set of cases', () => {
    expect(cases.layout.valid.length).toBeGreaterThanOrEqual(5);
    expect(cases.layout.invalid.length).toBeGreaterThanOrEqual(30);
  });

  it.each(cases.layout.valid.map((c) => [c.name, c] as const))('accepts %s', (_, c) => {
    expect(validateHouseLayout(c.document)).toEqual([]);
  });

  it.each(cases.layout.invalid.map((c) => [c.name, c] as const))(
    'refuses %s with the shared message',
    (_, c) => {
      expect(validateHouseLayout(c.document)[0]).toBe(c.error);
    },
  );

  it.each(cases.finishes.valid.map((c) => [c.name, c] as const))('accepts outside finishes: %s', (_, c) => {
    expect(validateHouseFinishes(c.document)).toEqual([]);
  });

  it.each(cases.finishes.invalid.map((c) => [c.name, c] as const))('refuses outside finishes: %s', (_, c) => {
    expect(validateHouseFinishes(c.document)[0]).toBe(c.error);
  });
});
