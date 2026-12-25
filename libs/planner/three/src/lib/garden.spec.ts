import {
  buildGeometry,
  DEFAULT_HOUSE_FINISHES,
  EMPTY_GARDEN,
  GARDEN,
  type GardenFence,
  type GardenPool,
  type HeightPoint,
  type HouseGarden,
  type HouseLayout,
  type HouseRoom,
  rectangle,
} from '@spacecraft/planner/engine';
import type { SceneItem } from '@spacecraft/shared/models';
import {
  BoxGeometry,
  type BufferGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Raycaster,
  Vector3,
  type WebGLRenderer,
  type Material,
  NotEqualStencilFunc,
} from 'three';
import type { AssetCache, ModelTemplate } from './assets';
import { FurnitureLayer, type FurnitureLookup } from './furniture';
import {
  buildGardenElements,
  buildGround,
  drape,
  GARDEN_PART,
  GardenMaterials,
  groundSurface,
  stripOutline,
} from './garden-builder';
import type { HouseModel } from './house-builder';
import { Sky } from './sky';
import { HouseStage } from './house-stage';
import { MM } from './room-builder';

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

// A 4 x 3 m room at the origin, on a plot from -5 m to 15 m east and -5 m to 10 m north.
const room: HouseRoom = {
  id: 'a',
  name: 'Lounge',
  floorLevel: 0,
  x: 0,
  y: 0,
  rotationDeg: 0,
  geometry: buildGeometry({ kind: 'rectangle', widthMm: 4000, depthMm: 3000 }, 2500),
};
const plotted = (points: HeightPoint[] = []): HouseLayout => ({
  schemaVersion: 2,
  floors: [{ level: 0, name: 'Ground floor', heightMm: 2800 }],
  stairs: [],
  roofs: [],
  plot: {
    outline: rectangle(-5000, -5000, 15000, 10000),
    ground: { mode: points.length ? 'sloped' : 'flat', points, cover: 'grass', areas: [] },
  },
});
const garden = (g: Partial<HouseGarden>): HouseGarden => ({ ...EMPTY_GARDEN, ...g });
// Height points every metre (few points blend towards their average), `rise(x)` at each.
const shaped = (rise: (x: number) => number): HeightPoint[] =>
  Array.from({ length: 21 }, (_, i) => -5000 + i * 1000).flatMap((x) =>
    Array.from({ length: 16 }, (_, j) => -5000 + j * 1000).map((y) => ({
      id: `h${x}_${y}`,
      x,
      y,
      heightMm: Math.round(rise(x)),
    })),
  );
// Rising 400 mm a metre eastwards from x 6000, level by the house.
const slope = shaped((x) => Math.max(0, x - 6000) * 0.4);

/** The plan area (m2) of a ground mesh, from its triangles. */
function planArea(geometry: BufferGeometry): number {
  const p = geometry.getAttribute('position');
  let total = 0;
  for (let i = 0; i < p.count; i += 3) {
    const [ax, az, bx, bz, cx, cz] = [
      p.getX(i),
      p.getZ(i),
      p.getX(i + 1),
      p.getZ(i + 1),
      p.getX(i + 2),
      p.getZ(i + 2),
    ];
    total += Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2;
  }
  return total;
}

const named = (root: Object3D, name: string): Mesh => {
  const found = root.getObjectByName(name);
  if (!(found instanceof Mesh)) throw new Error(`No ${name}`);
  return found;
};

const pool = (over: Partial<GardenPool> = {}): GardenPool => ({
  id: 'po1',
  kind: 'pool',
  shape: 'rectangle',
  x: 10000,
  y: 2500,
  widthMm: 3000,
  lengthMm: 4000,
  rotationDeg: 0,
  outline: [],
  depthMm: 1400,
  deepEndMm: null,
  rimMm: 0,
  surround: 'paving-sandstone',
  surroundMm: 500,
  ...over,
});

const picket = (gates: GardenFence['gates'] = []): GardenFence => ({
  id: 'fe1',
  style: 'picket',
  points: [
    { x: 7000, y: -5000 },
    { x: 7000, y: 10000 },
  ],
  heightMm: 1200,
  colour: '#FFFFFF',
  gates,
});

describe('the ground', () => {
  it('covers the plot, cut by the grid, at the ground height, with UVs in tiles of its texture', () => {
    const surface = groundSurface([room], plotted());
    if (!surface) throw new Error('a plot');
    const geometry = drape(surface.plot, surface.grid, surface.height, 0, [], { widthM: 2, heightM: 2 });
    expect(planArea(geometry)).toBeCloseTo(20 * 15, 3);
    const p = geometry.getAttribute('position');
    expect(Math.max(...Array.from({ length: p.count }, (_, i) => Math.abs(p.getY(i))))).toBe(0);
    // Faces up.
    expect(geometry.getAttribute('normal').getY(0)).toBeCloseTo(1);
    const uv = geometry.getAttribute('uv');
    const us = Array.from({ length: uv.count }, (_, i) => uv.getX(i));
    expect(Math.max(...us) - Math.min(...us)).toBeCloseTo(10); // 20 m in 2 m tiles.
  });

  it('leaves a hole where a pool is', () => {
    const surface = groundSurface([room], plotted());
    if (!surface) throw new Error('a plot');
    const materials = new GardenMaterials();
    const ground = buildGround(surface, plotted(), [pool()], '#FFFFFF', materials);
    expect(planArea(named(ground, GARDEN_PART.terrain).geometry)).toBeCloseTo(300 - 12, 3);
  });

  it('follows a slope, levels the house’s pad and holds the rising ground back with a retaining edge', () => {
    const layout = plotted(slope);
    const surface = groundSurface([room], layout);
    if (!surface) throw new Error('a plot');
    const ground = buildGround(surface, layout, [], '#ABCDEF', new GardenMaterials());
    const terrain = named(ground, GARDEN_PART.terrain).geometry.getAttribute('position');
    const top = Math.max(...Array.from({ length: terrain.count }, (_, i) => terrain.getY(i)));
    expect(top).toBeCloseTo((0.4 * 9000 - 6) * MM, 1);
    expect(ground.getObjectByName(GARDEN_PART.pad)).toBeTruthy();
    // The pad reaches 1 m past the walls (to x 5000 and a bit); the ground there is level, so no edge is needed...
    expect(ground.getObjectByName('garden-retaining')).toBeUndefined();
    // ...until the slope starts at the pad: then a stone edge holds it back.
    const steep = plotted(shaped((x) => Math.max(0, x - 4000) * 0.4));
    const s2 = groundSurface([room], steep);
    if (!s2) throw new Error('a plot');
    const held = buildGround(s2, steep, [], '#ABCDEF', new GardenMaterials());
    expect(held.getObjectByName('garden-retaining')).toBeTruthy();
    // Falling away instead: a plinth in the outside walls' colour.
    const falling = plotted(shaped((x) => -Math.max(0, x - 4000) * 0.4));
    const s3 = groundSurface([room], falling);
    if (!s3) throw new Error('a plot');
    const plinth = named(buildGround(s3, falling, [], '#ABCDEF', new GardenMaterials()), 'garden-plinth');
    expect((plinth.material as MeshStandardMaterial).color.getHexString()).toBe('abcdef');
  });
});

describe('the garden', () => {
  function elements(g: HouseGarden, points: HeightPoint[] = []) {
    const surface = groundSurface([room], plotted(points));
    if (!surface) throw new Error('a plot');
    return buildGardenElements(surface, g, new GardenMaterials());
  }
  const instances = (group: Group) =>
    group
      .getObjectByName(GARDEN_PART.boxes)
      ?.children.filter((c): c is InstancedMesh => c instanceof InstancedMesh) ?? [];

  it('draws a fence as instanced boxes, one draw per material, each naming its fence, with gaps for gates', () => {
    const whole = instances(elements(garden({ fences: [picket()] })));
    expect(whole.length).toBe(2); // Pickets and rails; posts.
    const total = (meshes: InstancedMesh[]) => meshes.reduce((n, m) => n + m.count, 0);
    const count = total(whole);
    expect(count).toBeGreaterThan(100);
    for (const mesh of whole) {
      expect((mesh.userData['owners'] as { id: string }[]).every((o) => o.id === 'fe1')).toBe(true);
    }
    const gated = instances(
      elements(garden({ fences: [picket([{ id: 'ga1', type: 'double', atMm: 7500, widthMm: 3000 }])] })),
    );
    // 3 m without pickets, less the two gate posts and two leaves.
    expect(total(gated)).toBeLessThan(count - 15);
  });

  it('stands a fence on the ground it crosses', () => {
    const fence = {
      ...picket(),
      points: [
        { x: 6000, y: 0 },
        { x: 14000, y: 0 },
      ],
    };
    const boxes = instances(elements(garden({ fences: [fence] }), slope))[0];
    const m = new Matrix4();
    const ys = Array.from({ length: boxes.count }, (_, i) => {
      boxes.getMatrixAt(i, m);
      return new Vector3().setFromMatrixPosition(m).y;
    });
    // Low pieces at the west end, about 3 m higher at the east end.
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(2.8);
  });

  it('fills a pool with level water below its rim, inside tiled sides and a surround', () => {
    const group = elements(garden({ pools: [pool({ rimMm: 300 })] }));
    const water = named(group, 'pool-water').geometry.getAttribute('position');
    expect(water.getY(0)).toBeCloseTo((300 - 150) * MM);
    expect(planArea(named(group, 'pool-surround').geometry)).toBeCloseTo(4 * 5 - 12, 3);
    // Standing 300 mm proud of flat ground, it has a skirt down to it.
    expect(group.getObjectByName('pool-skirt')).toBeTruthy();
    // Its opening is marked before the ground beyond the plot is drawn, which leaves it out.
    const opening = named(group, 'pool-opening');
    const ground = new Sky().ground;
    expect(opening.renderOrder).toBeLessThan(ground.renderOrder);
    expect((opening.material as Material).stencilRef).toBe(ground.material.stencilRef);
    expect(ground.material.stencilFunc).toBe(NotEqualStencilFunc);
    expect(planArea(opening.geometry)).toBeCloseTo(12, 3);
    expect(group.getObjectByName(GARDEN_PART.pool('po1'))?.userData['garden']).toEqual({
      kind: 'pools',
      id: 'po1',
    });
  });

  it('raises a deck on posts down to the ground', () => {
    const deck = {
      id: 'sf1',
      material: 'decking' as const,
      outline: rectangle(8000, 0, 11000, 3000),
      raisedMm: 600,
      edging: false,
    };
    const group = elements(garden({ surfaces: [deck] }));
    const top = named(group.getObjectByName(GARDEN_PART.surface('sf1')) ?? group, 'deck-top');
    expect(top.geometry.getAttribute('position').getY(0)).toBeCloseTo(0.6);
    expect(instances(group).reduce((n, b) => n + b.count, 0)).toBeGreaterThanOrEqual(8);
  });

  it('makes a path a strip as wide as it is, round its corners', () => {
    const strip = stripOutline(
      [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 3000 },
      ],
      1000,
    );
    const area = Math.abs(
      strip.reduce(
        (s, p, i) => s + p.x * strip[(i + 1) % strip.length].y - strip[(i + 1) % strip.length].x * p.y,
        0,
      ) / 2,
    );
    expect(area / 1_000_000).toBeCloseTo(7, 1);
  });
});

describe('garden items', () => {
  function template(): ModelTemplate {
    const root = new Group();
    root.add(
      new Mesh(new BoxGeometry(1, 2, 1), new MeshStandardMaterial({ name: 'leaves' })),
      new Mesh(new BoxGeometry(0.2, 1, 0.2), new MeshStandardMaterial({ name: 'trunk' })),
    );
    return { root, size: new Vector3(1, 2, 1), base: new Vector3(0.5, 0, 0.5) };
  }
  const tree = (id: string, x: number, size = 2000): SceneItem => ({
    id,
    catalogueItemId: 'tree',
    variant: null,
    position: { x, y: 6000, elevationMm: 0 },
    rotationDeg: 0,
    dimensionsMm: { w: size / 2, d: size / 2, h: size },
    locked: false,
  });
  const lookup: FurnitureLookup = () => ({ modelUrl: '/m/tree.glb', variants: new Map() });

  it('draws three or more copies of a model, of any size, as instances, and picks each by id', async () => {
    // The asset cache hands out one template per model.
    const shared = Promise.resolve(template());
    const assets = { model: vi.fn(() => shared) } as unknown as AssetCache;
    const layer = new FurnitureLayer(assets, vi.fn(), vi.fn(), { instancing: true });
    layer.sync([tree('g1', 0), tree('g2', 3000, 4000), tree('g3', 6000, 1000)], lookup, null, new Set());
    await new Promise((r) => setTimeout(r));
    expect(layer.instancedMeshes.map((m) => m.count)).toEqual([3, 3]);
    // As the stage picks: hidden copies (drawn by the instances) don't count.
    const shown = (o: Object3D | null): boolean => !o || (o.visible && shown(o.parent));
    const hit = new Raycaster(new Vector3(3, 1, 10), new Vector3(0, 0, -1))
      .intersectObject(layer.group, true)
      .filter((h) => shown(h.object))[0];
    expect(hit.object).toBeInstanceOf(InstancedMesh);
    expect(FurnitureLayer.itemIdOfHit(hit)).toBe('g2');
    // The selected one is drawn on its own, with its outline.
    layer.sync([tree('g1', 0), tree('g2', 3000, 4000), tree('g3', 6000, 1000)], lookup, 'g2', new Set());
    expect(layer.instancedMeshes).toHaveLength(0);
    layer.dispose();
  });
});

describe('HouseStage with a garden', () => {
  async function stage(points: HeightPoint[] = []) {
    const assets = {
      model: vi.fn(() => new Promise(() => undefined)),
      texture: vi.fn(),
      floor: vi.fn(() => Promise.reject(new Error('offline'))),
      textureSet: vi.fn(() => Promise.reject(new Error('offline'))),
      isOwned: () => false,
    } as unknown as AssetCache;
    const s = new HouseStage({
      renderer: { localClippingEnabled: false } as unknown as WebGLRenderer,
      assets,
      shadowMapSize: 512,
      requestRender: vi.fn(),
    });
    const model: HouseModel = { rooms: [room], layout: plotted(points), finishes: DEFAULT_HOUSE_FINISHES };
    await s.setHouse(model);
    s.setScenes(new Map(), () => undefined);
    return s;
  }
  const down = (x: number, y: number) =>
    new Raycaster(new Vector3(x * MM, 20, -y * MM), new Vector3(0, -1, 0));

  it('picks the ground, a fence and a garden item, and only with the ground floor edited', async () => {
    const s = await stage();
    expect(s.pick(down(10000, 5000))).toMatchObject({ kind: 'ground' });
    s.setGarden(
      garden({
        fences: [picket()],
        items: [
          {
            ...{ id: 'g1', catalogueItemId: 'c', variant: null },
            position: { x: 10000, y: 0, elevationMm: 0 },
            rotationDeg: 0,
            dimensionsMm: { w: 800, d: 800, h: 800 },
            locked: false,
          },
        ],
      }),
    );
    expect(s.pick(down(7000, 2000))).toMatchObject({ kind: 'garden', owner: { kind: 'fences', id: 'fe1' } });
    expect(s.pick(down(10000, 0))).toMatchObject({ kind: 'item', roomId: GARDEN, itemId: 'g1' });
    // The house still wins over the ground under it.
    expect(s.pick(down(2000, 1500))).toMatchObject({ kind: 'room', roomId: 'a' });
    s.setView({ level: 1, showAbove: false, walls: 'cut', showRoofs: false });
    expect(s.pick(down(10000, 0))).toBeNull();
  });

  it('walks the plot with the garden’s fences in the way, and stands items on the ground', async () => {
    const s = await stage(slope);
    s.setGarden(garden({ fences: [picket()] }));
    expect(s.walk?.outdoors?.barriers).toHaveLength(1);
    expect(s.groundHeight({ x: 11000, y: 0 })).toBeCloseTo(2000, 0);
    s.setGarden(
      garden({
        items: [
          {
            id: 'g1',
            catalogueItemId: 'c',
            variant: null,
            position: { x: 11000, y: 0, elevationMm: 100 },
            rotationDeg: 0,
            dimensionsMm: { w: 800, d: 800, h: 800 },
            locked: false,
          },
        ],
      }),
    );
    const holder = s.scene.getObjectByName('item:g1');
    expect(holder?.position.y).toBeCloseTo(2.1, 2);
    // The sky's ground goes below the lowest ground, here the level pad.
    expect(s.scene.getObjectByName('sky-ground')?.position.y).toBeLessThan(-0.02);
  });
});
