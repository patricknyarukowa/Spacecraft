import { describe, expect, it } from 'vitest';
import {
  buildGeometry,
  detectShape,
  openingProblem,
  parametricShape,
  planOutline,
  shapeProblem,
  wallLengthMm,
  type TemplateShape,
} from './room-shapes';
import { TEMPORARY_PASSWORD_ALPHABET, generateTemporaryPassword } from './temporary-password';

describe('generateTemporaryPassword', () => {
  it('produces five groups of four unambiguous symbols', () => {
    const password = generateTemporaryPassword();

    expect(password).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){4}$/);
    expect(
      password
        .replaceAll('-', '')
        .split('')
        .every((c) => TEMPORARY_PASSWORD_ALPHABET.includes(c)),
    ).toBe(true);
    expect(password).not.toMatch(/[0O1lI]/);
  });

  it('never repeats in practice', () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(200);
  });

  it('discards bytes that would bias the distribution', () => {
    // 256 % 56 = 32, so bytes 224..255 must be skipped; feed only those first, then a valid byte.
    let calls = 0;
    const password = generateTemporaryPassword((buffer) => {
      buffer.fill(calls++ === 0 ? 255 : 0);
    });

    expect(calls).toBe(2);
    expect(password).toBe('aaaa-aaaa-aaaa-aaaa-aaaa');
  });
});

describe('room shapes', () => {
  const rectangle: TemplateShape = { kind: 'rectangle', widthMm: 4000, depthMm: 3000 };
  const lShape: TemplateShape = {
    kind: 'l-shape',
    widthMm: 6000,
    depthMm: 5000,
    cutWidthMm: 2000,
    cutDepthMm: 1500,
  };

  it('builds closed geometry with matching corner and wall ids', () => {
    const geometry = buildGeometry(lShape, 2700);

    expect(geometry.corners.map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
    expect(geometry.walls.at(-1)).toMatchObject({ id: 'w6', from: 'c6', to: 'c1', thicknessMm: 100 });
    expect(geometry.ceilingHeightMm).toBe(2700);
    expect(wallLengthMm(geometry, 'w3')).toBe(2000);
  });

  it('round-trips shapes, including after the server reverses the winding', () => {
    for (const shape of [rectangle, lShape]) {
      const geometry = buildGeometry(shape);
      expect(detectShape(geometry)).toEqual(shape);
      expect(detectShape({ ...geometry, corners: [...geometry.corners].reverse() })).toEqual(shape);
      const moved = {
        ...geometry,
        corners: geometry.corners.map((c) => ({ ...c, x: c.x + 500, y: c.y - 250 })),
      };
      expect(detectShape(moved)).toEqual(shape);
    }
  });

  it('does not claim free-form geometry', () => {
    const geometry = buildGeometry(rectangle);
    const skewed = {
      ...geometry,
      corners: geometry.corners.map((c, i) => (i === 2 ? { ...c, x: c.x + 300 } : c)),
    };

    expect(detectShape(skewed)).toBeNull();
  });

  it('takes over only geometry it would rebuild exactly', () => {
    const geometry = buildGeometry(lShape, 2600);
    expect(parametricShape(geometry)).toEqual(lShape);

    // Same outline, but starting from another corner: rebuilding would re-number the walls.
    const rotated = { ...geometry, corners: [...geometry.corners.slice(1), geometry.corners[0]] };
    expect(detectShape(rotated)).toEqual(lShape);
    expect(parametricShape(rotated)).toBeNull();
  });

  it('explains invalid parameters', () => {
    expect(shapeProblem(rectangle)).toBeNull();
    expect(shapeProblem({ ...lShape, cutWidthMm: 6000 })).toContain('cut-out');
    expect(shapeProblem({ ...lShape, cutDepthMm: 4950 })).toContain('at least 100 mm');
    expect(shapeProblem({ ...rectangle, widthMm: 2500.5 })).toContain('whole');
    expect(shapeProblem({ ...rectangle, depthMm: 200_000 })).toContain('100 m');
  });

  it('checks openings against their wall and the ceiling', () => {
    const geometry = buildGeometry(rectangle, 2500);
    const door = {
      id: 'd1',
      wallId: 'w1',
      type: 'door',
      offsetMm: 500,
      widthMm: 820,
      heightMm: 2040,
      sillMm: 0,
    };

    expect(openingProblem(geometry, door)).toBeNull();
    expect(openingProblem(geometry, { ...door, offsetMm: 3500 })).toContain('past the end of wall w1');
    expect(openingProblem(geometry, { ...door, wallId: 'w9' })).toContain('does not exist');
    expect(openingProblem(geometry, { ...door, heightMm: 2600 })).toContain('ceiling');
    expect(openingProblem(geometry, { ...door, widthMm: 50 })).toContain('at least 100 mm');
  });

  it('outlines the plan and places openings along their walls', () => {
    const geometry = buildGeometry(rectangle, 2500, [
      { id: 'win', wallId: 'w2', type: 'window', offsetMm: 1000, widthMm: 1200, heightMm: 1200, sillMm: 900 },
    ]);

    const outline = planOutline(geometry);

    expect(outline?.path).toBe('M0 0 L4000 0 L4000 3000 L0 3000 Z');
    expect(outline?.openings).toEqual([
      { id: 'win', type: 'window', x1: 4000, y1: 1000, x2: 4000, y2: 2200 },
    ]);
    expect(outline?.viewBox).toBe('-320 -320 4640 3640');
  });
});
