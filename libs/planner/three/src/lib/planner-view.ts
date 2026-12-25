import type { RoomGeometry, SceneDocument } from '@spacecraft/shared/models';
import { footprint, insideRoom, type Point, roomCentre, wallFrame } from '@spacecraft/planner/engine';
import {
  Mesh,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Vector2,
  Vector3,
  type Object3D,
  type WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AssetCache } from './assets';
import { DesignStage } from './design-stage';
import { FURNITURE_PART, FurnitureLayer, type FurnitureLookup } from './furniture';
import { MM } from './room-builder';
import {
  buttonLost,
  canvasToBlob,
  capturePointer,
  createRenderer,
  dragPlaneHeight,
  exportPixelRatio,
  frameCamera,
  frameRoomView,
  tapSlop,
} from './view-helpers';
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
  /**
   * While editing the room: a wall is being dragged `offsetMm` out of the room (negative: in) from where it was
   * when the drag began (ADR-121).
   */
  wall?(wallId: string, offsetMm: number, phase: GesturePhase): void;
  /** A room wall or interior wall was tapped (ADR-132). */
  wallSelect?(wallId: string): void;
  /** The floor was tapped, nothing on it. */
  roomSelect?(): void;
  /** A door, window or doorway was tapped. */
  openingSelect?(openingId: string): void;
  /** An interior wall is being dragged `dx`, `dy` mm from where it was when the drag began. */
  interiorWall?(wallId: string, dx: number, dy: number, phase: GesturePhase): void;
  /** A frame was drawn (the camera or the design changed): anything placed over the view should follow. */
  rendered?(): void;
}

export interface PlannerViewOptions {
  readonly events: PlannerViewEvents;
  /** Where floor textures and model decoders are served; `/planner/` by default. */
  readonly assetBase?: string;
  /** Phones: smaller shadow maps and pixel ratio for the 30 fps target. */
  readonly lowPower?: boolean;
}

/** Thumbnail renders: a fixed framed view, whatever the user is looking at. The server scales them to 512 px. */
export const THUMBNAIL_SIZE = { width: 960, height: 600 } as const;

interface Gesture {
  readonly pointerId: number;
  readonly start: Vector2;
  readonly last: Vector2;
  kind: 'pending' | 'drag' | 'rotate' | 'look' | 'wall' | 'interior';
  readonly itemId: string | null;
  readonly plane: Plane;
  /** Drag: pointer-to-centre offset in plan mm. Rotate: pointer angle minus the item's rotation, in degrees. */
  readonly offset: Point;
  readonly angleOffset: number;
  /** Wall drag: the wall and its outward normal in plan coordinates, and where the pointer first met the wall. */
  readonly wall?: { readonly id: string; readonly nx: number; readonly ny: number; readonly from: Point };
  moved: boolean;
  lastOffset?: number;
  /** Interior wall drag: how far it has moved, in plan mm. Item drag: the centre last sent. */
  lastMove?: Point;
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
  private readonly camera = new PerspectiveCamera(55, 1, 0.05, 200);
  private readonly controls: OrbitControls;
  private readonly walk: WalkControls;
  private readonly assets: AssetCache;
  private readonly stage: DesignStage;
  private readonly raycaster = new Raycaster();
  private readonly resize: ResizeObserver;
  private roomShown = false;
  private mode: CameraMode = 'orbit';
  private gesture: Gesture | null = null;
  private lookOnly = false;
  private roomEditing = false;
  /** The selected wall: it drags even with Build closed (ADR-132). */
  private selectedWall: string | null = null;
  private readonly activePointers = new Set<number>();
  private frame = 0;
  private lastFrame = 0;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: PlannerViewOptions,
  ) {
    this.renderer = createRenderer(!!options.lowPower);
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);

    this.assets = new AssetCache(this.renderer, options.assetBase ?? '/planner/');
    this.stage = new DesignStage({
      renderer: this.renderer,
      assets: this.assets,
      shadowMapSize: options.lowPower ? 1024 : 2048,
      requestRender: () => this.requestRender(),
      modelsPending: (count) => this.options.events.modelsPending?.(count),
    });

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

  /** While on, a wall pressed in the orbit view drags in or out (ADR-121); otherwise walls only orbit. */
  setRoomEditing(on: boolean): void {
    this.roomEditing = on;
    this.canvas.classList.toggle('room-editing', on);
  }

  /** Builds the room shell. `wallTextureUrls` maps wall ids to signed photo-texture URLs (cached by URL). */
  async setRoom(
    geometry: RoomGeometry,
    wallTextureUrls: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    if (!(await this.stage.setRoom(geometry, wallTextureUrls)) || this.disposed) return;
    const first = !this.roomShown;
    this.roomShown = true;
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
    this.stage.setDesign(scene, lookup, selectedId, warnedIds);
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

  /** Nothing is picked or dragged: pressing anywhere, furniture included, turns the view (the wizard's preview). */
  setLookOnly(lookOnly: boolean): void {
    this.lookOnly = lookOnly;
    this.cancelGesture();
  }

  /** Turns the room under the orbit camera, clockwise seen from above. */
  turnBy(degrees: number): void {
    if (this.mode !== 'orbit' || !this.geometry) return;
    const { target } = this.controls;
    const offset = this.camera.position.clone().sub(target);
    offset.applyAxisAngle(new Vector3(0, 1, 0), (degrees * Math.PI) / 180);
    this.camera.position.copy(target).add(offset);
    this.controls.update();
    this.updateWallVisibility();
    this.requestRender();
  }

  private get geometry(): RoomGeometry | null {
    return this.stage.geometry;
  }

  private get design(): SceneDocument | null {
    return this.stage.design;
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
    const xs = this.stage.polygon.map((p) => p.x);
    const ys = this.stage.polygon.map((p) => p.y);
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

  /**
   * Plan points (millimetres, y north, `h` mm above the floor) in CSS pixels from the view's top-left, as the camera
   * sees them now, with the view's size: where the action ring goes (ADR-133). Points behind the camera are left out.
   */
  project(points: readonly { x: number; y: number; h: number }[]): {
    points: { x: number; y: number }[];
    width: number;
    height: number;
  } {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.camera.updateMatrixWorld();
    const out: { x: number; y: number }[] = [];
    const v = new Vector3();
    for (const p of points) {
      v.set(p.x * MM, p.h * MM, -p.y * MM).project(this.camera);
      if (v.z > 1 || v.z < -1) continue;
      out.push({ x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height });
    }
    return { points: out, width, height };
  }

  /** Looks at the whole room from above one corner. */
  frameRoom(): void {
    if (!this.geometry) return;
    const view = frameRoomView(this.geometry, this.camera.fov, this.camera.aspect);
    this.controls.target.copy(view.target);
    this.camera.position.copy(view.position);
    this.camera.far = view.far;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  /** The current view as a PNG data URL. */
  snapshot(): string {
    this.renderer.render(this.stage.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  /**
   * The current view as a PNG at `scale` times its on-screen size (capped at 4096 px on the longer side). Renders
   * once at the higher resolution and restores the canvas in the same task, so nothing flickers.
   */
  exportImage(scale = 2): Promise<Blob> {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(exportPixelRatio(width, height, scale));
      this.renderer.setSize(width, height, false);
      // The picture of the design, not the editor: no selection or warning outlines.
      return this.stage.drawClean(() => {
        this.renderer.render(this.stage.scene, this.camera);
        return canvasToBlob(this.canvas, 'image/png');
      });
    } finally {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
      this.requestRender();
    }
  }

  /**
   * The design from the default corner view at {@link THUMBNAIL_SIZE}, whatever the user is looking at (WebP where
   * the browser can encode it, else PNG). Null before the room has loaded. The canvas is restored in the same task.
   */
  renderThumbnail(): Promise<Blob> | null {
    const geometry = this.geometry;
    if (!geometry) return null;
    const { width, height } = THUMBNAIL_SIZE;
    const camera = new PerspectiveCamera(50, width / height, 0.05, 200);
    frameCamera(camera, geometry);
    const cssWidth = Math.max(1, this.container.clientWidth);
    const cssHeight = Math.max(1, this.container.clientHeight);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.stage.showFrom(camera.position, true);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      return this.stage.drawClean(() => {
        this.renderer.render(this.stage.scene, camera);
        return canvasToBlob(this.canvas, 'image/webp', 0.85);
      });
    } finally {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(cssWidth, cssHeight, false);
      this.updateWallVisibility();
      this.requestRender();
    }
  }

  requestRender(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const seconds = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
      this.lastFrame = now;
      if (this.walk.update(seconds)) this.updateWallVisibility();
      this.renderer.render(this.stage.scene, this.camera);
      this.options.events.rendered?.();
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
    this.stage.dispose();
    this.assets.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  /** Outlines the selected wall (room or interior), or none. */
  setSelectedWall(wallId: string | null): void {
    this.selectedWall = wallId;
    this.stage.setSelectedWall(wallId);
  }

  /** Hides walls (room or interior) in 3D for this visit (ADR-132). */
  setHiddenWalls(ids: ReadonlySet<string>): void {
    this.stage.setHiddenWalls(ids);
  }

  /** In orbit view, hides the walls between the camera and the room so you can see in. */
  private updateWallVisibility(): void {
    this.stage.showFrom(this.camera.position, this.mode === 'orbit');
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
    if (this.lookOnly) return; // The orbit controls have it.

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

    const itemHit = this.itemHit(event);
    const itemId = itemHit?.id ?? null;
    if (!itemId && (this.roomEditing || this.selectedWall)) {
      const hit = this.stage.wallAt(this.raycaster);
      // With Build open any wall drags; otherwise only the selected one.
      const wall = hit && (this.roomEditing || hit.wallId === this.selectedWall) ? hit : null;
      if (wall?.interior) {
        this.controls.enabled = false;
        this.beginGesture(event, {
          kind: 'interior',
          itemId: null,
          start,
          plane: new Plane(new Vector3(0, 1, 0), -wall.point.y),
          wall: { id: wall.wallId, nx: 0, ny: 0, from: { x: wall.point.x / MM, y: -wall.point.z / MM } },
        });
        return;
      }
      const frame = wall && this.stage.geometry ? wallFrame(this.stage.geometry, wall.wallId) : undefined;
      if (wall && frame) {
        // Dragged across the floor's plane at the height the wall was grabbed, so the wall follows the pointer.
        const plane = new Plane(new Vector3(0, 1, 0), -wall.point.y);
        this.controls.enabled = false;
        this.beginGesture(event, {
          kind: 'wall',
          itemId: null,
          start,
          plane,
          wall: {
            id: wall.wallId,
            nx: frame.nx,
            ny: frame.ny,
            from: { x: wall.point.x / MM, y: -wall.point.z / MM },
          },
        });
        return;
      }
    }
    const picked = this.design?.items.find((i) => i.id === itemId);
    if (picked && !picked.locked) {
      const base = picked.position.elevationMm * MM;
      const height = itemHit ? dragPlaneHeight(this.raycaster.ray, itemHit.point.y, base) : base;
      const plane = new Plane(new Vector3(0, 1, 0), -height);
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
    if (buttonLost(event)) {
      this.activePointers.delete(event.pointerId);
      this.cancelGesture();
      return;
    }
    const dx = event.clientX - g.last.x;
    const dy = event.clientY - g.last.y;
    g.last.set(event.clientX, event.clientY);
    if (!g.moved && g.start.distanceTo(g.last) > tapSlop(event)) g.moved = true;
    if (!g.moved) return;

    if (g.kind === 'look') {
      this.walk.look(dx, dy);
    } else if (g.kind === 'wall' && g.wall) {
      const p = this.planPointOnPlane(event, g.plane);
      if (p) {
        const offset =
          Math.round(((p.x - g.wall.from.x) * g.wall.nx + (p.y - g.wall.from.y) * g.wall.ny) / 10) * 10;
        g.lastOffset = offset;
        this.options.events.wall?.(g.wall.id, offset, 'move');
      }
    } else if (g.kind === 'interior' && g.wall) {
      const p = this.planPointOnPlane(event, g.plane);
      if (p) {
        const move = {
          x: Math.round((p.x - g.wall.from.x) / 10) * 10,
          y: Math.round((p.y - g.wall.from.y) / 10) * 10,
        };
        g.lastMove = move;
        this.options.events.interiorWall?.(g.wall.id, move.x, move.y, 'move');
      }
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
      if (p) {
        g.lastMove = { x: p.x + g.offset.x, y: p.y + g.offset.y };
        this.options.events.drag(g.itemId, g.lastMove, 'move');
      }
    }
    // Asked for here, after the edit has queued the editor's own update for this frame, it is drawn in the same frame
    // rather than the next.
    if (!this.controls.enabled) this.requestRender();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    if (event.type === 'pointercancel') {
      this.cancelGesture();
      return;
    }
    this.gesture = null;
    this.controls.enabled = this.mode === 'orbit';
    if (g.kind === 'interior' && g.wall) {
      const m = g.lastMove;
      if (g.moved && m) this.options.events.interiorWall?.(g.wall.id, m.x, m.y, 'end');
      else this.tapStructure(event);
    } else if (g.kind === 'wall' && g.wall) {
      if (g.moved) this.options.events.wall?.(g.wall.id, g.lastOffset ?? 0, 'end');
      else this.tapStructure(event);
    } else if (!g.moved && !g.itemId && g.kind === 'pending') {
      this.tapStructure(event);
    } else if (!g.moved) {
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

  /**
   * A tap off the furniture: a door or window selects it, a wall selects it, the floor selects the room, anything
   * else clears the selection.
   */
  private tapStructure(event: PointerEvent): void {
    const events = this.options.events;
    this.pointerRay(event.clientX, event.clientY);
    const opening = events.openingSelect ? this.stage.openingAt(this.raycaster) : null;
    const wall = this.stage.wallAt(this.raycaster);
    if (opening && events.openingSelect) events.openingSelect(opening);
    else if (wall && events.wallSelect) events.wallSelect(wall.wallId);
    else if (events.roomSelect && this.stage.floorAt(this.raycaster)) events.roomSelect();
    else events.select(null);
  }

  private hasFocusWithin(target: EventTarget | null): boolean {
    return target instanceof Node && this.container.contains(target);
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.mode !== 'walk' || isTyping(event.target)) return;
    // Letter keys (WASD) walk only while the 3D view has focus (WCAG 2.1.4); arrows work anywhere on the page.
    // Releases always count, so a key can't stick if focus moves while it is held.
    if (event.type === 'keydown' && /^Key[A-Z]$/.test(event.code) && !this.hasFocusWithin(event.target))
      return;
    if (this.walk.key(event.code, event.type === 'keydown')) {
      event.preventDefault();
      this.requestRender();
    }
  };

  private beginGesture(
    event: PointerEvent,
    init: Partial<Pick<Gesture, 'plane' | 'offset' | 'angleOffset' | 'wall'>> &
      Pick<Gesture, 'kind' | 'itemId' | 'start'>,
  ): void {
    // Orbiting is OrbitControls' drag, which captures its own.
    if (!this.controls.enabled) capturePointer(this.canvas, event.pointerId);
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
    if (g?.kind === 'wall' && g.wall && g.moved)
      this.options.events.wall?.(g.wall.id, g.lastOffset ?? 0, 'end');
    if (g?.kind === 'interior' && g.wall && g.moved && g.lastMove)
      this.options.events.interiorWall?.(g.wall.id, g.lastMove.x, g.lastMove.y, 'end');
    if (g?.moved && g.itemId) {
      const item = this.design?.items.find((i) => i.id === g.itemId);
      if (g.kind === 'drag' && g.lastMove) this.options.events.drag(g.itemId, g.lastMove, 'end');
      if (item && g.kind === 'rotate') this.options.events.rotate(g.itemId, item.rotationDeg, 'end', false);
    }
  }

  private itemAt(event: PointerEvent): string | null {
    return this.itemHit(event)?.id ?? null;
  }

  /** The item under the pointer, and the spot on it. */
  private itemHit(event: PointerEvent): { id: string; point: Vector3 } | null {
    const hit = this.hit(event, (o) => o instanceof Mesh && o.name !== FURNITURE_PART.rotateHandle);
    const id = hit ? FurnitureLayer.itemIdOf(hit.object) : null;
    return hit && id ? { id, point: hit.point } : null;
  }

  private hit(event: PointerEvent, accept: (object: Object3D) => boolean) {
    this.pointerRay(event.clientX, event.clientY);
    return (
      this.raycaster
        .intersectObject(this.stage.furnitureGroup, true)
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
      this.stage.polygon.length < 3 ||
      insideRoom(footprint({ x: x / MM, y: -z / MM }, 0, 400, 400), this.stage.polygon)
    );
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
