import type { SceneItem } from '@spacecraft/shared/models';
import { describe, expect, it } from 'vitest';
import { buildGeometry } from '../geometry/shapes';
import { emptyScene } from './limits';
import { snapMeasurePoint } from './measure';

const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 });
const bed: SceneItem = {
  id: 'i1',
  catalogueItemId: 'bed',
  variant: null,
  position: { x: 2000, y: 1500, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 1600, d: 2000, h: 500 },
  locked: false,
};
const scene = { ...emptyScene(), items: [bed] };

describe('dimension line snapping (ADR-126)', () => {
  it('pins an end to the nearest room or item corner first', () => {
    expect(snapMeasurePoint({ x: 60, y: -40 }, room, scene, 150)).toEqual({
      point: { x: 0, y: 0 },
      snap: 'corner',
    });
    // The bed's front-left corner is at (1200, 500).
    expect(snapMeasurePoint({ x: 1250, y: 560 }, room, scene, 150)).toEqual({
      point: { x: 1200, y: 500 },
      snap: 'corner',
    });
  });

  it('falls back to the nearest wall or item edge, then to a 10 mm grid', () => {
    expect(snapMeasurePoint({ x: 3000, y: 2940 }, room, scene, 150)).toEqual({
      point: { x: 3000, y: 3000 },
      snap: 'edge',
    });
    expect(snapMeasurePoint({ x: 1180, y: 1500 }, room, scene, 150)).toEqual({
      point: { x: 1200, y: 1500 },
      snap: 'edge',
    });
    expect(snapMeasurePoint({ x: 604, y: 1497 }, room, scene, 150)).toEqual({
      point: { x: 600, y: 1500 },
      snap: 'grid',
    });
  });
});
