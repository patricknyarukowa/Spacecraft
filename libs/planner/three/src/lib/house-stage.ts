import type { SceneDocument, SceneFinishes } from '@spacecraft/shared/models';
import { GARDEN, type HouseGarden, type Point, walkMap, type WalkMap } from '@spacecraft/planner/engine';
import {
  Box3,
  Box3Helper,
  Color,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Mesh,
  type Object3D,
  Plane,
  type Raycaster,
  Scene,
  type Texture,
  Vector3,
  type WebGLRenderer,
} from 'three';
import type { AssetCache, FloorTextures } from './assets';
import { materials } from './assets';
import { applyFinishes } from './finishes';
import { FURNITURE_PART, FurnitureLayer, type FurnitureLookup } from './furniture';
import type { GardenOwner } from './garden-builder';
import { GardenStage, isSolid, sameShapes } from './garden-stage';
import {
  buildHouse,
  type BuiltHouse,
  HOUSE_PART,
  type HouseModel,
  type WallPieceData,
} from './house-builder';
import { LightingRig, type LightingMode } from './lighting';
import { disposeObject, MM, PART } from './room-builder';
import { Sky } from './sky';

/** How much of the house the orbit view shows (PLAN section 20.1). The walkthrough always shows all of it. */
export interface HouseViewState {
  /** The floor being edited. */
  readonly level: number;
  /** The floors above it (without their furniture) and the roofs over them. */
  readonly showAbove: boolean;
  /** Walls on the edited floor: all of them, the outside walls facing the camera cut away, or every wall low. */
  readonly walls: 'full' | 'cut' | 'low';
  readonly showRoofs: boolean;
}

export const DEFAULT_HOUSE_VIEW: HouseViewState = {
  level: 0,
  showAbove: false,
  walls: 'cut',
  showRoofs: false,
};

/** How high walls stand in the "low" view, above their floor. */
export const LOW_WALL_MM = 1200;

/**
 * What a ray met first in the house or its garden. Garden items are items in the engine's `GARDEN` room, as in
 * `setScenes`' selected item and its `roomId/itemId` warning keys.
 */
export type HousePick =
  | { readonly kind: 'item'; readonly roomId: string; readonly itemId: string; readonly point: Vector3 }
  | { readonly kind: 'opening'; readonly roomId: string; readonly openingId: string; readonly point: Vector3 }
  | {
      readonly kind: 'wall';
      readonly roomId: string;
      readonly wallId: string;
      readonly interior: boolean;
      readonly point: Vector3;
    }
  | { readonly kind: 'room'; readonly roomId: string; readonly point: Vector3 }
  | { readonly kind: 'stair'; readonly stairId: string; readonly point: Vector3 }
  | { readonly kind: 'roof'; readonly roofId: string; readonly point: Vector3 }
  | { readonly kind: 'garden'; readonly owner: GardenOwner; readonly point: Vector3 }
  | { readonly kind: 'ground'; readonly point: Vector3 };

/** What the stage outlines. Items are outlined by their furniture layer instead. */
export type HouseOutline =
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'wall'; readonly roomId: string; readonly wallId: string }
  | { readonly kind: 'opening'; readonly roomId: string; readonly openingId: string }
  | { readonly kind: 'stair'; readonly stairId: string }
  | { readonly kind: 'roof'; readonly roofId: string };

export interface HouseStageOptions {
  readonly renderer: WebGLRenderer;
  readonly assets: AssetCache;
  readonly shadowMapSize: number;
  readonly requestRender: () => void;
  readonly modelsPending?: (count: number) => void;
}

const ACCENT = 0x4f6b55;

/**
 * The house in 3D without a camera or input (PLAN section 20): the built house, each room's design (finishes and
 * furniture) for the open version, lighting for the whole house, and the sky. The orbit view shows the floors up to
 * the edited one, with the outside walls facing the camera cut away or every wall low; the walkthrough shows it all.
 * {@link dispose} releases the stage's GPU resources (not the shared asset cache).
 */
export class HouseStage {
  readonly scene = new Scene();
  private readonly lighting: LightingRig;
  private readonly sky = new Sky();
  private readonly outdoors: GardenStage;
  private garden: HouseGarden | null = null;
  private built: BuiltHouse | null = null;
  private model: HouseModel | null = null;
  private map: WalkMap | null = null;
  private readonly layers = new Map<string, FurnitureLayer>();
  private readonly pending = new Map<string, number>();
  private scenes: ReadonlyMap<string, SceneDocument> = new Map();
  /** The finishes each room was last painted with, so an unchanged room isn't repainted. */
  private readonly painted = new Map<string, SceneFinishes>();
  private wallTextures = new Map<string, Map<string, Texture>>();
  private readonly floorMaps = new Map<string, FloorTextures | null>();
  private lookup: FurnitureLookup = () => undefined;
  private selected: { roomId: string; itemId: string } | null = null;
  private warned: ReadonlySet<string> = new Set();
  private view: HouseViewState = DEFAULT_HOUSE_VIEW;
  private orbit = true;
  private outline: HouseOutline | null = null;
  private outlines: Object3D[] = [];
  private readonly clip = new Plane(new Vector3(0, -1, 0), 0);
  private disposed = false;

  constructor(private readonly options: HouseStageOptions) {
    this.lighting = new LightingRig(this.scene, options.renderer, options.shadowMapSize);
    this.scene.add(this.sky.group);
    options.renderer.localClippingEnabled = true;
    this.outdoors = new GardenStage(options.assets, options.requestRender, (count) =>
      this.setPending(GARDEN, count),
    );
    this.scene.add(this.outdoors.group);
  }

  get house(): HouseModel | null {
    return this.model;
  }

  get viewState(): HouseViewState {
    return this.view;
  }

  /** Where the walkthrough can stand (worked out once per structure change). */
  get walk(): WalkMap | null {
    return this.map;
  }

  /** Each floor's elevation in mm. */
  elevation(level: number): number {
    return this.built?.elevations.get(level) ?? 0;
  }

  /**
   * Builds the house. `wallTextureUrls` maps room ids to their walls' signed photo-texture URLs (cached by URL); an
   * expired or unreadable texture falls back to paint. Resolves false if the stage was disposed meanwhile.
   */
  async setHouse(
    model: HouseModel,
    wallTextureUrls: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(),
  ): Promise<boolean> {
    const textures = new Map<string, Map<string, Texture>>();
    await Promise.all(
      [...wallTextureUrls].flatMap(([roomId, walls]) =>
        [...walls].map(async ([wallId, url]) => {
          try {
            const texture = await this.options.assets.texture(url);
            const forRoom = textures.get(roomId) ?? new Map<string, Texture>();
            forRoom.set(wallId, texture);
            textures.set(roomId, forRoom);
          } catch {
            // Paint instead.
          }
        }),
      ),
    );
    if (this.disposed) return false;

    this.clearHouse();
    this.model = model;
    this.map = walkMap(model, this.garden);
    this.wallTextures = textures;
    this.built = buildHouse(model);
    this.scene.add(this.built.group);
    this.outdoors.setHouse(model);
    this.sky.setGroundLevel(this.outdoors.lowestMm * MM);
    for (const [roomId, layer] of this.layers) {
      const room = this.built.rooms.get(roomId);
      if (room) room.add(layer.group);
      else this.dropLayer(roomId);
    }
    this.painted.clear();
    this.fitLighting();
    this.applyScenes();
    this.applyView();
    this.drawOutline();
    return true;
  }

  /**
   * Shows the open version: each room's finishes and furniture. `selected` is the selected item, `warned` holds
   * `roomId/itemId` keys of items to outline in warning colour. Cheap to call on every edit.
   */
  setScenes(
    scenes: ReadonlyMap<string, SceneDocument>,
    lookup: FurnitureLookup,
    selected: { roomId: string; itemId: string } | null = null,
    warned: ReadonlySet<string> = new Set(),
  ): void {
    this.scenes = scenes;
    this.lookup = lookup;
    this.selected = selected;
    this.warned = warned;
    this.applyScenes();
  }

  /**
   * The open version's garden (PLAN section 21): drawn on the plot, walked round and picked. Null shows the plot's
   * ground alone. The walkthrough's map is worked out again when fences, pools or decks change where it can go.
   */
  setGarden(garden: HouseGarden | null): void {
    if (garden === this.garden) return;
    const reshaped = !sameShapes(this.garden, garden);
    this.garden = garden;
    if (reshaped && this.model) this.map = walkMap(this.model, garden);
    this.outdoors.setGarden(garden, this.lookup, ...this.gardenMarks(this.selected, this.warned));
    if (reshaped) this.fitLighting();
    this.options.requestRender();
  }

  /** The ground's height under a house point (mm): the pad, a raised deck's top is not included. 0 with no plot. */
  groundHeight(p: Point): number {
    return this.outdoors.groundSurface?.height(p) ?? 0;
  }

  /** Day or evening, for the whole house. */
  setLighting(mode: LightingMode): void {
    if (mode === this.lighting.current) return;
    this.lighting.setMode(mode);
    this.sky.setMode(mode);
    this.options.requestRender();
  }

  setView(view: HouseViewState): void {
    this.view = view;
    this.applyView();
    this.options.requestRender();
  }

  /**
   * Seen from `camera` in orbit: the outside walls of the edited floor facing the camera are cut away (with their
   * faces, doors and windows) when the view asks for it. The walkthrough (`orbit` false) shows every floor, wall,
   * ceiling and roof.
   */
  showFrom(camera: Vector3, orbit: boolean): void {
    const changed = orbit !== this.orbit;
    this.orbit = orbit;
    if (changed) this.applyView();
    const built = this.built;
    const floor = built?.floors.get(this.view.level);
    if (!built || !floor) return;
    const cut = orbit && this.view.walls === 'cut';
    const at = { x: camera.x / MM, y: -camera.z / MM };
    const hiddenWalls = new Set<string>();
    const hiddenPieces = new Set<string>();
    floor.traverse((o) => {
      const data = o.userData as Partial<WallPieceData>;
      if (!(o instanceof Mesh) || !o.name.startsWith('house-wall:') || !data.middle || !data.normal) return;
      const facing =
        data.kind === 'outside' &&
        (at.x - data.middle.x) * data.normal.x + (at.y - data.middle.y) * data.normal.y > 0;
      const hide = cut && facing;
      o.visible = !hide;
      if (hide) {
        hiddenPieces.add(o.name);
        hiddenWalls.add(`${data.roomId}/${data.wallId}`);
      }
    });
    floor.traverse((o) => {
      if (o.name.startsWith('house-opening:')) {
        o.visible = !hiddenPieces.has((o.userData as { pieceName?: string }).pieceName ?? '');
      }
    });
    for (const [roomId, room] of built.rooms) {
      if ((room.userData as { level?: number }).level !== this.view.level) continue;
      for (const child of room.children) {
        if (child.name.startsWith(PART.wallFace(''))) {
          child.visible = !hiddenWalls.has(`${roomId}/${child.name.slice(PART.wallFace('').length)}`);
        }
      }
    }
  }

  /** The nearest thing a ray meets among what is shown (ceilings and railings let it through to what's behind). */
  pick(raycaster: Raycaster): HousePick | null {
    const built = this.built;
    if (!built) return null;
    // Furniture synced since the last frame hasn't had its world matrix worked out yet.
    built.group.updateMatrixWorld();
    let house: { pick: HousePick; distance: number } | null = null;
    for (const hit of raycaster.intersectObject(built.group, true)) {
      if (!visibleUpTo(hit.object, this.scene) || hit.object.name === FURNITURE_PART.rotateHandle) continue;
      if (!isSolid(hit.object)) continue;
      // Low walls are cut off by their material, not their shape: the ray still meets the part that isn't drawn.
      if (cutAway(hit.object, hit.point)) continue;
      const pick = this.classify(hit.object, hit.point);
      if (pick) {
        house = { pick, distance: hit.distance };
        break;
      }
    }
    // The garden is picked only with the ground floor being edited; from other floors it is scenery.
    const garden = this.gardenEditable ? this.outdoors.pick(raycaster) : null;
    if (garden && (!house || garden.distance < house.distance)) {
      const g = garden.pick;
      const point = houseScenePoint(g.point, 0).setY(raycaster.ray.at(garden.distance, new Vector3()).y);
      if (g.kind === 'garden-item') return { kind: 'item', roomId: GARDEN, itemId: g.itemId, point };
      if (g.kind === 'garden') return { kind: 'garden', owner: g.owner, point };
      return { kind: 'ground', point };
    }
    return house?.pick ?? null;
  }

  private get gardenEditable(): boolean {
    return this.view.level === 0 && this.outdoors.group.visible;
  }

  private classify(object: Object3D, point: Vector3): HousePick | null {
    let roomId: string | null = null;
    let itemId: string | null = null;
    let wall: { roomId: string; wallId: string; interior: boolean } | null = null;
    let floor = false;
    for (let o: Object3D | null = object; o && o !== this.scene; o = o.parent) {
      const data = o.userData as Record<string, unknown>;
      if (o.name === PART.ceiling) return null;
      if (o.name.startsWith(FURNITURE_PART.item(''))) itemId ??= FurnitureLayer.itemIdOf(o);
      if (o.name.startsWith('house-opening:')) {
        return {
          kind: 'opening',
          roomId: String(data['roomId']),
          openingId: String(data['openingId']),
          point,
        };
      }
      if (o.name.startsWith('house-wall:')) {
        return {
          kind: 'wall',
          roomId: String(data['roomId']),
          wallId: String(data['wallId']),
          interior: false,
          point,
        };
      }
      if (o.name.startsWith(PART.wallFace(''))) {
        wall = { roomId: '', wallId: o.name.slice(PART.wallFace('').length), interior: false };
      }
      if (o.name.startsWith(PART.interiorWall(''))) {
        wall = { roomId: '', wallId: o.name.slice(PART.interiorWall('').length), interior: true };
      }
      if (o.name === PART.floor) floor = true;
      if (o.name.startsWith('stair-railing:')) return null;
      if (o.name.startsWith('stair:')) return { kind: 'stair', stairId: String(data['stairId']), point };
      if (o.name.startsWith('roof:') && typeof data['roofId'] === 'string') {
        return { kind: 'roof', roofId: data['roofId'], point };
      }
      if (o.name.startsWith('house-room:')) {
        roomId = String(data['roomId']);
        break;
      }
    }
    if (!roomId) return null;
    if (itemId) return { kind: 'item', roomId, itemId, point };
    if (wall) return { kind: 'wall', roomId, wallId: wall.wallId, interior: wall.interior, point };
    if (floor) return { kind: 'room', roomId, point };
    return null;
  }

  /** The furniture of every room on the edited floor, for picking items and the rotate handle. */
  get furnitureGroups(): Object3D[] {
    const groups = [...this.layers.entries()]
      .filter(([roomId]) => this.roomLevel(roomId) === this.view.level)
      .map(([, layer]) => layer.group);
    return this.gardenEditable ? [...groups, this.outdoors.itemLayer.group] : groups;
  }

  /** The room an item's furniture group belongs to. */
  roomOfItem(object: Object3D): string | null {
    for (let o: Object3D | null = object; o; o = o.parent) {
      if (o === this.outdoors.itemLayer.group) return GARDEN;
      if (o.name.startsWith('house-room:')) return String((o.userData as { roomId?: string }).roomId);
    }
    return null;
  }

  /** Outlines a room's floor, a wall, a stair or a roof; null for none. */
  setOutline(outline: HouseOutline | null): void {
    if (JSON.stringify(outline) === JSON.stringify(this.outline)) return;
    this.outline = outline;
    this.drawOutline();
    this.options.requestRender();
  }

  /** The house's extent in scene units: every floor up to `level` (all of them when omitted). */
  bounds(level?: number): Box3 {
    const box = new Box3();
    const built = this.built;
    if (!built) return box;
    built.group.updateMatrixWorld(true);
    for (const [l, floor] of built.floors) {
      if (level === undefined || l === level) box.expandByObject(floor);
    }
    if (level === undefined) box.expandByObject(built.group.getObjectByName(HOUSE_PART.roofs) ?? built.group);
    if (box.isEmpty()) box.set(new Vector3(-1, 0, -1), new Vector3(1, 2.5, 1));
    return box;
  }

  /**
   * Runs `draw` with the house as a picture: no selection or warning outlines. Restores them in the same task, so the
   * on-screen view never shows the difference.
   */
  drawClean<T>(draw: () => T): T {
    const shown = this.outlines.map((o) => o.visible);
    this.outlines.forEach((o) => (o.visible = false));
    this.syncLayers(null, new Set());
    try {
      return draw();
    } finally {
      this.outlines.forEach((o, i) => (o.visible = shown[i]));
      this.syncLayers(this.selected, this.warned);
    }
  }

  /** Every floor and roof shown, walls whole: the house as a picture (thumbnails). Undo with {@link setView}. */
  showWholeHouse(): void {
    const built = this.built;
    if (!built) return;
    for (const floor of built.floors.values()) floor.visible = true;
    for (const layer of this.layers.values()) layer.group.visible = true;
    const roofs = built.group.getObjectByName(HOUSE_PART.roofs);
    if (roofs) for (const roof of roofs.children) roof.visible = true;
    this.outdoors.group.visible = true;
    this.setClipping(null);
    built.group.traverse((o) => {
      if (o.name.startsWith('house-wall:') || o.name.startsWith('house-opening:')) o.visible = true;
      if (o.name.startsWith(PART.wallFace(''))) o.visible = true;
      if (o.name === PART.ceiling) o.visible = false;
      if (o.name === HOUSE_PART.band) o.visible = true;
    });
    this.sky.ground.visible = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearOutline();
    this.clearHouse();
    for (const roomId of [...this.layers.keys()]) this.dropLayer(roomId);
    this.outdoors.dispose();
    this.lighting.dispose();
    this.sky.dispose();
  }

  // ---- Applying state ----

  private applyScenes(): void {
    const built = this.built;
    const model = this.model;
    if (!built || !model) return;
    const first = [...this.scenes.values()][0];
    if (first) this.setLighting(first.lighting.mode === 'evening' ? 'evening' : 'day');
    let repainted = false;
    for (const room of model.rooms) {
      const group = built.rooms.get(room.id);
      const scene = this.scenes.get(room.id);
      if (!group || !scene) continue;
      let layer = this.layers.get(room.id);
      if (!layer) {
        const roomId = room.id;
        layer = new FurnitureLayer(this.options.assets, this.options.requestRender, (count) =>
          this.setPending(roomId, count),
        );
        this.layers.set(room.id, layer);
        group.add(layer.group);
      }
      if (this.painted.get(room.id) !== scene.finishes) {
        this.painted.set(room.id, scene.finishes);
        repainted = true;
        this.paint(room.id, scene.finishes);
      }
    }
    for (const roomId of [...this.layers.keys()]) {
      if (!this.scenes.has(roomId) || !built.rooms.has(roomId)) this.dropLayer(roomId);
    }
    this.syncLayers(this.selected, this.warned);
    // Low walls are cut in their materials, which only painting replaces.
    if (repainted) this.applyClippingToFloor();
    this.options.requestRender();
  }

  private syncLayers(selected: { roomId: string; itemId: string } | null, warned: ReadonlySet<string>): void {
    for (const [roomId, layer] of this.layers) {
      const scene = this.scenes.get(roomId);
      if (!scene) continue;
      const mine = new Set(
        [...warned].filter((k) => k.startsWith(`${roomId}/`)).map((k) => k.slice(roomId.length + 1)),
      );
      layer.sync(scene.items, this.lookup, selected?.roomId === roomId ? selected.itemId : null, mine);
    }
    this.outdoors.syncItems(this.lookup, ...this.gardenMarks(selected, warned));
  }

  /** The selected garden item and the garden's warned items, from the house-wide selection and warning keys. */
  private gardenMarks(
    selected: { roomId: string; itemId: string } | null,
    warned: ReadonlySet<string>,
  ): [string | null, ReadonlySet<string>] {
    const prefix = `${GARDEN}/`;
    return [
      selected?.roomId === GARDEN ? selected.itemId : null,
      new Set([...warned].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length))),
    ];
  }

  private setPending(key: string, count: number): void {
    this.pending.set(key, count);
    this.options.modelsPending?.([...this.pending.values()].reduce((s, n) => s + n, 0));
  }

  private paint(roomId: string, finishes: SceneFinishes): void {
    const group = this.built?.rooms.get(roomId);
    const room = this.model?.rooms.find((r) => r.id === roomId);
    if (!group || !room) return;
    const materialId = finishes.floor.materialId;
    if (!this.floorMaps.has(materialId)) {
      this.floorMaps.set(materialId, null);
      void this.options.assets
        .floor(materialId)
        .then((maps) => {
          if (this.disposed) return;
          this.floorMaps.set(materialId, maps);
          // Repaint every room on this floor material now its textures have arrived.
          for (const [id, painted] of this.painted) {
            if (painted.floor.materialId === materialId) this.paint(id, painted);
          }
          this.options.requestRender();
        })
        .catch(() => {
          // Keep the plain floor tone if the textures can't be fetched.
        });
    }
    applyFinishes(group, room.geometry, finishes, {
      walls: this.wallTextures.get(roomId) ?? new Map(),
      floor: this.floorMaps.get(materialId) ?? null,
    });
    if (this.view.walls === 'low' && (group.userData as { level?: number }).level === this.view.level) {
      this.applyClippingToFloor();
    }
  }

  private applyView(): void {
    const built = this.built;
    if (!built) return;
    const { level, showAbove, showRoofs } = this.view;
    const all = !this.orbit;
    for (const [l, floor] of built.floors) floor.visible = all || l <= level || showAbove;
    // The floors above are scenery: their furniture stays hidden in orbit.
    for (const [roomId, layer] of this.layers) {
      layer.group.visible = all || (this.roomLevel(roomId) ?? level) <= level;
    }
    const roofs = built.group.getObjectByName(HOUSE_PART.roofs);
    if (roofs) {
      for (const roof of roofs.children) {
        const roofLevel = (roof.userData as { level?: number }).level ?? 0;
        // Roofs on shows the roofs up to the edited floor's; the ones higher up come with the floors above.
        roof.visible = all || (showRoofs && (roofLevel <= level || showAbove));
      }
    }
    built.group.traverse((o) => {
      if (o.name === PART.ceiling) o.visible = all;
    });
    // Over the edited floor's removed walls the floor's edge would hang in the air: only with what stands on it.
    for (const [l, floor] of built.floors) {
      floor.traverse((o) => {
        if (o.name === HOUSE_PART.band) o.visible = all || showAbove || l !== level;
      });
    }
    // Looking down into a basement, the ground (and the garden on it) would be in the way.
    this.sky.ground.visible = all || level >= 0;
    this.outdoors.group.visible = all || level >= 0;
    if (!this.orbit) {
      built.group.traverse((o) => {
        if (o.name.startsWith('house-wall:') || o.name.startsWith('house-opening:')) o.visible = true;
        if (o.name.startsWith(PART.wallFace(''))) o.visible = true;
      });
    }
    this.applyClippingToFloor();
  }

  /** Low walls: every wall material on the edited floor is cut at {@link LOW_WALL_MM} above it. */
  private applyClippingToFloor(): void {
    const low = this.orbit && this.view.walls === 'low';
    this.clip.constant = (this.elevation(this.view.level) + LOW_WALL_MM) * MM;
    this.setClipping(low ? this.clip : null);
  }

  private setClipping(plane: Plane | null): void {
    const built = this.built;
    if (!built) return;
    const planes = plane ? [plane] : null;
    const floor = built.floors.get(this.view.level);
    const walls = (o: Object3D) =>
      o.name.startsWith('house-wall:') ||
      o.name.startsWith(PART.wallFace('')) ||
      o.name.startsWith(PART.interiorWall('')) ||
      inOpening(o);
    // Materials are shared across floors (the outside colour, door frames): one is cut when any wall on the edited
    // floor uses it. Floors below stand under the cut, so it doesn't touch them.
    const cut = new Set<Material>();
    const all = new Set<Material>();
    built.group.traverse((o) => {
      if (!(o instanceof Mesh) || !walls(o)) return;
      for (const material of materials(o)) {
        all.add(material);
        if (floor && isUnder(o, floor)) cut.add(material);
      }
    });
    for (const material of all) {
      const next = cut.has(material) ? planes : null;
      if (material.clippingPlanes !== next) {
        material.clippingPlanes = next;
        material.needsUpdate = true;
      }
    }
  }

  private drawOutline(): void {
    this.clearOutline();
    const built = this.built;
    const outline = this.outline;
    if (!built || !outline) return;
    const line = () =>
      new LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true, opacity: 0.95 });
    const edges = (mesh: Object3D | undefined) => {
      if (!(mesh instanceof Mesh) || !mesh.parent) return;
      const segments = new LineSegments(new EdgesGeometry(mesh.geometry, 20), line());
      segments.name = 'house-outline';
      segments.renderOrder = 10;
      mesh.updateMatrix();
      segments.applyMatrix4(mesh.matrix);
      mesh.parent.add(segments);
      this.outlines.push(segments);
    };
    const box = (object: Object3D | undefined) => {
      if (!object) return;
      const helper = new Box3Helper(new Box3().setFromObject(object), new Color(ACCENT));
      helper.name = 'house-outline';
      (helper.material as LineBasicMaterial).depthTest = false;
      helper.renderOrder = 10;
      this.scene.add(helper);
      this.outlines.push(helper);
    };
    built.group.updateMatrixWorld(true);
    switch (outline.kind) {
      case 'room':
        edges(built.rooms.get(outline.roomId)?.getObjectByName(PART.floor));
        break;
      case 'wall': {
        const room = built.rooms.get(outline.roomId);
        edges(
          room?.getObjectByName(PART.wallFace(outline.wallId)) ??
            room?.getObjectByName(PART.interiorWall(outline.wallId)),
        );
        break;
      }
      case 'opening':
        box(built.group.getObjectByName(HOUSE_PART.opening(outline.roomId, outline.openingId)));
        break;
      case 'stair':
        box(built.group.getObjectByName(HOUSE_PART.stair(outline.stairId)));
        break;
      case 'roof':
        box(built.group.getObjectByName(HOUSE_PART.roof(outline.roofId)));
        break;
    }
  }

  private clearOutline(): void {
    for (const o of this.outlines) {
      o.removeFromParent();
      (o as LineSegments).geometry?.dispose();
      ((o as LineSegments).material as Material | undefined)?.dispose();
    }
    this.outlines = [];
  }

  private fitLighting(): void {
    // Shadows over the whole plot, so trees and fences cast them too.
    const box = this.bounds().union(this.outdoors.bounds());
    const centre = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    this.lighting.fit({
      centreX: centre.x,
      centreZ: centre.z,
      width: size.x,
      depth: size.z,
      height: box.max.y,
    });
  }

  private roomLevel(roomId: string): number | undefined {
    return this.model?.rooms.find((r) => r.id === roomId)?.floorLevel;
  }

  private dropLayer(roomId: string): void {
    const layer = this.layers.get(roomId);
    if (!layer) return;
    layer.group.removeFromParent();
    layer.dispose();
    this.layers.delete(roomId);
    this.pending.delete(roomId);
    this.painted.delete(roomId);
  }

  private clearHouse(): void {
    const built = this.built;
    if (!built) return;
    // Furniture layers outlive a rebuild: take them out before the house is disposed.
    for (const layer of this.layers.values()) layer.group.removeFromParent();
    this.clearOutline();
    this.scene.remove(built.group);
    disposeObject(built.group, { has: (texture) => this.options.assets.isOwned(texture) });
    this.built = null;
  }
}

/** A plan point in the house (mm) at `heightMm` above the ground floor, in scene units. */
export function houseScenePoint(p: Point, heightMm = 0): Vector3 {
  return new Vector3(p.x * MM, heightMm * MM, -p.y * MM);
}

function inOpening(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (o.name.startsWith('house-opening:')) return true;
  }
  return false;
}

function isUnder(object: Object3D, ancestor: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (o === ancestor) return true;
  }
  return false;
}

/** Whether this point of an object is clipped off by its material (low walls), so it isn't on screen. */
function cutAway(object: Object3D, point: Vector3): boolean {
  if (!(object instanceof Mesh)) return false;
  return materials(object).every((m) => m.clippingPlanes?.some((p) => p.distanceToPoint(point) < 0) ?? false);
}

function visibleUpTo(object: Object3D, root: Object3D): boolean {
  for (let o: Object3D | null = object; o && o !== root; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}
