import type { RoomGeometry, SceneDocument, SceneFinishes } from '@spacecraft/shared/models';
import {
  footprint,
  insideRoom,
  type Point,
  roomCentre,
  roomPolygon,
  roomWalls,
} from '@spacecraft/planner/engine';
import {
  ACESFilmicToneMapping,
  Mesh,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Plane,
  Raycaster,
  SRGBColorSpace,
  Scene,
  type Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Group,
  type Object3D,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AssetCache, type FloorTextures } from './assets';
import { applyFinishes } from './finishes';
import { FURNITURE_PART, FurnitureLayer, type FurnitureLookup } from './furniture';
import { LightingRig } from './lighting';
import { buildRoom, disposeObject, MM, PART, roomBounds } from './room-builder';
import { WalkControls } from './walkthrough';

export type CameraMode = 'orbit' | 'walk';
export type GesturePhase = 'move' | 'end';

export interface PlannerViewEvents {
  /** An item was tapped or clicked (null: empty space). */
  select(itemId: string | null): void;
  /** An unlocked item is being dragged; `centre` is where its footprint centre would be, in plan millimetres. */
  drag(itemId: string, centre: Point, phase: GesturePhase): void;
  /** The rotate handle is being dragged; `rotationDeg` is unsnapped. `free` when Shift is held. */
  rotate(itemId: string, rotationDeg: number, phase: GesturePhase, free: boolean): void;
  /** How many furniture models are still loading (0: every item shows its model, or its placeholder box). */
  modelsPending?(count: number): void;
}

export interface PlannerViewOptions {
  readonly events: PlannerViewEvents;
  /** Where floor textures and model decoders are served; `/planner/` by default. */
  readonly assetBase?: string;
  /** Phones: smaller shadow maps and pixel ratio for the 30 fps target. */
  readonly lowPower?: boolean;
}

/** How far a pointer may travel before a tap becomes a drag, in CSS pixels. */
const TAP_SLOP = 6;

interface Gesture {
  readonly pointerId: number;
  readonly start: Vector2;
  readonly last: Vector2;
  kind: 'pending' | 'drag' | 'rotate' | 'look';
  readonly itemId: string | null;
  readonly plane: Plane;
  /** Drag: pointer-to-centre offset in plan mm. Rotate: pointer angle minus the item's rotation, in degrees. */
  readonly offset: Point;
  readonly angleOffset: number;
  moved: boolean;
}

/**
 * The planner's 3D view (PLAN section 7): the room with a design's finishes and furniture, lit for day or evening,
 * seen with orbit controls or walked through at eye height. Pointer input becomes high-level events (select, drag,
 * rotate) for the planner store, which owns the document and calls {@link setDesign} back. Renders on demand, and
 * every frame only while walking. {@link dispose} releases every GPU resource.
 */
export class PlannerView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(55, 1, 0.05, 200);
  private readonly controls: OrbitControls;
  private readonly walk: WalkControls;
  private readonly assets: AssetCache;
  private readonly lighting: LightingRig;
  private readonly furniture: FurnitureLayer;
  private readonly raycaster = new Raycaster();
  private readonly resize: ResizeObserver;
  private geometry: RoomGeometry | null = null;
  private polygon: Point[] = [];
  private room: Group | null = null;
  private wallTextures = new Map<string, Texture>();
  private floor: { id: string; maps: FloorTextures | null } | null = null;
  private finishes: SceneFinishes | null = null;
  private design: SceneDocument | null = null;
  private lookup: FurnitureLookup = () => undefined;
  private selectedId: string | null = null;
  private mode: CameraMode = 'orbit';
  private gesture: Gesture | null = null;
  private readonly activePointers = new Set<number>();
  private frame = 0;
  private lastFrame = 0;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: PlannerViewOptions,
  ) {
    this.renderer = new WebGLRenderer({
      antialias: !options.lowPower,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, options.lowPower ? 1.5 : 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.canvas = this.renderer.domElement;
    Object.assign(this.canvas.style, {
      display: 'block',
      width: '100%',
      height: '100%',
      touchAction: 'none',
    });
    container.appendChild(this.canvas);

    this.assets = new AssetCache(this.renderer, options.assetBase ?? '/planner/');
    this.lighting = new LightingRig(this.scene, this.renderer, options.lowPower ? 1024 : 2048);
    this.furniture = new FurnitureLayer(
      this.assets,
      () => this.requestRender(),
      (count) => this.options.events.modelsPending?.(count),
    );
    this.scene.add(this.furniture.group);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener('change', () => {
      this.updateWallVisibility();
      this.requestRender();
    });
    this.walk = new WalkControls(
      this.camera,
      (x, z) => this.canStandAt(x, z),
      () => this.requestRender(),
    );

    // Capture phase: runs before OrbitControls' own listener, so a press on furniture can switch orbiting off.
    this.canvas.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    globalThis.addEventListener('keydown', this.onKey);
    globalThis.addEventListener('keyup', this.onKey);
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(container);
    this.fit();
  }

  /** Builds the room shell. `wallTextureUrls` maps wall ids to signed photo-texture URLs (cached by URL). */
  async setRoom(
    geometry: RoomGeometry,
    wallTextureUrls: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    const textures = new Map<string, Texture>();
    await Promise.all(
      [...wallTextureUrls].map(async ([wallId, url]) => {
        try {
          textures.set(wallId, await this.assets.texture(url));
        } catch {
          // An expired or unreadable texture falls back to the wall's paint.
        }
      }),
    );
    if (this.disposed) return;

    const first = this.geometry === null;
    this.clearRoom();
    this.geometry = geometry;
    this.polygon = roomPolygon(geometry);
    this.wallTextures = textures;
    this.room = buildRoom(geometry);
    this.room.traverse((o) => {
      if (o instanceof Mesh) o.receiveShadow = true;
    });
    this.scene.add(this.room);
    const { centre, size } = roomBounds(geometry);
    this.lighting.fit({ centreX: centre.x, centreZ: centre.z, width: size.x, depth: size.z, height: size.y });
    this.finishes = null;
    if (this.design) this.applyDesign();
    if (first) this.enterMode();
    this.updateWallVisibility();
    this.requestRender();
  }

  /** Shows a design: finishes, furniture and lighting. Cheap to call on every edit. */
  setDesign(
    scene: SceneDocument,
    lookup: FurnitureLookup,
    selectedId: string | null,
    warnedIds: ReadonlySet<string> = new Set(),
  ): void {
    this.design = scene;
    this.lookup = lookup;
    this.selectedId = selectedId;
    this.applyDesign(warnedIds);
  }

  /** Before the room has loaded, the mode is remembered and applied when it arrives. */
  setCameraMode(mode: CameraMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.cancelGesture();
    if (!this.geometry) return;
    this.enterMode();
    this.updateWallVisibility();
    this.requestRender();
  }

  private enterMode(): void {
    if (!this.geometry) return;
    this.controls.enabled = this.mode === 'orbit';
    this.walk.setEnabled(this.mode === 'walk');
    if (this.mode === 'walk') {
      this.placeWalker(this.geometry);
    } else {
      this.frameRoom();
    }
  }

  /**
   * Starts the walkthrough near one end of the room looking down its longer side, so the first view shows the room
   * rather than a wall at arm's length. Moves closer to the middle until the spot is inside the room.
   */
  private placeWalker(geometry: RoomGeometry): void {
    const centre = roomCentre(geometry);
    const xs = this.polygon.map((p) => p.x);
    const ys = this.polygon.map((p) => p.y);
    const width = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
    const depth = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
    // Plan direction the viewer faces: north (+y, yaw 0) along a deep room, east (+x, yaw -90 degrees) along a wide one.
    const alongY = depth >= width;
    const dir = alongY ? { x: 0, y: 1 } : { x: 1, y: 0 };
    const yaw = alongY ? 0 : -Math.PI / 2;
    const extent = alongY ? depth : width;
    for (const share of [0.38, 0.3, 0.2, 0.1, 0]) {
      const x = (centre.x - dir.x * extent * share) * MM;
      const z = -(centre.y - dir.y * extent * share) * MM;
      if (share === 0 || this.canStandAt(x, z)) {
        // A little below the horizon: furniture and floor rather than ceiling.
        this.walk.place(x, z, yaw, -0.2);
        return;
      }
    }
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  /** Walkthrough joystick input, each axis in -1..1 (x strafes right, y walks forward). */
  setJoystick(x: number, y: number): void {
    this.walk.setJoystick(x, y);
    this.requestRender();
  }

  /** The floor point under a screen position, in plan millimetres (for dropping catalogue items). */
  planPointAt(clientX: number, clientY: number, elevationMm = 0): Point | null {
    const hit = this.hitPlane(clientX, clientY, new Plane(new Vector3(0, 1, 0), -elevationMm * MM));
    return hit ? { x: Math.round(hit.x / MM), y: Math.round(-hit.z / MM) } : null;
  }

  /** Looks at the whole room from above one corner. */
  frameRoom(): void {
    if (!this.geometry) return;
    const { centre, size } = roomBounds(this.geometry);
    // Fit the room's bounding sphere into the narrower field of view, looking down from a corner.
    const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
    const vertical = (this.camera.fov * Math.PI) / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * this.camera.aspect);
    const distance = (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.02;
    this.controls.target.copy(centre).setY(size.y * 0.3);
    this.camera.position
      .copy(this.controls.target)
      .addScaledVector(new Vector3(0.55, 0.8, 0.62).normalize(), distance);
    this.camera.far = Math.max(50, distance * 20);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  /** The current view as a PNG data URL. */
  snapshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  requestRender(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const seconds = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
      this.lastFrame = now;
      if (this.walk.update(seconds)) this.updateWallVisibility();
      this.renderer.render(this.scene, this.camera);
      if (this.walk.moving) {
        this.requestRender();
      } else {
        this.lastFrame = 0;
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    globalThis.removeEventListener('keydown', this.onKey);
    globalThis.removeEventListener('keyup', this.onKey);
    this.controls.dispose();
    this.clearRoom();
    this.furniture.dispose();
    this.lighting.dispose();
    this.assets.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  private applyDesign(warnedIds: ReadonlySet<string> = new Set()): void {
    const design = this.design;
    if (!design) return;
    if (design.lighting.mode !== this.lighting.current) {
      this.lighting.setMode(design.lighting.mode === 'evening' ? 'evening' : 'day');
    }
    if (this.room && this.geometry && design.finishes !== this.finishes) {
      this.finishes = design.finishes;
      this.applyFinishes();
    }
    this.furniture.sync(design.items, this.lookup, this.selectedId, warnedIds);
    this.requestRender();
  }

  private applyFinishes(): void {
    const finishes = this.finishes;
    if (!finishes || !this.room || !this.geometry) return;
    const materialId = finishes.floor.materialId;
    if (this.floor?.id !== materialId) {
      this.floor = { id: materialId, maps: null };
      void this.assets
        .floor(materialId)
        .then((maps) => {
          if (this.floor?.id !== materialId || this.disposed) return;
          this.floor = { id: materialId, maps };
          this.applyFinishes();
          this.requestRender();
        })
        .catch(() => {
          // Keep the plain floor tone if the textures can't be fetched.
        });
    }
    applyFinishes(this.room, this.geometry, finishes, {
      walls: this.wallTextures,
      floor: this.floor?.maps ?? null,
    });
  }

  /** In orbit view, hides the walls between the camera and the room so you can see in. */
  private updateWallVisibility(): void {
    if (!this.room || !this.geometry) return;
    const orbit = this.mode === 'orbit';
    const camera = { x: this.camera.position.x / MM, y: -this.camera.position.z / MM };
    const hidden = new Set<string>();
    if (orbit) {
      for (const wall of roomWalls(this.geometry)) {
        const mid = { x: (wall.a.x + wall.b.x) / 2, y: (wall.a.y + wall.b.y) / 2 };
        if ((camera.x - mid.x) * wall.outward.x + (camera.y - mid.y) * wall.outward.y > 0)
          hidden.add(wall.id);
      }
    }
    const openingWall = new Map(this.geometry.openings.map((o) => [o.id, o.wallId]));
    for (const wall of this.geometry.walls) {
      const show = !hidden.has(wall.id);
      for (const name of [PART.wall(wall.id), PART.wallFace(wall.id)]) {
        const part = this.room.getObjectByName(name);
        if (part) part.visible = show;
      }
    }
    for (const [openingId, wallId] of openingWall) {
      const glass = this.room.getObjectByName(PART.glass(openingId));
      if (glass) glass.visible = !hidden.has(wallId);
    }
    const ceiling = this.room.getObjectByName(PART.ceiling);
    if (ceiling) ceiling.visible = !orbit;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.activePointers.add(event.pointerId);
    if (this.activePointers.size > 1) {
      // A second finger: pinch or pan, never a drag.
      this.cancelGesture();
      return;
    }
    const start = new Vector2(event.clientX, event.clientY);
    if (this.mode === 'walk') {
      this.beginGesture(event, { kind: 'look', itemId: this.itemAt(event), start });
      return;
    }

    const handle = this.hit(event, (o) => o.name === FURNITURE_PART.rotateHandle && o.visible);
    const rotateId = handle?.object.userData['rotateItemId'] as string | undefined;
    const item = this.design?.items.find((i) => i.id === rotateId);
    if (handle && item) {
      const centre = { x: item.position.x, y: item.position.y };
      const plane = new Plane(new Vector3(0, 1, 0), -item.position.elevationMm * MM);
      const p = this.planPointOnPlane(event, plane) ?? centre;
      const angle = (Math.atan2(p.y - centre.y, p.x - centre.x) * 180) / Math.PI;
      this.controls.enabled = false;
      this.beginGesture(event, {
        kind: 'rotate',
        itemId: item.id,
        start,
        plane,
        angleOffset: angle - item.rotationDeg,
      });
      return;
    }

    const itemId = this.itemAt(event);
    const picked = this.design?.items.find((i) => i.id === itemId);
    if (picked && !picked.locked) {
      const plane = new Plane(new Vector3(0, 1, 0), -picked.position.elevationMm * MM);
      const p = this.planPointOnPlane(event, plane);
      this.controls.enabled = false;
      this.beginGesture(event, {
        kind: 'pending',
        itemId: picked.id,
        start,
        plane,
        offset: p ? { x: picked.position.x - p.x, y: picked.position.y - p.y } : { x: 0, y: 0 },
      });
      return;
    }
    this.beginGesture(event, { kind: 'pending', itemId: itemId ?? null, start });
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    const dx = event.clientX - g.last.x;
    const dy = event.clientY - g.last.y;
    g.last.set(event.clientX, event.clientY);
    if (!g.moved && g.start.distanceTo(g.last) > TAP_SLOP) g.moved = true;
    if (!g.moved) return;

    if (g.kind === 'look') {
      this.walk.look(dx, dy);
    } else if (g.kind === 'rotate' && g.itemId) {
      const item = this.design?.items.find((i) => i.id === g.itemId);
      const p = this.planPointOnPlane(event, g.plane);
      if (item && p) {
        const angle = (Math.atan2(p.y - item.position.y, p.x - item.position.x) * 180) / Math.PI;
        this.options.events.rotate(g.itemId, angle - g.angleOffset, 'move', event.shiftKey);
      }
    } else if (g.itemId && !this.controls.enabled) {
      g.kind = 'drag';
      const p = this.planPointOnPlane(event, g.plane);
      if (p) this.options.events.drag(g.itemId, { x: p.x + g.offset.x, y: p.y + g.offset.y }, 'move');
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    this.gesture = null;
    this.controls.enabled = this.mode === 'orbit';
    if (event.type === 'pointercancel') return;
    if (!g.moved) {
      this.options.events.select(g.itemId);
    } else if (g.kind === 'drag' && g.itemId) {
      const p = this.planPointOnPlane(event, g.plane);
      const item = this.design?.items.find((i) => i.id === g.itemId);
      const centre = p
        ? { x: p.x + g.offset.x, y: p.y + g.offset.y }
        : item
          ? { x: item.position.x, y: item.position.y }
          : null;
      if (centre) this.options.events.drag(g.itemId, centre, 'end');
    } else if (g.kind === 'rotate' && g.itemId) {
      const item = this.design?.items.find((i) => i.id === g.itemId);
      if (item) this.options.events.rotate(g.itemId, item.rotationDeg, 'end', event.shiftKey);
    }
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.mode !== 'walk' || isTyping(event.target)) return;
    if (this.walk.key(event.code, event.type === 'keydown')) {
      event.preventDefault();
      this.requestRender();
    }
  };

  private beginGesture(
    event: PointerEvent,
    init: Partial<Pick<Gesture, 'plane' | 'offset' | 'angleOffset'>> &
      Pick<Gesture, 'kind' | 'itemId' | 'start'>,
  ): void {
    this.gesture = {
      pointerId: event.pointerId,
      last: init.start.clone(),
      moved: false,
      plane: new Plane(new Vector3(0, 1, 0), 0),
      offset: { x: 0, y: 0 },
      angleOffset: 0,
      ...init,
    };
  }

  private cancelGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    this.controls.enabled = this.mode === 'orbit';
    if (g?.moved && g.itemId) {
      const item = this.design?.items.find((i) => i.id === g.itemId);
      if (item && g.kind === 'drag')
        this.options.events.drag(g.itemId, { x: item.position.x, y: item.position.y }, 'end');
      if (item && g.kind === 'rotate') this.options.events.rotate(g.itemId, item.rotationDeg, 'end', false);
    }
  }

  private itemAt(event: PointerEvent): string | null {
    const hit = this.hit(event, (o) => o instanceof Mesh && o.name !== FURNITURE_PART.rotateHandle);
    return hit ? FurnitureLayer.itemIdOf(hit.object) : null;
  }

  private hit(event: PointerEvent, accept: (object: Object3D) => boolean) {
    this.pointerRay(event.clientX, event.clientY);
    return (
      this.raycaster
        .intersectObject(this.furniture.group, true)
        .find((h) => accept(h.object) && visibleChain(h.object)) ?? null
    );
  }

  private planPointOnPlane(event: PointerEvent, plane: Plane): Point | null {
    const hit = this.hitPlane(event.clientX, event.clientY, plane);
    return hit ? { x: hit.x / MM, y: -hit.z / MM } : null;
  }

  private hitPlane(clientX: number, clientY: number, plane: Plane): Vector3 | null {
    this.pointerRay(clientX, clientY);
    return this.raycaster.ray.intersectPlane(plane, new Vector3());
  }

  private pointerRay(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  private canStandAt(x: number, z: number): boolean {
    return (
      this.polygon.length < 3 || insideRoom(footprint({ x: x / MM, y: -z / MM }, 0, 400, 400), this.polygon)
    );
  }

  private clearRoom(): void {
    if (!this.room) return;
    this.scene.remove(this.room);
    disposeObject(this.room, { has: (texture) => this.assets.isOwned(texture) });
    this.room = null;
  }

  private fit(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }
}

function visibleChain(object: Object3D): boolean {
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}

function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return (
    !!element && (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName))
  );
}
