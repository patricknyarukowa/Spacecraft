import type { RoomGeometry, SceneDocument, SceneFinishes } from '@spacecraft/shared/models';
import { isOpenWall, roomPolygon, type Point } from '@spacecraft/planner/engine';
import {
  Box3,
  BoxGeometry,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  type Object3D,
  Scene,
  type Group,
  type Raycaster,
  type Texture,
  Vector3,
  type WebGLRenderer,
} from 'three';
import type { AssetCache, FloorTextures } from './assets';
import { applyFinishes } from './finishes';
import { FurnitureLayer, type FurnitureLookup } from './furniture';
import { LightingRig } from './lighting';
import { buildRoom, disposeObject, PART, roomBounds } from './room-builder';
import { Sky } from './sky';
import { wallsFacingCamera } from './view-helpers';

const WALL_FACE_PREFIX = PART.wallFace('');
const INTERIOR_WALL_PREFIX = PART.interiorWall('');

export interface DesignStageOptions {
  readonly renderer: WebGLRenderer;
  /** Shared between stages drawn by the same renderer, so a model or texture loads once. */
  readonly assets: AssetCache;
  readonly shadowMapSize: number;
  /** Something changed that needs a new frame (a model or texture arrived). */
  readonly requestRender: () => void;
  readonly modelsPending?: (count: number) => void;
}

/**
 * What one design looks like in 3D, without a camera or input: the room shell with the design's finishes, its
 * furniture and its lighting, in a scene of its own. The planner draws one stage; the compare view draws two with
 * one renderer and one camera. {@link dispose} releases the stage's GPU resources (not the shared asset cache).
 */
export class DesignStage {
  readonly scene = new Scene();
  private readonly lighting: LightingRig;
  /** The sky, ground, stars and moon around the room (ADR-135). */
  private readonly sky = new Sky();
  private readonly furniture: FurnitureLayer;
  private room: Group | null = null;
  private wallTextures = new Map<string, Texture>();
  private floor: { id: string; maps: FloorTextures | null } | null = null;
  private finishes: SceneFinishes | null = null;
  private lookup: FurnitureLookup = () => undefined;
  private selectedId: string | null = null;
  private warnedIds: ReadonlySet<string> = new Set();
  private disposed = false;
  private _geometry: RoomGeometry | null = null;
  private _polygon: Point[] = [];
  private _design: SceneDocument | null = null;
  /** Walls the user hid for this visit (ADR-132); never saved. */
  private userHidden: ReadonlySet<string> = new Set();
  private lastView: { camera: Vector3; orbit: boolean } | null = null;
  /** The selected wall (room or interior), door or window, outlined (ADR-132). */
  private selectedWallId: string | null = null;
  private wallOutline: LineSegments | null = null;

  constructor(private readonly options: DesignStageOptions) {
    this.lighting = new LightingRig(this.scene, options.renderer, options.shadowMapSize);
    this.furniture = new FurnitureLayer(options.assets, options.requestRender, (count) =>
      options.modelsPending?.(count),
    );
    this.scene.add(this.furniture.group, this.sky.group);
  }

  get geometry(): RoomGeometry | null {
    return this._geometry;
  }

  /** The room outline in plan millimetres (empty before the room arrives). */
  get polygon(): readonly Point[] {
    return this._polygon;
  }

  get design(): SceneDocument | null {
    return this._design;
  }

  /** The placed furniture, for picking. */
  get furnitureGroup(): Group {
    return this.furniture.group;
  }

  /**
   * Builds the room shell. `wallTextureUrls` maps wall ids to signed photo-texture URLs (cached by URL); an expired
   * or unreadable texture falls back to the wall's paint. Resolves false if the stage was disposed meanwhile.
   */
  async setRoom(
    geometry: RoomGeometry,
    wallTextureUrls: ReadonlyMap<string, string> = new Map(),
  ): Promise<boolean> {
    const textures = new Map<string, Texture>();
    await Promise.all(
      [...wallTextureUrls].map(async ([wallId, url]) => {
        try {
          textures.set(wallId, await this.options.assets.texture(url));
        } catch {
          // Paint instead.
        }
      }),
    );
    if (this.disposed) return false;

    this.clearRoom();
    this._geometry = geometry;
    this._polygon = roomPolygon(geometry);
    this.wallTextures = textures;
    this.room = buildRoom(geometry);
    this.room.traverse((o) => {
      if (o instanceof Mesh) o.receiveShadow = true;
    });
    this.scene.add(this.room);
    this.wallOutline = null;
    this.outlineWall();
    const { centre, size } = roomBounds(geometry);
    this.lighting.fit({ centreX: centre.x, centreZ: centre.z, width: size.x, depth: size.z, height: size.y });
    this.finishes = null;
    this.applyDesign();
    return true;
  }

  /** Shows a design: finishes, furniture and lighting. Cheap to call on every edit. */
  setDesign(
    scene: SceneDocument,
    lookup: FurnitureLookup,
    selectedId: string | null = null,
    warnedIds: ReadonlySet<string> = new Set(),
  ): void {
    this._design = scene;
    this.lookup = lookup;
    this.selectedId = selectedId;
    this.warnedIds = warnedIds;
    this.applyDesign();
  }

  /**
   * Runs `draw` with the design as a picture: no selection outline, rotate handle or warning outlines. Restores
   * them straight after, in the same task, so the on-screen view never shows the difference.
   */
  drawClean<T>(draw: () => T): T {
    const design = this._design;
    if (!design) return draw();
    this.furniture.sync(design.items, this.lookup, null, new Set());
    try {
      return draw();
    } finally {
      this.furniture.sync(design.items, this.lookup, this.selectedId, this.warnedIds);
    }
  }

  /**
   * Seen from orbit at `cameraPosition`, hides the walls between the camera and the room (with their doors and
   * windows) and the ceiling, so you can see in. In the walkthrough (`orbit` false) every wall and the ceiling show.
   * The sky and ground (ADR-135) show from every camera.
   */
  showFrom(cameraPosition: Vector3, orbit: boolean): void {
    const geometry = this._geometry;
    const room = this.room;
    if (!room || !geometry) return;
    this.lastView = { camera: cameraPosition.clone(), orbit };
    const hidden = new Set([
      ...(orbit ? wallsFacingCamera(geometry, cameraPosition) : []),
      ...this.userHidden,
    ]);
    for (const wall of geometry.interiorWalls ?? []) {
      const part = room.getObjectByName(PART.interiorWall(wall.id));
      if (part) part.visible = !this.userHidden.has(wall.id);
    }
    for (const wall of geometry.walls) {
      const show = !hidden.has(wall.id);
      for (const name of [PART.wall(wall.id), PART.wallFace(wall.id)]) {
        const part = room.getObjectByName(name);
        if (part) part.visible = show;
      }
    }
    for (const opening of geometry.openings) {
      const parts = room.getObjectByName(PART.opening(opening.id));
      // The strip where a wall was removed lies on the floor: it hides nothing, so it always shows.
      if (parts) parts.visible = !hidden.has(opening.wallId) || isOpenWall(geometry, opening);
    }
    const ceiling = room.getObjectByName(PART.ceiling);
    if (ceiling) ceiling.visible = !orbit;
  }

  /**
   * The visible wall face the ray meets first, with where it meets it (scene units); null when it meets none or
   * furniture is in front. For dragging walls in the 3D view (ADR-121).
   */
  wallAt(raycaster: Raycaster): { wallId: string; point: Vector3; interior: boolean } | null {
    const room = this.room;
    if (!room) return null;
    const faces = room.children.filter(
      (o) => o.visible && (o.name.startsWith(WALL_FACE_PREFIX) || o.name.startsWith(INTERIOR_WALL_PREFIX)),
    );
    const hit = raycaster.intersectObjects(faces, false)[0];
    if (!hit) return null;
    const interior = hit.object.name.startsWith(INTERIOR_WALL_PREFIX);
    const prefix = interior ? INTERIOR_WALL_PREFIX : WALL_FACE_PREFIX;
    return { wallId: hit.object.name.slice(prefix.length), point: hit.point, interior };
  }

  /**
   * The door, window or doorway the ray meets first (its frame, leaf or glass), unless a visible wall is in front;
   * null when none. For selecting one in 3D (ADR-132).
   */
  openingAt(raycaster: Raycaster): string | null {
    const room = this.room;
    if (!room) return null;
    const prefix = PART.opening('');
    const groups: Object3D[] = [];
    room.traverse((o) => {
      if (o.name.startsWith(prefix) && visibleUpTo(o, room)) groups.push(o);
    });
    const hit = raycaster.intersectObjects(groups, true).find((h) => visibleUpTo(h.object, room));
    if (!hit) return null;
    const wall = this.wallAt(raycaster);
    if (wall && wall.point.distanceTo(raycaster.ray.origin) < hit.distance - 1e-3) return null;
    for (let o: Object3D | null = hit.object; o && o !== room; o = o.parent) {
      if (o.name.startsWith(prefix)) return o.name.slice(prefix.length);
    }
    return null;
  }

  /** True when the ray meets the floor before any visible wall: a tap there selects the room (ADR-132). */
  floorAt(raycaster: Raycaster): boolean {
    const room = this.room;
    const floor = room?.getObjectByName(PART.floor);
    if (!room || !floor) return false;
    const targets = room.children.filter(
      (o) =>
        o === floor ||
        (o.visible && (o.name.startsWith(WALL_FACE_PREFIX) || o.name.startsWith(INTERIOR_WALL_PREFIX))),
    );
    return raycaster.intersectObjects(targets, false)[0]?.object === floor;
  }

  /** Outlines the selected wall (room or interior), door or window; null for none. */
  setSelectedWall(wallId: string | null): void {
    if (wallId === this.selectedWallId) return;
    this.selectedWallId = wallId;
    this.outlineWall();
    this.options.requestRender();
  }

  /** The wall outline: its face's edges, drawn over everything so it shows from any side, hidden or not. */
  private outlineWall(): void {
    if (this.wallOutline) {
      this.wallOutline.removeFromParent();
      this.wallOutline.geometry.dispose();
      (this.wallOutline.material as LineBasicMaterial).dispose();
      this.wallOutline = null;
    }
    const id = this.selectedWallId;
    const mesh = id
      ? (this.room?.getObjectByName(PART.wallFace(id)) ?? this.room?.getObjectByName(PART.interiorWall(id)))
      : undefined;
    const opening = id && !mesh ? this.room?.getObjectByName(PART.opening(id)) : undefined;
    if (!(mesh instanceof Mesh || opening) || !this.room) return;
    let edges: EdgesGeometry;
    if (mesh instanceof Mesh) {
      edges = new EdgesGeometry(mesh.geometry, 20);
    } else {
      this.room.updateMatrixWorld(true);
      const box = new Box3().setFromObject(opening as Object3D);
      const size = box.getSize(new Vector3());
      const centre = box.getCenter(new Vector3());
      const solid = new BoxGeometry(size.x, size.y, size.z).translate(centre.x, centre.y, centre.z);
      edges = new EdgesGeometry(solid);
      solid.dispose();
    }
    const outline = new LineSegments(
      edges,
      new LineBasicMaterial({ color: 0x4f6b55, depthTest: false, transparent: true, opacity: 0.95 }),
    );
    outline.name = 'wall-outline';
    outline.renderOrder = 10;
    // On the room, not the wall: orbit view hides the walls nearest the camera, and the outline still shows where
    // the selected one is.
    if (mesh instanceof Mesh) {
      mesh.updateMatrix();
      outline.applyMatrix4(mesh.matrix);
    }
    this.room.add(outline);
    this.wallOutline = outline;
  }

  /** Hides these walls (room or interior) in 3D until shown again (ADR-132). Not part of the design. */
  setHiddenWalls(ids: ReadonlySet<string>): void {
    this.userHidden = ids;
    if (this.lastView) this.showFrom(this.lastView.camera, this.lastView.orbit);
    this.options.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearRoom();
    this.furniture.dispose();
    this.lighting.dispose();
    this.sky.dispose();
  }

  private applyDesign(): void {
    const design = this._design;
    if (!design) return;
    if (design.lighting.mode !== this.lighting.current) {
      this.lighting.setMode(design.lighting.mode === 'evening' ? 'evening' : 'day');
      this.sky.setMode(this.lighting.current);
    }
    if (this.room && this._geometry && design.finishes !== this.finishes) {
      this.finishes = design.finishes;
      this.applyFinishes();
    }
    this.furniture.sync(design.items, this.lookup, this.selectedId, this.warnedIds);
    this.options.requestRender();
  }

  private applyFinishes(): void {
    const finishes = this.finishes;
    if (!finishes || !this.room || !this._geometry) return;
    const materialId = finishes.floor.materialId;
    if (this.floor?.id !== materialId) {
      this.floor = { id: materialId, maps: null };
      void this.options.assets
        .floor(materialId)
        .then((maps) => {
          if (this.floor?.id !== materialId || this.disposed) return;
          this.floor = { id: materialId, maps };
          this.applyFinishes();
          this.options.requestRender();
        })
        .catch(() => {
          // Keep the plain floor tone if the textures can't be fetched.
        });
    }
    applyFinishes(this.room, this._geometry, finishes, {
      walls: this.wallTextures,
      floor: this.floor?.maps ?? null,
    });
  }

  private clearRoom(): void {
    if (!this.room) return;
    this.scene.remove(this.room);
    disposeObject(this.room, { has: (texture) => this.options.assets.isOwned(texture) });
    this.room = null;
  }
}

/** Whether `object` and every parent below `root` are visible. */
function visibleUpTo(object: Object3D, root: Object3D): boolean {
  for (let o: Object3D | null = object; o && o !== root; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}
