import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  emptyScene,
  type HouseLayout,
  type HouseRoom,
  openWall,
} from '@spacecraft/planner/engine';
import type { SceneDocument, SceneItem } from '@spacecraft/shared/models';
import {
  Mesh,
  type MeshStandardMaterial,
  type Object3D,
  Raycaster,
  Vector3,
  type WebGLRenderer,
} from 'three';
import type { AssetCache } from './assets';
import { FURNITURE_PART } from './furniture';
import { HOUSE_PART, type HouseModel } from './house-builder';
import { DEFAULT_HOUSE_VIEW, HouseStage, LOW_WALL_MM } from './house-stage';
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

function room(id: string, x: number, floorLevel = 0): HouseRoom {
  return {
    id,
    name: id,
    floorLevel,
    x,
    y: 0,
    rotationDeg: 0,
    geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500),
  };
}

const layout: HouseLayout = {
  schemaVersion: 1,
  floors: [
    { level: 0, name: 'Ground floor', heightMm: 2800 },
    { level: 1, name: 'First floor', heightMm: 2800 },
  ],
  stairs: [],
  roofs: [
    {
      id: 'r1',
      level: 1,
      type: 'gable',
      x: 2000,
      y: 1500,
      widthMm: 4200,
      depthMm: 3200,
      rotationDeg: 0,
      pitchDeg: 35,
      overhangMm: 300,
    },
  ],
};

const model: HouseModel = {
  rooms: [room('a', 0), room('b', 4100), room('up', 0, 1)],
  layout,
  finishes: DEFAULT_HOUSE_FINISHES,
};

const sofa: SceneItem = {
  id: 'i1',
  catalogueItemId: 'c1',
  variant: null,
  position: { x: 2000, y: 1500, elevationMm: 0 },
  rotationDeg: 0,
  dimensionsMm: { w: 800, d: 800, h: 800 },
  locked: false,
};

function scenes(): Map<string, SceneDocument> {
  const painted: SceneDocument = {
    ...emptyScene(),
    items: [sofa],
    finishes: {
      ...emptyScene().finishes,
      wallDefault: { kind: 'paint', colour: '#123456', sheen: 'matte' },
    },
  };
  return new Map([
    ['a', painted],
    ['b', emptyScene()],
    ['up', emptyScene()],
  ]);
}

async function stage(): Promise<HouseStage> {
  const assets = {
    model: vi.fn(() => new Promise(() => undefined)),
    texture: vi.fn(),
    floor: vi.fn(() => Promise.reject(new Error('offline'))),
    isOwned: () => false,
  } as unknown as AssetCache;
  const s = new HouseStage({
    renderer: { localClippingEnabled: false } as unknown as WebGLRenderer,
    assets,
    shadowMapSize: 512,
    requestRender: vi.fn(),
  });
  await s.setHouse(model);
  s.setScenes(scenes(), () => undefined);
  return s;
}

const named = (root: Object3D, name: string): Object3D => {
  const found = root.getObjectByName(name);
  if (!found) throw new Error(`No ${name}`);
  return found;
};

function visible(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}

/** A ray from `from` towards `to`, both in scene metres. */
function ray(from: [number, number, number], to: [number, number, number]): Raycaster {
  const origin = new Vector3(...from);
  return new Raycaster(origin, new Vector3(...to).sub(origin).normalize());
}

describe('HouseStage', () => {
  it('shows the floors up to the edited one, the ones above and their roofs only when asked', async () => {
    const s = await stage();
    const up = named(s.scene, HOUSE_PART.floor(1));
    const roof = named(s.scene, HOUSE_PART.roof('r1'));
    expect(up.visible).toBe(false);
    expect(roof.visible).toBe(false);

    s.setView({ ...DEFAULT_HOUSE_VIEW, showAbove: true, showRoofs: true });
    expect(up.visible).toBe(true);
    expect(roof.visible).toBe(true);
    // The floors above are scenery: no furniture there in orbit.
    // Editing the top floor, its roof shows with Roofs on (just added, it must be seen), and goes with Roofs off.
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 1, showRoofs: true });
    expect(roof.visible).toBe(true);
    expect(named(s.scene, HOUSE_PART.floor(0)).visible).toBe(true);
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 1, showRoofs: false });
    expect(roof.visible).toBe(false);
    // Editing the ground floor, the roof over the first floor needs the floors above.
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 0, showRoofs: true });
    expect(roof.visible).toBe(false);
  });

  it('shows every floor, ceiling and roof in the walkthrough', async () => {
    const s = await stage();
    s.showFrom(new Vector3(2, 1.6, -1.5), false);
    expect(named(s.scene, HOUSE_PART.floor(1)).visible).toBe(true);
    expect(named(s.scene, HOUSE_PART.roof('r1')).visible).toBe(true);
    expect(named(named(s.scene, HOUSE_PART.room('a')), PART.ceiling).visible).toBe(true);
    s.showFrom(new Vector3(2, 10, 10), true);
    expect(named(s.scene, HOUSE_PART.floor(1)).visible).toBe(false);
    expect(named(named(s.scene, HOUSE_PART.room('a')), PART.ceiling).visible).toBe(false);
  });

  it('cuts away the outside walls facing the camera, with their faces, and keeps the rest', async () => {
    const s = await stage();
    // From the south (+z), above: a's and b's south walls face the camera.
    s.showFrom(new Vector3(4, 8, 12), true);
    const roomA = named(s.scene, HOUSE_PART.room('a'));
    expect(named(s.scene, HOUSE_PART.piece('a', 'w1', 0)).visible).toBe(false);
    expect(named(roomA, PART.wallFace('w1')).visible).toBe(false);
    expect(named(s.scene, HOUSE_PART.piece('a', 'w3', 0)).visible).toBe(true);
    expect(named(roomA, PART.wallFace('w3')).visible).toBe(true);
    // The wall a and b share is never cut away.
    expect(named(s.scene, HOUSE_PART.piece('a', 'w2', 0)).visible).toBe(true);

    s.setView({ ...DEFAULT_HOUSE_VIEW, walls: 'full' });
    s.showFrom(new Vector3(4, 8, 12), true);
    expect(named(s.scene, HOUSE_PART.piece('a', 'w1', 0)).visible).toBe(true);
  });

  it('lowers the edited floor’s walls with a cut, and leaves the floors below whole', async () => {
    const s = await stage();
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 1, walls: 'low' });
    const upFace = named(named(s.scene, HOUSE_PART.room('up')), PART.wallFace('w1')) as Mesh;
    const groundFace = named(named(s.scene, HOUSE_PART.room('a')), PART.wallFace('w1')) as Mesh;
    const plane = (upFace.material as MeshStandardMaterial).clippingPlanes?.[0];
    expect(plane?.constant).toBeCloseTo((2800 + LOW_WALL_MM) / 1000);
    expect((groundFace.material as MeshStandardMaterial).clippingPlanes ?? []).toEqual([]);

    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 1, walls: 'full' });
    expect((upFace.material as MeshStandardMaterial).clippingPlanes ?? []).toEqual([]);
  });

  it('paints each room with its design and keeps its furniture through a rebuild', async () => {
    const s = await stage();
    const face = () => named(named(s.scene, HOUSE_PART.room('a')), PART.wallFace('w2')) as Mesh;
    expect((face().material as MeshStandardMaterial).color.getHexString()).toBe('123456');
    expect(named(s.scene, HOUSE_PART.room('a')).getObjectByName(FURNITURE_PART.item('i1'))).toBeDefined();

    await s.setHouse({ ...model, rooms: model.rooms.map((r) => (r.id === 'b' ? { ...r, x: 4200 } : r)) });
    expect((face().material as MeshStandardMaterial).color.getHexString()).toBe('123456');
    expect(named(s.scene, HOUSE_PART.room('a')).getObjectByName(FURNITURE_PART.item('i1'))).toBeDefined();

    // A room gone from the house takes its furniture with it.
    await s.setHouse({ ...model, rooms: model.rooms.filter((r) => r.id !== 'a') });
    expect(s.scene.getObjectByName(FURNITURE_PART.item('i1'))).toBeUndefined();
  });

  it('picks a room by its floor, a wall, an item with its room, and sees through ceilings', async () => {
    const s = await stage();
    s.showFrom(new Vector3(2, 10, 10), true);
    expect(s.pick(ray([6, 5, -1.5], [6, 0, -1.5]))).toMatchObject({ kind: 'room', roomId: 'b' });
    expect(s.pick(ray([2, 1, -10], [2, 1, -1.5]))).toMatchObject({ kind: 'wall', roomId: 'a', wallId: 'w3' });
    expect(s.pick(ray([2, 5, -1.5], [2, 0, -1.5]))).toMatchObject({
      kind: 'item',
      roomId: 'a',
      itemId: 'i1',
    });

    // In the walkthrough the ceilings show, and a ray from above still reaches the floor under them.
    s.showFrom(new Vector3(6, 1.6, -1.5), false);
    s.setView({ ...DEFAULT_HOUSE_VIEW, showAbove: false });
    expect(s.pick(ray([6, 2.7, -1.5], [6, 0, -1.5]))).toMatchObject({ kind: 'room', roomId: 'b' });
  });

  it('picks what shows over a lowered wall, not the part of the wall that is cut off', async () => {
    const s = await stage();
    // Through the top of the wall a and b share, down to b's floor.
    const over = () => s.pick(ray([3, 2.2, -1.5], [6, 0, -1.5]));
    s.setView({ ...DEFAULT_HOUSE_VIEW, walls: 'full' });
    s.showFrom(new Vector3(-6, 8, -1.5), true);
    expect(over()).toMatchObject({ kind: 'wall' });
    s.setView({ ...DEFAULT_HOUSE_VIEW, walls: 'low' });
    expect(over()).toMatchObject({ kind: 'room', roomId: 'b' });
    expect(s.pick(ray([3, 1, -1.5], [6, 0.9, -1.5]))).toMatchObject({ kind: 'wall' });
  });

  it('finds a removed wall by its strip on the floor, from every side, and outlines it', async () => {
    const s = await stage();
    const open = model.rooms.map((r) =>
      r.id === 'a' ? { ...r, geometry: openWall(r.geometry, 'w1')?.geometry ?? r.geometry } : r,
    );
    await s.setHouse({ ...model, rooms: open });
    // From the south, where the wall would be cut away.
    s.showFrom(new Vector3(2, 8, 12), true);
    expect(s.pick(ray([2, 5, 0.05], [2, 0, 0.05]))).toMatchObject({
      kind: 'opening',
      roomId: 'a',
      openingId: 'o1',
    });
    s.setOutline({ kind: 'opening', roomId: 'a', openingId: 'o1' });
    expect(s.scene.getObjectByName('house-outline')).toBeDefined();
    // The floor's edge above it shows only with the floor that stands on it.
    const band = named(s.scene, HOUSE_PART.band);
    expect(band.visible).toBe(false);
    s.setView({ ...DEFAULT_HOUSE_VIEW, showAbove: true });
    expect(band.visible).toBe(true);
  });

  it('hides the ground when looking down into a basement', async () => {
    const s = await stage();
    const ground = (s as unknown as { sky: { ground: Object3D } }).sky.ground;
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: -1 });
    expect(ground.visible).toBe(false);
    s.setView({ ...DEFAULT_HOUSE_VIEW, level: 0 });
    expect(ground.visible).toBe(true);
  });

  it('outlines the selected room and clears the outline for a picture', async () => {
    const s = await stage();
    s.setOutline({ kind: 'room', roomId: 'a' });
    const outline = () => s.scene.getObjectByName('house-outline');
    expect(outline()).toBeDefined();
    expect(s.drawClean(() => visible(outline() as Object3D))).toBe(false);
    expect(visible(outline() as Object3D)).toBe(true);
    s.setOutline(null);
    expect(outline()).toBeUndefined();
  });
});
