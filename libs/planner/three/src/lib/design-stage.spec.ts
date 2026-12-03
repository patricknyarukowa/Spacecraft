import { emptyScene } from '@spacecraft/planner/engine';
import type { SceneItem } from '@spacecraft/shared/models';
import type { WebGLRenderer } from 'three';
import type { AssetCache } from './assets';
import { DesignStage } from './design-stage';
import { FURNITURE_PART } from './furniture';

// The lighting rig needs a WebGL context for its environment map; the stage logic under test does not.
vi.mock('./lighting', () => ({
  LightingRig: class {
    current = 'day';
    setMode(mode: string) {
      this.current = mode;
    }
    fit() {
      // Not needed here.
    }
    dispose() {
      // Not needed here.
    }
  },
}));

const item = (id: string): SceneItem => ({
  id,
  catalogueItemId: 'c1',
  variant: null,
  position: { x: 1000, y: 1000, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 800, d: 800, h: 800 },
  locked: false,
});

describe('DesignStage.drawClean', () => {
  it('draws the design without selection or warning outlines, then puts them back', () => {
    const assets = { model: vi.fn() } as unknown as AssetCache;
    const stage = new DesignStage({
      renderer: {} as WebGLRenderer,
      assets,
      shadowMapSize: 512,
      requestRender: vi.fn(),
    });
    const scene = { ...emptyScene(), items: [item('a'), item('b')] };
    stage.setDesign(scene, () => undefined, 'a', new Set(['b']));
    const outlines = () =>
      ['a', 'b'].filter((id) =>
        stage.furnitureGroup.getObjectByName(FURNITURE_PART.item(id))?.getObjectByName('outline'),
      );
    const handle = () => stage.furnitureGroup.getObjectByName(FURNITURE_PART.rotateHandle)?.visible === true;
    expect(outlines()).toEqual(['a', 'b']);
    expect(handle()).toBe(true);

    const during = stage.drawClean(() => ({ outlines: outlines(), handle: handle() }));

    expect(during).toEqual({ outlines: [], handle: false });
    expect(outlines()).toEqual(['a', 'b']);
    expect(handle()).toBe(true);
  });

  it('restores the outlines even when drawing fails', () => {
    const stage = new DesignStage({
      renderer: {} as WebGLRenderer,
      assets: { model: vi.fn() } as unknown as AssetCache,
      shadowMapSize: 512,
      requestRender: vi.fn(),
    });
    stage.setDesign({ ...emptyScene(), items: [item('a')] }, () => undefined, 'a');

    expect(() =>
      stage.drawClean(() => {
        throw new Error('context lost');
      }),
    ).toThrow('context lost');
    expect(
      stage.furnitureGroup.getObjectByName(FURNITURE_PART.item('a'))?.getObjectByName('outline'),
    ).toBeDefined();
  });
});
