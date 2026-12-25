import {
  area,
  FLOOR_MATERIALS,
  type GardenFence,
  type GardenPool,
  type GardenSurface,
  GROUND_MATERIALS,
  groundGrid,
  type GroundGrid,
  heightAt,
  type HouseGarden,
  type HouseLayout,
  type HouseRoom,
  housePad,
  lineLength,
  offsetPolygon,
  openStretches,
  type Point,
  pointAlong,
  pointInPolygon,
  poolOutline,
} from '@spacecraft/planner/engine';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  ReplaceStencilOp,
  ShapeUtils,
  Vector2,
  Vector3,
} from 'three';
import { POOL_STENCIL } from './sky';
import { MM } from './room-builder';

/**
 * The plot and the garden in 3D (PLAN section 21.7): the ground draped over the engine's height grid and cut to the
 * plot, the house's level pad with its retaining edge or plinth, the natural cover's areas, and each version's
 * surfaces, paths, fences with their gates, pools and decks. Everything is built from the engine's data with no
 * loading: textures are attached later by the stage ({@link GardenMaterials.textured}). Fences, walls, posts and
 * stepping stones are instanced boxes, one draw call per material.
 */

/** Names of the garden's parts, so tests and the stage can find them. */
export const GARDEN_PART = {
  root: 'garden',
  ground: 'garden-ground',
  terrain: 'garden-terrain',
  pad: 'garden-pad',
  edge: 'garden-edge',
  cover: (id: string) => `garden-cover:${id}`,
  elements: 'garden-elements',
  surface: (id: string) => `garden-surface:${id}`,
  path: (id: string) => `garden-path:${id}`,
  pool: (id: string) => `garden-pool:${id}`,
  boxes: 'garden-boxes',
  items: 'garden-items',
} as const;

/** What the pick of a garden element returns. */
export interface GardenOwner {
  readonly kind: 'surfaces' | 'paths' | 'fences' | 'pools';
  readonly id: string;
}

/** Heights in the scene: the ground sits just under the floors, so a room's floor always wins. */
const GROUND_LIFT_MM = -6;
const COVER_LIFT_MM = -3;
const SURFACE_LIFT_MM: Record<string, number> = {
  lawn: 4,
  soil: 4,
  sand: 4,
  gravel: 8,
  concrete: 12,
  tiles: 12,
  decking: 30,
};
const PAVING_LIFT_MM = 15;
const PATH_LIFT_MM = 18;
/** The least step between the pad and the natural ground that gets a retaining edge or plinth. */
const EDGE_MIN_MM = 20;
const WATER_BELOW_RIM_MM = 150;

/** A texture set and how big one tile of it is, with a colour to show until it loads (or if it can't). */
export interface GardenTexture {
  readonly folder: 'ground' | 'floors';
  readonly id: string;
  readonly widthM: number;
  readonly heightM: number;
  readonly colour: string;
  readonly roughness: number;
}

const TEXTURE_IDS: Record<
  string,
  { folder: 'ground' | 'floors'; id: string; colour: string; roughness: number }
> = {
  grass: { folder: 'ground', id: 'grass', colour: '#7E9B62', roughness: 0.95 },
  lawn: { folder: 'ground', id: 'grass', colour: '#7E9B62', roughness: 0.95 },
  soil: { folder: 'ground', id: 'soil', colour: '#6E5242', roughness: 0.95 },
  sand: { folder: 'ground', id: 'sand', colour: '#D7C49A', roughness: 0.95 },
  rock: { folder: 'ground', id: 'rock', colour: '#8E877D', roughness: 0.9 },
  gravel: { folder: 'ground', id: 'gravel', colour: '#C9C3B8', roughness: 0.95 },
  'paving-sandstone': { folder: 'ground', id: 'paving-sandstone', colour: '#D9C3A0', roughness: 0.85 },
  'paving-slate': { folder: 'ground', id: 'paving-slate', colour: '#6F7378', roughness: 0.8 },
  'stepping-stones': { folder: 'ground', id: 'paving-slate', colour: '#6F7378', roughness: 0.8 },
  'paving-brick': { folder: 'ground', id: 'paving-brick', colour: '#A0675A', roughness: 0.85 },
  tiles: { folder: 'ground', id: 'pool-tiles', colour: '#7FC4D8', roughness: 0.3 },
  'pool-tiles': { folder: 'ground', id: 'pool-tiles', colour: '#7FC4D8', roughness: 0.3 },
  decking: { folder: 'floors', id: 'pine', colour: '#B48A62', roughness: 0.75 },
  concrete: { folder: 'floors', id: 'concrete', colour: '#B8B4AC', roughness: 0.85 },
};

/** The texture for a ground cover, surface, path or surround material. */
export function gardenTexture(material: string): GardenTexture {
  const t = TEXTURE_IDS[material] ?? TEXTURE_IDS['grass'];
  const size =
    t.folder === 'ground'
      ? GROUND_MATERIALS.find((m) => m.id === t.id)
      : FLOOR_MATERIALS.find((m) => m.id === t.id);
  return { ...t, widthM: size?.widthM ?? 1, heightM: size?.heightM ?? 1 };
}

/**
 * The garden's materials, shared by everything one stage builds: one per texture set (the stage gives each its maps
 * when they arrive) and one per plain colour. Disposed with the stage, not with the meshes.
 */
export class GardenMaterials {
  private readonly byTexture = new Map<string, MeshStandardMaterial>();
  private readonly byColour = new Map<string, MeshStandardMaterial>();
  private water: MeshStandardMaterial | null = null;
  private opening: MeshBasicMaterial | null = null;

  /** The material for a texture set; `userData.texture` says which, for the stage to load. */
  textured(texture: GardenTexture): MeshStandardMaterial {
    const key = `${texture.folder}/${texture.id}`;
    let material = this.byTexture.get(key);
    if (!material) {
      material = new MeshStandardMaterial({
        color: new Color(texture.colour),
        roughness: texture.roughness,
        metalness: 0,
        side: DoubleSide,
      });
      material.name = `garden:${key}`;
      material.userData['texture'] = texture;
      this.byTexture.set(key, material);
    }
    return material;
  }

  colour(hex: string, roughness = 0.85): MeshStandardMaterial {
    const key = `${hex.toUpperCase()}|${roughness}`;
    let material = this.byColour.get(key);
    if (!material) {
      material = new MeshStandardMaterial({ color: new Color(hex), roughness, metalness: 0 });
      material.name = `garden-colour:${key}`;
      this.byColour.set(key, material);
    }
    return material;
  }

  /** Draws nothing; marks where a pool's opening is on screen, for the ground beyond the plot to leave out. */
  openingMaterial(): MeshBasicMaterial {
    this.opening ??= new MeshBasicMaterial({
      name: 'garden-pool-opening',
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: POOL_STENCIL,
      stencilZPass: ReplaceStencilOp,
    });
    return this.opening;
  }

  waterMaterial(): MeshStandardMaterial {
    this.water ??= new MeshStandardMaterial({
      color: new Color('#5FA8BC'),
      roughness: 0.05,
      metalness: 0.1,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.water.name = 'garden-water';
    return this.water;
  }

  /** Every textured material, for the stage to attach maps to. */
  get texturedMaterials(): readonly MeshStandardMaterial[] {
    return [...this.byTexture.values()];
  }

  dispose(): void {
    for (const m of this.byTexture.values()) m.dispose();
    for (const m of this.byColour.values()) m.dispose();
    this.water?.dispose();
    this.opening?.dispose();
    this.byTexture.clear();
    this.byColour.clear();
    this.water = null;
    this.opening = null;
  }
}

/** The ground's shape for the plot, and the height under any point (house mm). */
export interface GroundSurface {
  readonly plot: readonly Point[];
  readonly grid: GroundGrid;
  readonly pad: readonly (readonly Point[])[];
  /** The ground with the house's pad levelled at 0: where items, fences and the walker stand. */
  height(p: Point): number;
  /** The natural ground, ignoring the pad: the ground mesh outside the pad. */
  natural(p: Point): number;
}

export function groundSurface(rooms: readonly HouseRoom[], layout: HouseLayout): GroundSurface | null {
  const plot = layout.plot;
  if (!plot || plot.outline.length < 3) return null;
  const grid = groundGrid(plot);
  const pad = housePad(rooms);
  return {
    plot: plot.outline,
    grid,
    pad,
    height: (p) => heightAt(grid, p, pad),
    natural: (p) => heightAt(grid, p),
  };
}

// ---- The ground ----

/**
 * The plot's ground: the terrain in its natural cover with pools cut out, the cover areas over it, and on a slope the
 * house's level pad with a retaining edge where the ground rises above it and a plinth (in the outside walls'
 * colour) where it falls away.
 */
export function buildGround(
  surface: GroundSurface,
  layout: HouseLayout,
  pools: readonly GardenPool[],
  outsideColour: string,
  materials: GardenMaterials,
): Group {
  const group = new Group();
  group.name = GARDEN_PART.ground;
  const plot = layout.plot;
  if (!plot) return group;
  const sloped = surface.grid.sloped;
  const water = pools.map(poolOutline);
  const pad = sloped ? surface.pad : [];

  const cover = gardenTexture(plot.ground.cover);
  const terrain = mesh(
    drape(surface.plot, surface.grid, surface.natural, GROUND_LIFT_MM, [...pad, ...water], cover),
    materials.textured(cover),
    GARDEN_PART.terrain,
  );
  terrain.castShadow = false;
  group.add(terrain);

  for (const a of plot.ground.areas) {
    const texture = gardenTexture(a.cover);
    group.add(
      mesh(
        drape(a.outline, surface.grid, surface.natural, COVER_LIFT_MM, [...pad, ...water], texture),
        materials.textured(texture),
        GARDEN_PART.cover(a.id),
      ),
    );
  }

  if (sloped && pad.length) {
    const flat = flatPolygons(pad, GROUND_LIFT_MM, cover);
    group.add(mesh(flat, materials.textured(cover), GARDEN_PART.pad));
    const edge = padEdges(surface, outsideColour, materials);
    if (edge) group.add(edge);
  }
  return group;
}

/** Walls round the pad from its level to the natural ground: stone where it holds the ground back, else a plinth. */
function padEdges(surface: GroundSurface, outsideColour: string, materials: GardenMaterials): Group | null {
  const up: number[] = [];
  const down: number[] = [];
  const step = Math.max(200, surface.grid.cellMm / 2);
  for (const polygon of surface.pad) {
    const ccw = area(polygon) >= 0 ? polygon : [...polygon].reverse();
    for (let i = 0; i < ccw.length; i++) {
      const a = ccw[i];
      const b = ccw[(i + 1) % ccw.length];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      // Outward normal of an anticlockwise outline.
      const n = { x: (b.y - a.y) / length, y: -(b.x - a.x) / length };
      const pieces = Math.max(1, Math.ceil(length / step));
      for (let k = 0; k < pieces; k++) {
        const p = lerp(a, b, k / pieces);
        const q = lerp(a, b, (k + 1) / pieces);
        const mid = lerp(p, q, 0.5);
        const out = { x: mid.x + n.x * 5, y: mid.y + n.y * 5 };
        // Inside another room's pad: an inner joint, not an edge.
        if (surface.pad.some((other) => other !== polygon && pointInPolygon(out, other))) continue;
        if (!pointInPolygon(out, surface.plot)) continue;
        const hp = surface.natural(p);
        const hq = surface.natural(q);
        // A few millimetres either way is the ground meeting the pad, not an edge to build.
        if (Math.abs(hp) < EDGE_MIN_MM && Math.abs(hq) < EDGE_MIN_MM) continue;
        const target = hp + hq > 0 ? up : down;
        quad(target, p, q, GROUND_LIFT_MM, GROUND_LIFT_MM, hp, hq);
      }
    }
  }
  if (!up.length && !down.length) return null;
  const group = new Group();
  group.name = GARDEN_PART.edge;
  if (up.length) group.add(mesh(walls(up), materials.colour('#A39E94', 0.9), 'garden-retaining'));
  if (down.length) group.add(mesh(walls(down), materials.colour(outsideColour, 0.85), 'garden-plinth'));
  return group;
}

// ---- The garden ----

/** One version's garden elements (items are drawn by the stage's furniture layer). */
export function buildGardenElements(
  surface: GroundSurface,
  garden: HouseGarden,
  materials: GardenMaterials,
): Group {
  const group = new Group();
  group.name = GARDEN_PART.elements;
  const boxes = new BoxBatch();
  for (const s of garden.surfaces) group.add(buildSurface(surface, s, materials, boxes));
  for (const p of garden.paths) {
    const owner: GardenOwner = { kind: 'paths', id: p.id };
    const texture = gardenTexture(p.material);
    if (p.material === 'stepping-stones') {
      steppingStones(surface, p.points, p.widthMm, boxes, materials.textured(texture), owner);
      continue;
    }
    const strip = stripOutline(p.points, p.widthMm);
    const m = mesh(
      drape(strip, surface.grid, surface.height, PATH_LIFT_MM, [], texture),
      materials.textured(texture),
      GARDEN_PART.path(p.id),
    );
    m.userData['garden'] = owner;
    group.add(m);
  }
  for (const f of garden.fences) buildFence(surface, f, materials, boxes);
  for (const pool of garden.pools) group.add(buildPool(surface, pool, materials, boxes));
  const batched = boxes.build();
  if (batched) group.add(batched);
  return group;
}

function buildSurface(
  surface: GroundSurface,
  s: GardenSurface,
  materials: GardenMaterials,
  boxes: BoxBatch,
): Object3DWithOwner {
  const owner: GardenOwner = { kind: 'surfaces', id: s.id };
  const texture = gardenTexture(s.material);
  const material = materials.textured(texture);
  if (s.material === 'decking' && s.raisedMm > 0) {
    // A level deck on posts down to the ground.
    const top = s.raisedMm;
    const group = new Group();
    group.name = GARDEN_PART.surface(s.id);
    group.userData['garden'] = owner;
    const deck = mesh(flatPolygons([s.outline], top, texture), material, 'deck-top');
    deck.userData['garden'] = owner;
    group.add(deck);
    const posts = deckPosts(s.outline);
    const wood = materials.colour('#94704F', 0.8);
    for (const p of posts) {
      const ground = surface.height(p);
      if (ground >= top - 60) continue;
      boxes.add(wood, centre(p, (ground + top - 40) / 2), [90, top - 40 - ground, 90], 0, owner);
    }
    const ring = closed(s.outline);
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 1) continue;
      boxes.add(wood, centre(lerp(a, b, 0.5), top - 90), [length, 180, 30], yaw(a, b), owner);
    }
    return group;
  }
  const lift = SURFACE_LIFT_MM[s.material] ?? PAVING_LIFT_MM;
  const m = mesh(
    drape(s.outline, surface.grid, surface.height, lift, [], texture),
    material,
    GARDEN_PART.surface(s.id),
  );
  m.userData['garden'] = owner;
  if (s.material === 'soil' && s.edging) {
    const ring = closed(s.outline);
    const edging = materials.colour('#8E877D', 0.9);
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 1) continue;
      const mid = lerp(a, b, 0.5);
      boxes.add(edging, centre(mid, surface.height(mid) + 40), [length, 120, 50], yaw(a, b), owner);
    }
  }
  return m;
}

type Object3DWithOwner = Group | Mesh;

/** Posts under a deck: at its corners and along its edges at most 1.8 m apart. */
function deckPosts(outline: readonly Point[]): Point[] {
  const ring = closed(outline);
  const posts: Point[] = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 1800));
    for (let k = 0; k < n; k++) posts.push(lerp(a, b, k / n));
  }
  return posts.map((p) => {
    // Just inside the outline, under the boards.
    const c = polygonCentre(outline);
    const d = Math.hypot(c.x - p.x, c.y - p.y) || 1;
    return { x: p.x + ((c.x - p.x) / d) * 60, y: p.y + ((c.y - p.y) / d) * 60 };
  });
}

function steppingStones(
  surface: GroundSurface,
  points: readonly Point[],
  widthMm: number,
  boxes: BoxBatch,
  material: Material,
  owner: GardenOwner,
): void {
  const total = lineLength(points);
  const size = Math.min(600, Math.max(300, widthMm * 0.8));
  const count = Math.max(1, Math.floor(total / (size + 200)) + 1);
  for (let i = 0; i < count; i++) {
    const at = count === 1 ? total / 2 : (total * i) / (count - 1);
    const { point, angle } = pointAlong(points, at);
    boxes.add(material, centre(point, surface.height(point) + 15), [size, 40, size * 0.8], angle, owner);
  }
}

/** A fence's panels, posts and rails stepping with the ground, and its gates standing open. */
function buildFence(
  surface: GroundSurface,
  f: GardenFence,
  materials: GardenMaterials,
  boxes: BoxBatch,
): void {
  const owner: GardenOwner = { kind: 'fences', id: f.id };
  const style = FENCE_LOOK[f.style];
  const colour = style.colour ?? f.colour;
  const body = materials.colour(colour, style.roughness);
  const posts = materials.colour(style.postColour ?? colour, 0.8);
  const gaps = f.gates.map((g) => [g.atMm - g.widthMm / 2, g.atMm + g.widthMm / 2] as const);
  const H = f.heightMm;
  for (const [a, b] of openStretches(f.points, gaps)) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const panels = Math.max(1, Math.ceil(length / style.panelMm));
    const angle = yaw(a, b);
    for (let k = 0; k < panels; k++) {
      const p = lerp(a, b, k / panels);
      const q = lerp(a, b, (k + 1) / panels);
      const mid = lerp(p, q, 0.5);
      const span = length / panels;
      const base = surface.height(mid);
      style.panel(boxes, { body, posts }, mid, base, span, H, angle, owner);
      if (style.postMm) {
        const ground = surface.height(p);
        boxes.add(
          posts,
          centre(p, ground + (H + 60) / 2),
          [style.postMm, H + 60, style.postMm],
          angle,
          owner,
        );
      }
    }
    if (style.postMm) {
      const ground = surface.height(b);
      boxes.add(posts, centre(b, ground + (H + 60) / 2), [style.postMm, H + 60, style.postMm], angle, owner);
    }
  }
  // Gates: open (the walkthrough goes through them), hinged at their ends or slid aside.
  const leaf = materials.colour(style.gateColour ?? colour, 0.75);
  const gateH = Math.min(H, 2000);
  for (const g of f.gates) {
    const from = pointAlong(f.points, Math.max(0, g.atMm - g.widthMm / 2));
    const to = pointAlong(f.points, Math.min(lineLength(f.points), g.atMm + g.widthMm / 2));
    const u = { x: Math.cos(from.angle), y: Math.sin(from.angle) };
    const n = { x: -u.y, y: u.x };
    for (const end of [from.point, to.point]) {
      const ground = surface.height(end);
      boxes.add(posts, centre(end, ground + (gateH + 100) / 2), [120, gateH + 100, 120], from.angle, owner);
    }
    const swing = (hinge: Point, direction: Point, width: number) => {
      const c = { x: hinge.x + (direction.x * width) / 2, y: hinge.y + (direction.y * width) / 2 };
      const ground = surface.height(hinge);
      boxes.add(
        leaf,
        centre(c, ground + 60 + (gateH - 60) / 2),
        [width, gateH - 60, 40],
        Math.atan2(direction.y, direction.x),
        owner,
      );
    };
    const open = (v: Point, deg: number): Point => {
      const r = (deg * Math.PI) / 180;
      return { x: v.x * Math.cos(r) - v.y * Math.sin(r), y: v.x * Math.sin(r) + v.y * Math.cos(r) };
    };
    if (g.type === 'single') {
      swing(from.point, open(u, 75), g.widthMm - 40);
    } else if (g.type === 'double') {
      swing(from.point, open(u, 75), g.widthMm / 2 - 30);
      swing(to.point, open({ x: -u.x, y: -u.y }, -75), g.widthMm / 2 - 30);
    } else {
      // Sliding: drawn back past its far post, just off the line.
      const c = {
        x: to.point.x + (u.x * g.widthMm) / 2 + n.x * 120,
        y: to.point.y + (u.y * g.widthMm) / 2 + n.y * 120,
      };
      const ground = surface.height(c);
      boxes.add(
        leaf,
        centre(c, ground + 60 + (gateH - 60) / 2),
        [g.widthMm, gateH - 60, 40],
        from.angle,
        owner,
      );
    }
  }
}

interface FenceLook {
  /** Longest panel between posts or wall pieces. */
  readonly panelMm: number;
  /** Post size, or 0 for walls and hedges. */
  readonly postMm: number;
  /** A fixed colour (hedges, stone); null takes the fence's colour. */
  readonly colour: string | null;
  readonly postColour: string | null;
  readonly gateColour: string | null;
  readonly roughness: number;
  panel(
    boxes: BoxBatch,
    m: { body: Material; posts: Material },
    mid: Point,
    base: number,
    span: number,
    height: number,
    angle: number,
    owner: GardenOwner,
  ): void;
}

const FENCE_LOOK: Record<GardenFence['style'], FenceLook> = {
  picket: {
    panelMm: 1800,
    postMm: 90,
    colour: null,
    postColour: null,
    gateColour: null,
    roughness: 0.75,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      for (const y of [180, h - 250]) boxes.add(m.body, centre(mid, base + y), [span, 80, 25], angle, owner);
      const count = Math.max(2, Math.floor(span / 120));
      const u = { x: Math.cos(angle), y: Math.sin(angle) };
      for (let i = 0; i < count; i++) {
        const s = -span / 2 + ((i + 0.5) * span) / count;
        const p = { x: mid.x + u.x * s, y: mid.y + u.y * s };
        boxes.add(m.body, centre(p, base + 40 + (h - 40) / 2), [70, h - 40, 22], angle, owner, 25);
      }
    },
  },
  panel: {
    panelMm: 1800,
    postMm: 100,
    colour: null,
    postColour: null,
    gateColour: null,
    roughness: 0.8,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      boxes.add(m.body, centre(mid, base + 50 + (h - 50) / 2), [span, h - 50, 30], angle, owner);
    },
  },
  'post-and-rail': {
    panelMm: 2400,
    postMm: 110,
    colour: null,
    postColour: null,
    gateColour: null,
    roughness: 0.8,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      for (const f of [0.3, 0.62, 0.92])
        boxes.add(m.body, centre(mid, base + h * f), [span, 100, 40], angle, owner);
    },
  },
  wire: {
    panelMm: 2500,
    postMm: 50,
    colour: null,
    postColour: '#5F6467',
    gateColour: '#5F6467',
    roughness: 0.5,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      for (const f of [0.15, 0.4, 0.65, 0.92])
        boxes.add(m.posts, centre(mid, base + h * f), [span, 6, 6], angle, owner);
    },
  },
  'brick-wall': {
    panelMm: 3000,
    postMm: 0,
    colour: null,
    postColour: null,
    gateColour: '#94704F',
    roughness: 0.9,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      // Down into the ground a little, so a stepped wall has no gap under it.
      boxes.add(m.body, centre(mid, base - 100 + (h + 50) / 2), [span + 10, h + 50, 230], angle, owner);
      boxes.add(m.posts, centre(mid, base + h + 25), [span + 10, 50, 280], angle, owner);
    },
  },
  'stone-wall': {
    panelMm: 3000,
    postMm: 0,
    colour: '#9C968C',
    postColour: '#8E877D',
    gateColour: '#94704F',
    roughness: 0.95,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      boxes.add(m.body, centre(mid, base - 100 + (h + 100) / 2), [span + 10, h + 100, 400], angle, owner);
    },
  },
  hedge: {
    panelMm: 2000,
    postMm: 0,
    colour: '#5E7F5A',
    postColour: '#4E6E4A',
    gateColour: '#94704F',
    roughness: 1,
    panel(boxes, m, mid, base, span, h, angle, owner) {
      boxes.add(m.body, centre(mid, base - 50 + (h + 50) / 2), [span + 20, h + 50, 650], angle, owner);
    },
  },
};

/** A pool or pond: level water, tiled (or earthen) sides and floor, a surround at the rim, and a skirt down to the ground. */
function buildPool(
  surface: GroundSurface,
  pool: GardenPool,
  materials: GardenMaterials,
  boxes: BoxBatch,
): Group {
  const owner: GardenOwner = { kind: 'pools', id: pool.id };
  const group = new Group();
  group.name = GARDEN_PART.pool(pool.id);
  group.userData['garden'] = owner;
  const outline = ccw(poolOutline(pool));
  const rim = pool.rimMm;
  const pond = pool.kind === 'pond';
  const inside = pond ? gardenTexture('soil') : gardenTexture('pool-tiles');
  const lining = materials.textured(inside);
  // The floor: level at its depth, or sloping to the deep end along the pool's length.
  const a = (pool.rotationDeg * Math.PI) / 180;
  const along = { x: -Math.sin(a), y: Math.cos(a) };
  const floorAt = (p: Point): number => {
    if (pool.deepEndMm === null || pool.shape === 'outline') return rim - pool.depthMm;
    const t = ((p.x - pool.x) * along.x + (p.y - pool.y) * along.y) / pool.lengthMm + 0.5;
    return rim - (pool.depthMm + (pool.deepEndMm - pool.depthMm) * Math.min(1, Math.max(0, t)));
  };
  const floor = new BufferGeometry();
  const triangles = ShapeUtils.triangulateShape(
    outline.map((p) => new Vector2(p.x, p.y)),
    [],
  );
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const t of triangles) {
    for (const i of [t[0], t[2], t[1]]) {
      const p = outline[i];
      positions.push(p.x * MM, floorAt(p) * MM, -p.y * MM);
      uvs.push(p.x / 1000 / inside.widthM, p.y / 1000 / inside.heightM);
    }
  }
  floor.setAttribute('position', new Float32BufferAttribute(positions, 3));
  floor.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  upright(floor);
  group.add(ownedMesh(floor, lining, 'pool-floor', owner));

  const sides: number[] = [];
  const ring = closed(outline);
  for (let i = 0; i < ring.length - 1; i++) {
    quad(sides, ring[i], ring[i + 1], floorAt(ring[i]), floorAt(ring[i + 1]), rim, rim);
  }
  group.add(ownedMesh(walls(sides, inside), lining, 'pool-sides', owner));

  const water = flatPolygons([outline], rim - WATER_BELOW_RIM_MM, inside);
  const waterMesh = ownedMesh(water, materials.waterMaterial(), 'pool-water', owner);
  waterMesh.castShadow = false;
  waterMesh.renderOrder = 1;
  group.add(waterMesh);

  const opening = ownedMesh(
    flatPolygons([outline], rim, inside),
    materials.openingMaterial(),
    'pool-opening',
    owner,
  );
  opening.castShadow = opening.receiveShadow = false;
  // Before anything else in the world, the ground included.
  opening.renderOrder = -1;
  opening.raycast = () => undefined;
  group.add(opening);

  // The surround (a pool's coping and paving), and a skirt down to the ground where the rim stands above it.
  const outer = !pond && pool.surroundMm > 0 ? ccw(offsetPolygon(outline, pool.surroundMm)) : outline;
  if (outer !== outline) {
    const texture = gardenTexture(pool.surround);
    const ringGeometry = flatPolygons([outer], rim + 10, texture, [outline]);
    group.add(ownedMesh(ringGeometry, materials.textured(texture), 'pool-surround', owner));
  } else {
    // A pond's edge: stones round the water.
    const stone = materials.colour('#9C968C', 0.95);
    for (let i = 0; i < ring.length - 1; i += 1) {
      const p = ring[i];
      boxes.add(stone, centre(p, rim + 20), [260, 120, 200], yaw(ring[i], ring[i + 1]), owner);
    }
  }
  const skirt: number[] = [];
  const outerRing = closed(outer);
  for (let i = 0; i < outerRing.length - 1; i++) {
    const p = outerRing[i];
    const q = outerRing[i + 1];
    const gp = surface.height(p);
    const gq = surface.height(q);
    if (gp < rim - 5 || gq < rim - 5) quad(skirt, q, p, Math.min(gq, rim), Math.min(gp, rim), rim, rim);
  }
  if (skirt.length) {
    const texture = gardenTexture(pond ? 'soil' : pool.surround);
    group.add(ownedMesh(walls(skirt, texture), materials.textured(texture), 'pool-skirt', owner));
  }
  return group;
}

// ---- Instanced boxes ----

/** Boxes (posts, rails, panels, walls, hedges, stones) gathered per material and drawn as one instanced mesh each. */
class BoxBatch {
  private readonly unit = new BoxGeometry(1, 1, 1);
  private readonly byMaterial = new Map<Material, { matrices: Matrix4[]; owners: GardenOwner[] }>();

  /**
   * A box centred at `at` (scene units) of `size` (mm: along, up, across), turned `angle` radians anticlockwise on the
   * plan. `jitterMm` lowers every other one a little (picket tops), for a hand-built look.
   */
  add(
    material: Material,
    at: Vector3,
    size: readonly [number, number, number],
    angle: number,
    owner: GardenOwner,
    jitterMm = 0,
  ): void {
    if (size.some((s) => !(s > 0))) return;
    let entry = this.byMaterial.get(material);
    if (!entry) {
      entry = { matrices: [], owners: [] };
      this.byMaterial.set(material, entry);
    }
    const jitter = jitterMm && entry.matrices.length % 2 ? -jitterMm * MM : 0;
    entry.matrices.push(
      new Matrix4().compose(
        new Vector3(at.x, at.y + jitter, at.z),
        new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), angle),
        new Vector3(size[0] * MM, size[1] * MM, size[2] * MM),
      ),
    );
    entry.owners.push(owner);
  }

  /** One instanced mesh per material; `userData.owners[instanceId]` names what each box belongs to. */
  build(): Group | null {
    if (this.byMaterial.size === 0) {
      this.unit.dispose();
      return null;
    }
    const group = new Group();
    group.name = GARDEN_PART.boxes;
    for (const [material, { matrices, owners }] of this.byMaterial) {
      const instanced = new InstancedMesh(this.unit, material, matrices.length);
      matrices.forEach((m, i) => instanced.setMatrixAt(i, m));
      instanced.instanceMatrix.needsUpdate = true;
      instanced.computeBoundingSphere();
      instanced.castShadow = true;
      instanced.receiveShadow = true;
      instanced.userData['owners'] = owners;
      instanced.name = 'garden-box';
      group.add(instanced);
    }
    // The unit box is shared by this group's instanced meshes and released with them (disposeGarden).
    return group;
  }
}

// ---- Geometry ----

/**
 * `polygon` laid on the ground: cut into the grid's cells so it follows the heights, `liftMm` above `height`, with the
 * `exclude` polygons cut out (exactly where they are convex, by triangle elsewhere). UVs are in tiles of `texture`.
 */
export function drape(
  polygon: readonly Point[],
  grid: GroundGrid,
  height: (p: Point) => number,
  liftMm: number,
  exclude: readonly (readonly Point[])[],
  texture: { widthM: number; heightM: number },
): BufferGeometry {
  const subject = ccw(polygon);
  const convex = exclude.filter((e) => e.length >= 3 && isConvex(e)).map(ccw);
  const concave = exclude.filter((e) => e.length >= 3 && !isConvex(e));
  const xs = subject.map((p) => p.x);
  const ys = subject.map((p) => p.y);
  const cell = grid.cellMm;
  // Cells aligned with the grid, so neighbouring pieces share their edges.
  const c0 = Math.floor((Math.min(...xs) - grid.minX) / cell);
  const c1 = Math.ceil((Math.max(...xs) - grid.minX) / cell);
  const r0 = Math.floor((Math.min(...ys) - grid.minY) / cell);
  const r1 = Math.ceil((Math.max(...ys) - grid.minY) / cell);
  const positions: number[] = [];
  const uvs: number[] = [];
  for (let r = r0; r < r1; r++) {
    for (let c = c0; c < c1; c++) {
      const x0 = grid.minX + c * cell;
      const y0 = grid.minY + r * cell;
      let pieces = [clip(subject, rect(x0, y0, x0 + cell, y0 + cell))].filter((p) => p.length >= 3);
      for (const e of convex) pieces = pieces.flatMap((p) => subtractConvex(p, e));
      for (const piece of pieces) {
        const triangles = ShapeUtils.triangulateShape(
          piece.map((p) => new Vector2(p.x, p.y)),
          [],
        );
        for (const t of triangles) {
          const [a, b, d] = [piece[t[0]], piece[t[1]], piece[t[2]]];
          const middle = { x: (a.x + b.x + d.x) / 3, y: (a.y + b.y + d.y) / 3 };
          if (concave.some((e) => pointInPolygon(middle, e))) continue;
          for (const p of [a, b, d]) {
            positions.push(p.x * MM, (height(p) + liftMm) * MM, -p.y * MM);
            uvs.push(p.x / 1000 / texture.widthM, p.y / 1000 / texture.heightM);
          }
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  upright(geometry);
  return geometry;
}

/** Flat polygons (with optional holes) at `heightMm`, facing up. */
function flatPolygons(
  polygons: readonly (readonly Point[])[],
  heightMm: number,
  texture: { widthM: number; heightM: number },
  holes: readonly (readonly Point[])[] = [],
): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const polygon of polygons) {
    const outer = ccw(polygon);
    const inner = holes.map((h) => [...ccw(h)].reverse());
    const all = [...outer, ...inner.flat()];
    const triangles = ShapeUtils.triangulateShape(
      outer.map((p) => new Vector2(p.x, p.y)),
      inner.map((h) => h.map((p) => new Vector2(p.x, p.y))),
    );
    for (const t of triangles) {
      for (const i of t) {
        const p = all[i];
        positions.push(p.x * MM, heightMm * MM, -p.y * MM);
        uvs.push(p.x / 1000 / texture.widthM, p.y / 1000 / texture.heightM);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  upright(geometry);
  return geometry;
}

/** Pushes a vertical quad from p to q, from `lo` up to `hi` at each end (mm), onto `out` as two triangles. */
function quad(out: number[], p: Point, q: Point, loP: number, loQ: number, hiP: number, hiQ: number): void {
  const v = (a: Point, h: number) => [a.x * MM, h * MM, -a.y * MM];
  out.push(...v(p, loP), ...v(q, loQ), ...v(q, hiQ), ...v(p, loP), ...v(q, hiQ), ...v(p, hiP));
}

/** Vertical quads as a double-sided-looking mesh, with UVs along and up in tiles (1 m without a texture). */
function walls(
  positions: number[],
  texture: { widthM: number; heightM: number } = { widthM: 1, heightM: 1 },
): BufferGeometry {
  const uvs: number[] = [];
  for (let i = 0; i < positions.length; i += 18) {
    const p = { x: positions[i], z: positions[i + 2] };
    for (let k = 0; k < 6; k++) {
      const x = positions[i + k * 3];
      const y = positions[i + k * 3 + 1];
      const z = positions[i + k * 3 + 2];
      uvs.push(Math.hypot(x - p.x, z - p.z) / texture.widthM, y / texture.heightM);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

/** Turns every triangle to face up and works out normals. */
function upright(geometry: BufferGeometry): void {
  const p = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < p.count; i += 3) {
    const ax = p.getX(i);
    const az = p.getZ(i);
    const bx = p.getX(i + 1);
    const bz = p.getZ(i + 1);
    const cx = p.getX(i + 2);
    const cz = p.getZ(i + 2);
    // y of (b - a) x (c - a): negative faces down.
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (ny < 0) {
      for (const attribute of [p, uv]) {
        const size = attribute.itemSize;
        for (let k = 0; k < size; k++) {
          const t = attribute.getComponent(i + 1, k);
          attribute.setComponent(i + 1, k, attribute.getComponent(i + 2, k));
          attribute.setComponent(i + 2, k, t);
        }
      }
    }
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
}

function mesh(geometry: BufferGeometry, material: Material, name: string): Mesh {
  const m = new Mesh(geometry, material);
  m.name = name;
  m.receiveShadow = true;
  m.castShadow = false;
  return m;
}

function ownedMesh(geometry: BufferGeometry, material: Material, name: string, owner: GardenOwner): Mesh {
  const m = mesh(geometry, material, name);
  m.userData['garden'] = owner;
  return m;
}

/** The outline of a path `widthMm` wide along `points`, with mitred corners (capped at three widths). */
export function stripOutline(points: readonly Point[], widthMm: number): Point[] {
  const half = widthMm / 2;
  const left: Point[] = [];
  const right: Point[] = [];
  const dir = (a: Point, b: Point) => {
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  };
  for (let i = 0; i < points.length; i++) {
    const before = i > 0 ? dir(points[i - 1], points[i]) : dir(points[i], points[i + 1]);
    const after = i < points.length - 1 ? dir(points[i], points[i + 1]) : before;
    let n = { x: -(before.y + after.y), y: before.x + after.x };
    const nl = Math.hypot(n.x, n.y);
    n = nl < 1e-6 ? { x: -before.y, y: before.x } : { x: n.x / nl, y: n.y / nl };
    const cos = n.x * -before.y + n.y * before.x;
    const reach = Math.min(half / Math.max(cos, 1e-3), half * 3);
    left.push({ x: points[i].x + n.x * reach, y: points[i].y + n.y * reach });
    right.push({ x: points[i].x - n.x * reach, y: points[i].y - n.y * reach });
  }
  return [...right, ...left.reverse()];
}

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function ccw(polygon: readonly Point[]): Point[] {
  return area(polygon) >= 0 ? [...polygon] : [...polygon].reverse();
}

function closed(polygon: readonly Point[]): Point[] {
  return polygon.length ? [...polygon, polygon[0]] : [];
}

function isConvex(polygon: readonly Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const c = polygon[(i + 2) % polygon.length];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) continue;
    const s = Math.sign(cross);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** The part of `subject` on the left of the directed line a to b (keep) or on its right. */
function half(subject: readonly Point[], a: Point, b: Point, keepLeft: boolean): Point[] {
  const side = (p: Point) => {
    const s = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    return keepLeft ? s : -s;
  };
  const out: Point[] = [];
  for (let i = 0; i < subject.length; i++) {
    const p = subject[i];
    const q = subject[(i + 1) % subject.length];
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) out.push(p);
    if (sp >= 0 !== sq >= 0) {
      const t = sp / (sp - sq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

/** Sutherland-Hodgman: `subject` (any simple polygon) clipped to the anticlockwise convex `window`. */
function clip(subject: readonly Point[], window: readonly Point[]): Point[] {
  let out: Point[] = [...subject];
  for (let i = 0; i < window.length && out.length; i++) {
    out = half(out, window[i], window[(i + 1) % window.length], true);
  }
  return out;
}

/** `subject` minus the anticlockwise convex polygon `cut`, as pieces. */
function subtractConvex(subject: readonly Point[], cut: readonly Point[]): Point[][] {
  const pieces: Point[][] = [];
  let rest: Point[] = [...subject];
  for (let i = 0; i < cut.length && rest.length >= 3; i++) {
    const a = cut[i];
    const b = cut[(i + 1) % cut.length];
    const outside = half(rest, a, b, false);
    if (outside.length >= 3 && Math.abs(area(outside)) > 1) pieces.push(outside);
    rest = half(rest, a, b, true);
  }
  return pieces;
}

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function yaw(a: Point, b: Point): number {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

function centre(p: Point, heightMm: number): Vector3 {
  return new Vector3(p.x * MM, heightMm * MM, -p.y * MM);
}

function polygonCentre(polygon: readonly Point[]): Point {
  const n = polygon.length || 1;
  return {
    x: polygon.reduce((s, p) => s + p.x, 0) / n,
    y: polygon.reduce((s, p) => s + p.y, 0) / n,
  };
}

/**
 * Releases a garden group's geometries (and instanced meshes' buffers). Its materials belong to the stage's
 * {@link GardenMaterials} and outlive a rebuild.
 */
export function disposeGarden(group: Object3D): void {
  const geometries = new Set<BufferGeometry>();
  group.traverse((o) => {
    if (o instanceof InstancedMesh) o.dispose();
    if (o instanceof Mesh) geometries.add(o.geometry);
  });
  for (const g of geometries) g.dispose();
  group.removeFromParent();
}
