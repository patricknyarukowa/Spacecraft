import { describe, expect, it } from 'vitest';
import { buildGeometry } from '@spacecraft/planner/engine';
import { ShapeEditor } from './shape-editor';

describe('ShapeEditor (ADR-120)', () => {
  it('starts as a rectangle whose last two walls are worked out', () => {
    const editor = new ShapeEditor();
    editor.startRectangle(2500, 2000);

    expect(editor.rows().map((r) => [r.name, r.lengthMm, r.workedOut])).toEqual([
      ['Wall 1', 2500, false],
      ['Wall 2', 2000, false],
      ['Wall 3', 2500, true],
      ['Wall 4', 2000, true],
    ]);
    editor.setLength(0, 2600);
    expect(editor.rows()[2].lengthMm).toBe(2600);
    expect(editor.workedOutNote()).toBe(
      'Walls 3 and 4 are worked out from the others, so the walls always meet.',
    );
    expect(editor.request()).toEqual([
      { heading: 0, lengthMm: 2600 },
      { heading: 1, lengthMm: 2000 },
      { heading: 2, lengthMm: 2600 },
      { heading: 3, lengthMm: 2000 },
    ]);
  });

  it('adds a box-out, marks its short sides, and undoes it', () => {
    const editor = new ShapeEditor();
    editor.startRectangle(2500, 2000);

    expect(editor.addFeature(0, { kind: 'box-out', offsetMm: 1000, widthMm: 600, depthMm: 400 })).toBeNull();
    expect(editor.customised()).toBe(true);
    expect(editor.rows()).toHaveLength(8);
    expect(
      editor
        .rows()
        .filter((r) => r.short)
        .map((r) => r.name),
    ).toEqual(['Wall 2', 'Wall 4']);
    expect(editor.geometry(2500).walls).toHaveLength(8);

    expect(editor.addFeature(0, { kind: 'recess', offsetMm: 900, widthMm: 600, depthMm: 300 })).toMatch(
      /doesn't fit/,
    );
    editor.undo();
    expect(editor.rows()).toHaveLength(4);
  });

  it('explains walls that would not meet, and starts from a right-angled plan but not a slanted one', () => {
    const editor = new ShapeEditor();
    editor.startLShape(5000, 4000);
    editor.setLength(2, 6000);
    expect(editor.valid()).toBe(false);
    expect(editor.problems()[0].message).toMatch(/so the walls don't meet/);

    const plan = buildGeometry({
      kind: 'l-shape',
      widthMm: 5000,
      depthMm: 4000,
      cutWidthMm: 2000,
      cutDepthMm: 1500,
    });
    expect(editor.startFrom(plan)).toBe(true);
    expect(editor.preset()).toBe('l-shape');
    const slanted = { ...plan, corners: plan.corners.map((c, i) => (i === 2 ? { ...c, x: c.x + 300 } : c)) };
    expect(editor.startFrom(slanted)).toBe(false);
  });
});
