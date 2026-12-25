import {
  addInteriorWall,
  addOpening,
  buildGeometry,
  emptyScene,
  openWall,
  wallFrames,
} from '@spacecraft/planner/engine';
import type { SceneItem } from '@spacecraft/shared/models';
import { type Mesh, type MeshStandardMaterial, Raycaster, Vector3, type WebGLRenderer } from 'three';
import type { AssetCache } from './assets';
import { DesignStage } from './design-stage';
import { FURNITURE_PART } from './furniture';
import { PART } from './room-builder';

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

describe('DesignStage walls (ADR-130, ADR-132)', () => {
  const geometry = (() => {
    const room = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);
    return addInteriorWall(room, { x: 2000, y: 0 }, { x: 2000, y: 1500 }, 100)?.geometry ?? room;
  })();

  async function stageWithRoom(): Promise<DesignStage> {
    const stage = new DesignStage({
      renderer: {} as WebGLRenderer,
      assets: { model: vi.fn(), floor: vi.fn(() => new Promise(() => undefined)) } as unknown as AssetCache,
      shadowMapSize: 512,
      requestRender: vi.fn(),
    });
    await stage.setRoom(geometry);
    const scene = emptyScene();
    stage.setDesign(
      {
        ...scene,
        finishes: { ...scene.finishes, walls: { i1: { ...scene.finishes.wallDefault, colour: '#336699' } } },
      },
      () => undefined,
    );
    return stage;
  }

  it('draws the sky in every view and turns it to night with evening light (ADR-135)', async () => {
    const stage = await stageWithRoom();
    const sky = stage.scene.getObjectByName('sky');
    expect(sky).toBeDefined();
    const stars = () => sky?.children.find((c) => c.type === 'Points');
    expect(stars()?.visible).toBe(false);
    const scene = emptyScene();
    stage.setDesign({ ...scene, lighting: { ...scene.lighting, mode: 'evening' } }, () => undefined);
    expect(stars()?.visible).toBe(true);
    // Shown whether the camera is outside the room (orbit) or inside it (walk).
    stage.showFrom(new Vector3(20, 15, 20), true);
    expect(sky?.visible).toBe(true);
    stage.showFrom(new Vector3(1, 1.6, -1), false);
    expect(sky?.visible).toBe(true);
  });

  it('paints an interior wall with its own finish', async () => {
    const stage = await stageWithRoom();
    const wall = stage.scene.getObjectByName(PART.interiorWall('i1')) as Mesh;
    expect((wall.material as MeshStandardMaterial).color.getHexString()).toBe('336699');
  });

  it('hides the walls the user hid, room or interior, with their openings, until shown again', async () => {
    const stage = await stageWithRoom();
    const camera = new Vector3(2, 1.6, -1.5);
    stage.showFrom(camera, false);
    const visible = (name: string) => stage.scene.getObjectByName(name)?.visible;
    expect(visible(PART.wall('w1'))).toBe(true);

    stage.setHiddenWalls(new Set(['w1', 'i1']));
    expect(visible(PART.wall('w1'))).toBe(false);
    expect(visible(PART.wallFace('w1'))).toBe(false);
    expect(visible(PART.interiorWall('i1'))).toBe(false);
    expect(visible(PART.wall('w2'))).toBe(true);

    stage.setHiddenWalls(new Set());
    expect(visible(PART.wall('w1'))).toBe(true);
    expect(visible(PART.interiorWall('i1'))).toBe(true);
  });

  it('finds an interior wall under the pointer', async () => {
    const stage = await stageWithRoom();
    stage.showFrom(new Vector3(1, 1.2, -0.75), false);
    stage.scene.updateMatrixWorld(true);
    const ray = new Raycaster(new Vector3(1, 1.2, -0.75), new Vector3(1, 0, 0));
    expect(stage.wallAt(ray)).toMatchObject({ wallId: 'i1', interior: true });
  });

  it('outlines the selected wall, keeps it across a rebuild, and finds the floor (ADR-132)', async () => {
    const stage = await stageWithRoom();
    const outline = () => stage.scene.getObjectByName('wall-outline');
    stage.setSelectedWall('i1');
    const at = (name: string) => stage.scene.getObjectByName(name)?.position.toArray();
    expect(outline()?.position.toArray()).toEqual(at(PART.interiorWall('i1')));
    stage.setSelectedWall('w2');
    expect(outline()?.position.toArray()).toEqual(at(PART.wallFace('w2')));
    expect(stage.scene.getObjectsByProperty('name', 'wall-outline')).toHaveLength(1);
    await stage.setRoom(stage.geometry as NonNullable<typeof stage.geometry>);
    expect(outline()?.position.toArray()).toEqual(at(PART.wallFace('w2')));
    // Still drawn when orbit view hides that wall.
    stage.showFrom(new Vector3(1, 1.2, -0.75), false);
    stage.setHiddenWalls(new Set(['w2']));
    expect(stage.scene.getObjectByName(PART.wallFace('w2'))?.visible).toBe(false);
    expect(outline()?.visible).toBe(true);
    expect(outline()?.parent?.visible).toBe(true);
    stage.setHiddenWalls(new Set());
    stage.setSelectedWall(null);
    expect(outline()).toBeUndefined();

    stage.showFrom(new Vector3(1, 1.2, -0.75), false);
    stage.scene.updateMatrixWorld(true);
    expect(stage.floorAt(new Raycaster(new Vector3(1, 1.2, -0.75), new Vector3(0, -1, 0)))).toBe(true);
    expect(stage.floorAt(new Raycaster(new Vector3(1, 1.2, -0.75), new Vector3(1, 0, 0)))).toBe(false);
  });

  it('finds the door under the pointer, but not through a wall (ADR-132)', async () => {
    const stage = await stageWithRoom();
    const north = wallFrames(geometry).find((f) => f.ny === 1)?.wall.id ?? '';
    const withDoor = addOpening(geometry, north, 'door', 'single');
    expect(withDoor).not.toBeNull();
    await stage.setRoom(withDoor?.geometry ?? geometry);
    stage.showFrom(new Vector3(2, 1, -1.5), false);
    stage.scene.updateMatrixWorld(true);
    const door = new Raycaster(new Vector3(2, 1, -1.5), new Vector3(0, 0, -1));
    expect(stage.openingAt(door)).toBe(withDoor?.openingId);
    const southWall = new Raycaster(new Vector3(1, 1, -1.5), new Vector3(0, 0, 1));
    expect(stage.openingAt(southWall)).toBeNull();
  });

  it('builds no wall where one was removed, only a strip that is found, outlined and never hidden', async () => {
    const stage = await stageWithRoom();
    const open = openWall(geometry, 'w1');
    await stage.setRoom(open?.geometry ?? geometry);
    const id = open?.openingId ?? '';
    expect(stage.scene.getObjectByName(PART.wall('w1'))).toBeUndefined();
    expect(stage.scene.getObjectByName(PART.wallFace('w1'))).toBeUndefined();
    // Seen from the south, where the wall would be hidden to see in.
    stage.showFrom(new Vector3(2, 8, 12), true);
    stage.scene.updateMatrixWorld(true);
    expect(stage.openingAt(new Raycaster(new Vector3(2, 5, 0.05), new Vector3(0, -1, 0)))).toBe(id);
    stage.setSelectedWall(id);
    expect(stage.scene.getObjectByName('wall-outline')).toBeDefined();
  });
});
