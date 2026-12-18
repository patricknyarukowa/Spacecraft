import type { SceneItem } from '@spacecraft/shared/models';
import { buildGeometry, emptyScene, setFloor, setWallFinish } from '@spacecraft/planner/engine';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Texture, Vector3 } from 'three';
import type { AssetCache, FloorTextures, ModelTemplate } from './assets';
import { applyFinishes, SHEEN_ROUGHNESS } from './finishes';
import { FURNITURE_PART, FurnitureLayer, type FurnitureLookup } from './furniture';
import { buildRoom, PART } from './room-builder';
import { EYE_HEIGHT, WalkControls } from './walkthrough';

const geometry = buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500);

function material(group: Group, name: string): MeshStandardMaterial {
  const mesh = group.getObjectByName(name);
  if (!(mesh instanceof Mesh)) throw new Error(`No mesh ${name}`);
  return mesh.material as MeshStandardMaterial;
}

describe('applyFinishes', () => {
  it('paints walls with their sheen, shows photo walls and falls back to paint without a photo', () => {
    const room = buildRoom(geometry);
    const photo = new Texture();
    let scene = setWallFinish(emptyScene(), null, { kind: 'paint', colour: '#7A8F7B', sheen: 'satin' });
    scene = setWallFinish(scene, 'w2', { kind: 'paint', colour: '#C46F4E', sheen: 'gloss' });
    scene = setWallFinish(scene, 'w3', { kind: 'photo', colour: '#FFFFFF', sheen: 'matte' });
    scene = setWallFinish(scene, 'w4', { kind: 'photo', colour: '#112233', sheen: 'matte' });

    applyFinishes(room, geometry, scene.finishes, { walls: new Map([['w3', photo]]), floor: null });

    expect(material(room, PART.wallFace('w1')).color.getHexString()).toBe('7a8f7b');
    expect(material(room, PART.wallFace('w1')).roughness).toBe(SHEEN_ROUGHNESS.satin);
    expect(material(room, PART.wallFace('w2')).roughness).toBe(SHEEN_ROUGHNESS.gloss);
    expect(material(room, PART.wallFace('w3')).map).toBe(photo);
    expect(material(room, PART.wallFace('w4')).map).toBeNull();
    expect(material(room, PART.wallFace('w4')).color.getHexString()).toBe('112233');
  });

  it('tiles the floor at its real-world size and turns it', () => {
    const room = buildRoom(geometry);
    const maps: FloorTextures = { color: new Texture(), normal: new Texture(), roughness: new Texture() };

    applyFinishes(room, geometry, setFloor(emptyScene(), 'pine', 90).finishes, {
      walls: new Map(),
      floor: maps,
    });

    const floor = material(room, PART.floor);
    expect(floor.map).toBe(maps.color);
    expect(floor.normalMap).toBe(maps.normal);
    expect(maps.color.repeat.x).toBeCloseTo(1 / 1.3);
    expect(maps.color.repeat.y).toBeCloseTo(1 / 0.65);
    expect(maps.roughness.rotation).toBeCloseTo(Math.PI / 2);
  });
});

describe('FurnitureLayer', () => {
  // A 2 x 1 x 0.5 model whose base is off-centre, with a fabric and a wood part.
  function template(): ModelTemplate {
    const root = new Group();
    const fabric = new MeshStandardMaterial({ name: 'fabric' });
    const wood = new MeshStandardMaterial({ name: 'wood' });
    root.add(new Mesh(new BoxGeometry(2, 1, 0.5), fabric), new Mesh(new BoxGeometry(0.1, 0.1, 0.1), wood));
    return { root, size: new Vector3(2, 1, 0.5), base: new Vector3(1, -0.5, 0) };
  }

  function setup() {
    let resolve: (t: ModelTemplate) => void = () => undefined;
    const pending = new Promise<ModelTemplate>((r) => (resolve = r));
    const assets = { model: vi.fn(() => pending) } as unknown as AssetCache;
    const changes = vi.fn();
    const layer = new FurnitureLayer(assets, changes);
    return {
      layer,
      assets,
      changes,
      load: async () => {
        resolve(template());
        await pending;
        await Promise.resolve();
      },
    };
  }

  const lookup: FurnitureLookup = () => ({
    modelUrl: '/m/sofa.glb',
    variants: new Map([['Sage', '#8A9E8B']]),
  });
  const sofa = (over: Partial<SceneItem> = {}): SceneItem => ({
    id: 'i1',
    catalogueItemId: 'c1',
    variant: 'Sage',
    position: { x: 2000, y: 1000, elevationMm: 0 },
    rotationDeg: 90,
    dimensionsMm: { w: 1800, d: 900, h: 850 },
    locked: false,
    ...over,
  });

  it('shows a box while the model loads, then a copy scaled to the item and tinted for its variant', async () => {
    const { layer, assets, load } = setup();
    layer.sync([sofa()], lookup, null, new Set());

    const holder = layer.group.getObjectByName(FURNITURE_PART.item('i1'));
    expect(holder?.position.toArray()).toEqual([2, 0, -1]);
    expect(holder?.rotation.y).toBeCloseTo(Math.PI / 2);
    expect(holder?.getObjectByName('placeholder')?.scale.toArray()).toEqual([1.8, 0.85, 0.9]);

    await load();

    const model = holder?.getObjectByName('model')?.children[0];
    expect(model?.scale.x).toBeCloseTo(0.9);
    expect(model?.scale.y).toBeCloseTo(0.85);
    expect(model?.scale.z).toBeCloseTo(1.8);
    expect(holder?.getObjectByName('placeholder')).toBeUndefined();
    const [fabric, wood] = (model?.children ?? []).map((m) => (m as Mesh).material as MeshStandardMaterial);
    expect(fabric.color.getHexString()).toBe('8a9e8b');
    expect(wood.name).toBe('wood');
    expect(assets.model).toHaveBeenCalledTimes(1);
  });

  it('reports how many models are loading, including none for an empty design', async () => {
    let resolve: (t: ModelTemplate) => void = () => undefined;
    const pending = new Promise<ModelTemplate>((r) => (resolve = r));
    const assets = { model: vi.fn(() => pending) } as unknown as AssetCache;
    const counts: number[] = [];
    const layer = new FurnitureLayer(assets, vi.fn(), (count) => counts.push(count));

    layer.sync([], lookup, null, new Set());
    expect(counts).toEqual([0]);

    layer.sync([sofa()], lookup, null, new Set());
    expect(counts.at(-1)).toBe(1);
    resolve(template());
    await new Promise((r) => setTimeout(r, 0));
    expect(counts.at(-1)).toBe(0);
  });

  it('outlines the selected item, shows the rotate handle for unlocked items and removes deleted ones', () => {
    const { layer } = setup();
    layer.sync([sofa(), sofa({ id: 'i2', locked: true })], lookup, 'i1', new Set(['i2']));

    expect(layer.group.getObjectByName(FURNITURE_PART.item('i1'))?.getObjectByName('outline')).toBeTruthy();
    expect(layer.group.getObjectByName(FURNITURE_PART.item('i2'))?.getObjectByName('outline')).toBeTruthy();
    expect(layer.group.getObjectByName(FURNITURE_PART.rotateHandle)?.visible).toBe(true);

    layer.sync([sofa({ id: 'i2', locked: true })], lookup, 'i2', new Set());

    expect(layer.group.getObjectByName(FURNITURE_PART.item('i1'))).toBeUndefined();
    expect(layer.group.getObjectByName(FURNITURE_PART.rotateHandle)?.visible).toBe(false);
  });

  it('finds the item id from any mesh inside it', () => {
    const { layer } = setup();
    layer.sync([sofa()], lookup, null, new Set());
    const box = layer.group.getObjectByName('placeholder') ?? null;

    expect(FurnitureLayer.itemIdOf(box)).toBe('i1');
    expect(FurnitureLayer.itemIdOf(layer.group)).toBeNull();
  });
});

describe('WalkControls', () => {
  function walker(canStand: (x: number, z: number) => boolean = () => true) {
    const camera = new PerspectiveCamera();
    const controls = new WalkControls(camera, canStand, vi.fn());
    controls.setEnabled(true);
    controls.place(2, -1.5, 0);
    return { camera, controls };
  }

  it('walks north at eye height with W and strafes with the joystick', () => {
    const { camera, controls } = walker();

    controls.key('KeyW', true);
    expect(controls.update(0.1)).toBe(true);
    expect(camera.position.z).toBeCloseTo(-1.64);
    expect(camera.position.y).toBe(EYE_HEIGHT);

    controls.key('KeyW', false);
    controls.setJoystick(1, 0);
    controls.update(0.1);
    expect(camera.position.x).toBeCloseTo(2.14);
  });

  it('slides along a wall instead of stopping', () => {
    // A wall just north at z = -1.55: forward-and-right still moves right.
    const { camera, controls } = walker((_x, z) => z > -1.55);
    controls.setJoystick(1, 1);

    controls.update(0.1);

    expect(camera.position.z).toBeCloseTo(-1.5);
    expect(camera.position.x).toBeGreaterThan(2);
  });

  it('stands on the ground under it: a stair tread, an upper floor', () => {
    const camera = new PerspectiveCamera();
    // Ground rising 0.2 m for every 0.25 m walked north (-z), as up a stair.
    const ground = (_x: number, z: number) => Math.max(0, Math.floor((-1.5 - z) / 0.25) * 0.2);
    const controls = new WalkControls(camera, () => true, vi.fn(), ground);
    controls.setEnabled(true);
    controls.place(2, -1.5, 0);
    expect(camera.position.y).toBe(EYE_HEIGHT);
    controls.key('KeyW', true);
    for (let i = 0; i < 10; i++) controls.update(0.1);
    expect(camera.position.z).toBeCloseTo(-2.9);
    expect(camera.position.y).toBeCloseTo(EYE_HEIGHT + 1);
  });

  it('ignores input while disabled and limits looking up and down', () => {
    const { camera, controls } = walker();
    controls.setEnabled(false);
    expect(controls.key('KeyW', true)).toBe(false);
    expect(controls.update(1)).toBe(false);

    controls.setEnabled(true);
    controls.look(0, -10_000);
    expect(camera.rotation.x).toBeCloseTo(1.2);
  });
});
