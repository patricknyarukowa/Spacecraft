import type { SceneItem } from '@spacecraft/shared/models';
import { type HouseGarden, type Point, pointInPolygon } from '@spacecraft/planner/engine';
import {
  Box3,
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  type Intersection,
  Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type Raycaster,
  RepeatWrapping,
  type Texture,
} from 'three';
import type { AssetCache } from './assets';
import { FURNITURE_PART, FurnitureLayer, type FurnitureLookup } from './furniture';
import {
  buildGardenElements,
  buildGround,
  disposeGarden,
  GARDEN_PART,
  type GardenOwner,
  GardenMaterials,
  type GardenTexture,
  groundSurface,
  type GroundSurface,
} from './garden-builder';
import type { HouseModel } from './house-builder';
import { MM } from './room-builder';

/** What a ray met first in the garden. */
export type GardenPick =
  | { readonly kind: 'garden-item'; readonly itemId: string; readonly point: Point }
  | { readonly kind: 'garden'; readonly owner: GardenOwner; readonly point: Point }
  | { readonly kind: 'ground'; readonly point: Point };

/** How far below the lowest ground the sky's ground sits on a sloped plot, and the skirt round the plot reaches. */
const BELOW_LOWEST_MM = 40;

/**
 * The plot and the open version's garden in the house's 3D view (PLAN section 21.7): the ground (rebuilt when the
 * house or the pools change), the garden's elements (rebuilt on every garden change: they are cheap), and its items in
 * a furniture layer that stands them on the ground and draws repeated models as instances. Textures come from the
 * shared asset cache; the garden's materials and the clones of those textures are its own.
 */
export class GardenStage {
  readonly group = new Group();
  private readonly materials = new GardenMaterials();
  private readonly items: FurnitureLayer;
  private surface: GroundSurface | null = null;
  private ground: Group | null = null;
  private elements: Group | null = null;
  private model: HouseModel | null = null;
  private garden: HouseGarden | null = null;
  private pools: HouseGarden['pools'] | null = null;
  /** The items as {@link standing} put them, kept while the garden and the ground under it are the same. */
  private stood: {
    from: HouseGarden['items'];
    surfaces: HouseGarden['surfaces'];
    surface: GroundSurface;
    items: readonly SceneItem[];
  } | null = null;
  private readonly loading = new Set<string>();
  private readonly clones: Texture[] = [];
  private disposed = false;

  constructor(
    private readonly assets: AssetCache,
    private readonly requestRender: () => void,
    modelsPending: (count: number) => void,
  ) {
    this.group.name = GARDEN_PART.root;
    this.items = new FurnitureLayer(assets, requestRender, modelsPending, { instancing: true });
    this.items.group.name = GARDEN_PART.items;
    this.group.add(this.items.group);
  }

  /** The ground's heights, or null with no plot. */
  get groundSurface(): GroundSurface | null {
    return this.surface;
  }

  /** The garden's items layer (picking its rotate handle, instancing counts). */
  get itemLayer(): FurnitureLayer {
    return this.items;
  }

  /** The structure changed: the plot, its ground, the rooms on it or the outside colour. */
  setHouse(model: HouseModel): void {
    this.model = model;
    this.surface = groundSurface(model.rooms, model.layout);
    this.rebuildGround();
    this.rebuildElements();
  }

  /**
   * Shows a version's garden; null hides it (a room project, or no garden yet). `selected` is the selected garden
   * item, `warned` the garden items to outline in warning colour.
   */
  setGarden(
    garden: HouseGarden | null,
    lookup: FurnitureLookup,
    selected: string | null = null,
    warned: ReadonlySet<string> = new Set(),
  ): void {
    const before = this.garden;
    this.garden = garden;
    if ((garden?.pools ?? null) !== this.pools) this.rebuildGround();
    // An item moved is only that: the lawns, paths, fences and pools stand as they were.
    if (!sameShapes(before, garden)) this.rebuildElements();
    this.syncItems(lookup, selected, warned);
  }

  /** Shows the items as a picture (no outlines), for exports and thumbnails. */
  syncItems(lookup: FurnitureLookup, selected: string | null, warned: ReadonlySet<string>): void {
    const surface = this.surface;
    this.items.sync(
      surface && this.garden ? this.standingItems(this.garden, surface) : [],
      lookup,
      selected,
      warned,
    );
  }

  /** The nearest garden thing under a ray, if nothing in the house is nearer (the caller compares distances). */
  pick(raycaster: Raycaster): { pick: GardenPick; distance: number } | null {
    if (!this.group.visible) return null;
    this.group.updateMatrixWorld();
    for (const hit of raycaster.intersectObject(this.group, true)) {
      if (!visibleUpTo(hit.object, this.group) || hit.object.name === FURNITURE_PART.rotateHandle) continue;
      if (!isSolid(hit.object)) continue;
      const point = { x: hit.point.x / MM, y: -hit.point.z / MM };
      const pick = classify(hit, point);
      if (pick) return { pick, distance: hit.distance };
    }
    return null;
  }

  /** The plot's extent in scene units (empty with no plot). */
  bounds(): Box3 {
    const box = new Box3();
    if (this.ground) box.expandByObject(this.ground);
    return box;
  }

  /** The lowest the ground goes (mm), for the sky's ground; 0 when flat or with no plot. */
  get lowestMm(): number {
    const s = this.surface;
    if (!s || !s.grid.sloped) return 0;
    return Math.min(0, ...s.grid.heights) - BELOW_LOWEST_MM;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear('ground');
    this.clear('elements');
    this.items.dispose();
    this.materials.dispose();
    for (const t of this.clones) t.dispose();
    this.clones.length = 0;
    this.group.removeFromParent();
  }

  // ---- Building ----

  private rebuildGround(): void {
    this.clear('ground');
    const model = this.model;
    const surface = this.surface;
    this.pools = this.garden?.pools ?? null;
    if (!model || !surface) return;
    const ground = buildGround(
      surface,
      model.layout,
      this.garden?.pools ?? [],
      model.finishes.outsideWalls.colour,
      this.materials,
    );
    const skirt = this.skirt(surface);
    if (skirt) ground.add(skirt);
    this.ground = ground;
    this.group.add(ground);
    this.loadTextures();
  }

  private rebuildElements(): void {
    this.clear('elements');
    const surface = this.surface;
    if (!surface || !this.garden) return;
    this.elements = buildGardenElements(surface, this.garden, this.materials);
    this.group.add(this.elements);
    this.loadTextures();
  }

  /** The plot's edge on a slope: earth from the ground down to the sky's ground, so the plot doesn't float. */
  private skirt(surface: GroundSurface): Mesh | null {
    if (!surface.grid.sloped) return null;
    const bottom = this.lowestMm;
    const positions: number[] = [];
    const outline = surface.plot;
    const step = Math.max(250, surface.grid.cellMm / 2);
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
      for (let k = 0; k < n; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
        const q = { x: a.x + ((b.x - a.x) * (k + 1)) / n, y: a.y + ((b.y - a.y) * (k + 1)) / n };
        const hp = surface.natural(p) - 6;
        const hq = surface.natural(q) - 6;
        const v = (pt: Point, h: number) => [pt.x * MM, h * MM, -pt.y * MM];
        positions.push(
          ...v(p, bottom),
          ...v(q, bottom),
          ...v(q, hq),
          ...v(p, bottom),
          ...v(q, hq),
          ...v(p, hp),
        );
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const earth = this.materials.colour('#7A6150', 1);
    earth.side = DoubleSide; // Seen from outside the plot whichever way the outline runs.
    const mesh = new Mesh(geometry, earth);
    mesh.name = 'garden-skirt';
    return mesh;
  }

  private standingItems(garden: HouseGarden, surface: GroundSurface): readonly SceneItem[] {
    const s = this.stood;
    if (s && s.from === garden.items && s.surfaces === garden.surfaces && s.surface === surface)
      return s.items;
    const items = garden.items.map((i) => this.standing(i, surface));
    this.stood = { from: garden.items, surfaces: garden.surfaces, surface, items };
    return items;
  }

  /** An item as the layer draws it: on the ground, a raised deck or the pad, plus its own elevation. */
  private standing(item: SceneItem, surface: GroundSurface): SceneItem {
    const p = { x: item.position.x, y: item.position.y };
    let base = surface.height(p);
    for (const s of this.garden?.surfaces ?? []) {
      if (s.material === 'decking' && s.raisedMm > base && pointInPolygon(p, s.outline)) base = s.raisedMm;
    }
    if (!base) return item;
    return { ...item, position: { ...item.position, elevationMm: item.position.elevationMm + base } };
  }

  /** Gives each textured material its maps once they arrive (tiled by the geometry's UVs, so repeat stays 1). */
  private loadTextures(): void {
    for (const material of this.materials.texturedMaterials) {
      const texture = material.userData['texture'] as GardenTexture;
      const key = `${texture.folder}/${texture.id}`;
      if (this.loading.has(key)) continue;
      this.loading.add(key);
      void this.assets
        .textureSet(texture.folder, texture.id)
        .then((maps) => {
          if (this.disposed) return;
          this.applyMaps(material, maps.color, maps.normal, maps.roughness);
          this.requestRender();
        })
        .catch(() => {
          // Keep the plain colour; a later rebuild tries again.
          this.loading.delete(key);
        });
    }
  }

  private applyMaps(
    material: MeshStandardMaterial,
    color: Texture,
    normal: Texture,
    roughness: Texture,
  ): void {
    // Clones: the floors' maps (decking, concrete) are repeated by their own size in the rooms.
    const own = (t: Texture) => {
      const c = t.clone();
      c.wrapS = c.wrapT = RepeatWrapping;
      c.repeat.set(1, 1);
      c.needsUpdate = true;
      this.clones.push(c);
      return c;
    };
    material.map = own(color);
    material.normalMap = own(normal);
    material.roughnessMap = own(roughness);
    material.color = new Color('#ffffff');
    material.roughness = 1;
    material.needsUpdate = true;
  }

  private clear(part: 'ground' | 'elements'): void {
    const group = this[part];
    if (!group) return;
    disposeGarden(group);
    this[part] = null;
  }
}

/** Whether two gardens have the same lawns, paths, fences and pools: only their items, if anything, differ. */
export function sameShapes(a: HouseGarden | null, b: HouseGarden | null): boolean {
  if (!a || !b) return a === b;
  return a.surfaces === b.surfaces && a.paths === b.paths && a.fences === b.fences && a.pools === b.pools;
}

/**
 * Whether a ray hit can be pressed. Labels can't, nor can outlines: three counts a line as hit from a metre away, so
 * the outline of a selected or warned item took presses meant for the floor or the furniture round it.
 */
export function isSolid(object: Object3D): boolean {
  const o = object as { isSprite?: boolean; isLine?: boolean };
  return !o.isSprite && !o.isLine;
}

function classify(hit: Intersection, point: Point): GardenPick | null {
  const itemId = FurnitureLayer.itemIdOfHit(hit);
  if (itemId) return { kind: 'garden-item', itemId, point };
  const owners = hit.object.userData['owners'] as readonly GardenOwner[] | undefined;
  if (hit.object instanceof InstancedMesh && owners && hit.instanceId !== undefined) {
    const owner = owners[hit.instanceId];
    if (owner) return { kind: 'garden', owner, point };
  }
  for (let o: Object3D | null = hit.object; o; o = o.parent) {
    const owner = o.userData['garden'] as GardenOwner | undefined;
    if (owner) return { kind: 'garden', owner, point };
    if (o.name === GARDEN_PART.ground) return { kind: 'ground', point };
    if (o.name === GARDEN_PART.root) break;
  }
  return null;
}

function visibleUpTo(object: Object3D, root: Object3D): boolean {
  for (let o: Object3D | null = object; o && o !== root; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}
