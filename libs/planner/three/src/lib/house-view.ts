import type { SceneDocument } from '@spacecraft/shared/models';
import {
  type Point,
  rotatePoint,
  stepTo,
  toHouse,
  wallFrame,
  GARDEN,
  type Ground,
  type GardenKind,
  type HouseGarden,
  type HouseRoom,
} from '@spacecraft/planner/engine';
import {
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
import { FURNITURE_PART, type FurnitureLookup } from './furniture';
import type { HouseModel } from './house-builder';
import {
  DEFAULT_HOUSE_VIEW,
  type HouseOutline,
  type HousePick,
  HouseStage,
  type HouseViewState,
} from './house-stage';
import type { LightingMode } from './lighting';
import { MM } from './room-builder';
import {
  buttonLost,
  canvasToBlob,
  capturePointer,
  createRenderer,
  dragPlaneHeight,
  exportPixelRatio,
  FRAME_DIRECTION,
  tapSlop,
} from './view-helpers';
import { WalkControls } from './walkthrough';
import { type CameraMode, type GesturePhase, THUMBNAIL_SIZE } from './planner-view';

/** What was tapped, without where. Garden items are items in the engine's `GARDEN` room; the bare ground selects nothing. */
export type HouseSelection =
  | { readonly kind: 'item'; readonly roomId: string; readonly itemId: string }
  | { readonly kind: 'opening'; readonly roomId: string; readonly openingId: string }
  | { readonly kind: 'wall'; readonly roomId: string; readonly wallId: string; readonly interior: boolean }
  | { readonly kind: 'room'; readonly roomId: string }
  | { readonly kind: 'stair'; readonly stairId: string }
  | { readonly kind: 'roof'; readonly roofId: string }
  | { readonly kind: 'garden'; readonly gardenKind: GardenKind; readonly id: string };

export interface HouseViewEvents {
  /** Something was tapped (null: empty space). */
  select(selection: HouseSelection | null): void;
  /**
   * An unlocked item is being dragged; `centre` is where its footprint centre would be in the house (mm). A garden
   * item (the engine's `GARDEN` room) is dragged over the ground.
   */
  drag(roomId: string, itemId: string, centre: Point, phase: GesturePhase): void;
  /** Its rotate handle is being dragged; `rotationDeg` is in the house's frame (the room's turn added), unsnapped. */
  rotate(roomId: string, itemId: string, rotationDeg: number, phase: GesturePhase, free: boolean): void;
  /** The selected room is being dragged `dx`, `dy` mm across the house from where it was. */
  room?(roomId: string, dx: number, dy: number, phase: GesturePhase): void;
  /** A wall of the selected room is being dragged `offsetMm` out of it (negative: in), as in the room planner. */
  wall?(roomId: string, wallId: string, offsetMm: number, phase: GesturePhase): void;
  /** A stair is being dragged; `x`, `y` is where its middle would be in the house (mm). */
  stair?(stairId: string, x: number, y: number, phase: GesturePhase): void;
  /** The walkthrough climbed or came down to another floor. */
  level?(level: number): void;
  modelsPending?(count: number): void;
  /** A frame was drawn: anything placed over the view should follow. */
  rendered?(): void;
  /** The user moved the orbit camera (not {@link HouseView.setCameraPose}): a compare view keeps another in step. */
  camera?(pose: CameraPose): void;
}

/** Where the orbit camera is and what it looks at, in scene metres. */
export interface CameraPose {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface HouseViewOptions {
  readonly events: HouseViewEvents;
  readonly assetBase?: string;
  readonly lowPower?: boolean;
}

interface Gesture {
  readonly pointerId: number;
  readonly start: Vector2;
  readonly last: Vector2;
  kind: 'pending' | 'drag' | 'rotate' | 'look' | 'room' | 'wall' | 'stair';
  readonly target: { roomId: string; id: string } | null;
  readonly plane: Plane;
  /** Item drag: pointer-to-centre offset (house mm). Room and wall drags: where the pointer started (house mm). */
  readonly offset: Point;
  readonly angleOffset: number;
  /** Wall drag: the wall's outward normal in the house. */
  readonly normal: Point;
  /** Item drag: how far above the ground it was grabbed (mm), to follow a slope outdoors. */
  readonly above: number;
  moved: boolean;
  /** The last step sent: an item's centre, or how far a room or wall has moved. */
  last2?: { x: number; y: number };
}

/**
 * The house editor's 3D view (PLAN section 20.1): the house with the open version's designs, seen in orbit (floors up
 * to the edited one, walls cut away or low) or walked through across rooms, doors and stairs. Pointer input becomes
 * house-level events (select, move an item into another room, drag the selected room or one of its walls) for the
 * editor's store, which owns the house document and calls {@link setHouse} and {@link setScenes} back. Renders on
 * demand, and every frame only while walking.
 */
export class HouseView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(55, 1, 0.05, 400);
  private readonly controls: OrbitControls;
  private readonly walk: WalkControls;
  private readonly assets: AssetCache;
  private readonly stage: HouseStage;
  private readonly raycaster = new Raycaster();
  private readonly resize: ResizeObserver;
  private mode: CameraMode = 'orbit';
  private view: HouseViewState = DEFAULT_HOUSE_VIEW;
  private scenes: ReadonlyMap<string, SceneDocument> = new Map();
  private garden: HouseGarden | null = null;
  private selection: HouseSelection | null = null;
  private gesture: Gesture | null = null;
  private shown = false;
  /** Where the walker stands, and the ground under it (house mm). */
  private standing: { p: Point; ground: Ground } | null = null;
  private candidate: { x: number; z: number; ground: Ground } | null = null;
  private readonly activePointers = new Set<number>();
  private frame = 0;
  private lastFrame = 0;
  private disposed = false;
  /** Set while {@link setCameraPose} moves the camera, so the change isn't reported back. */
  private posing = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: HouseViewOptions,
  ) {
    this.renderer = createRenderer(!!options.lowPower);
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);
    this.assets = new AssetCache(this.renderer, options.assetBase ?? '/planner/');
    this.stage = new HouseStage({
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
      this.updateWalls();
      this.requestRender();
      if (!this.posing && this.mode === 'orbit') this.options.events.camera?.(this.cameraPose());
    });
    this.walk = new WalkControls(
      this.camera,
      (x, z) => this.canStandAt(x, z),
      () => this.requestRender(),
      (x, z) => this.groundAt(x, z),
    );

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

  /** Builds the house; `wallTextureUrls` maps room ids to their walls' signed photo-texture URLs. */
  async setHouse(
    model: HouseModel,
    wallTextureUrls: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(),
  ): Promise<void> {
    if (!(await this.stage.setHouse(model, wallTextureUrls)) || this.disposed) return;
    const first = !this.shown;
    this.shown = true;
    if (first) this.enterMode();
    this.updateWalls();
    this.requestRender();
  }

  /** Shows the open version's designs. Cheap to call on every edit. */
  setScenes(
    scenes: ReadonlyMap<string, SceneDocument>,
    lookup: FurnitureLookup,
    selectedItem: { roomId: string; itemId: string } | null,
    warned: ReadonlySet<string> = new Set(),
  ): void {
    this.scenes = scenes;
    this.stage.setScenes(scenes, lookup, selectedItem, warned);
  }

  /** Shows the open version's garden on the plot (null: none). Cheap to call on every edit. */
  setGarden(garden: HouseGarden | null): void {
    this.garden = garden;
    this.stage.setGarden(garden);
  }

  setLighting(mode: LightingMode): void {
    this.stage.setLighting(mode);
  }

  /** The edited floor and how much of the house shows around it. Reframes when the floor changes. */
  setViewState(view: HouseViewState): void {
    const floorChanged = view.level !== this.view.level;
    this.view = view;
    this.stage.setView(view);
    if (floorChanged && this.mode === 'orbit' && this.shown) this.frameHouse();
    this.updateWalls();
    this.requestRender();
  }

  /** What is selected: rooms, walls, stairs and roofs are outlined, and the selected room and walls drag. */
  setSelection(selection: HouseSelection | null): void {
    this.selection = selection;
    const outline: HouseOutline | null =
      selection?.kind === 'room'
        ? { kind: 'room', roomId: selection.roomId }
        : selection?.kind === 'wall'
          ? { kind: 'wall', roomId: selection.roomId, wallId: selection.wallId }
          : selection?.kind === 'opening'
            ? { kind: 'opening', roomId: selection.roomId, openingId: selection.openingId }
            : selection?.kind === 'stair'
              ? { kind: 'stair', stairId: selection.stairId }
              : selection?.kind === 'roof'
                ? { kind: 'roof', roofId: selection.roofId }
                : null;
    this.stage.setOutline(outline);
  }

  setCameraMode(mode: CameraMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.cancelGesture();
    if (!this.shown) return;
    this.enterMode();
    this.updateWalls();
    this.requestRender();
  }

  get cameraMode(): CameraMode {
    return this.mode;
  }

  cameraPose(): CameraPose {
    const p = this.camera.position;
    const t = this.controls.target;
    return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z] };
  }

  /** Puts the orbit camera where another view's is (compare); not reported through the `camera` event. */
  setCameraPose(pose: CameraPose): void {
    if (this.mode !== 'orbit') return;
    this.posing = true;
    try {
      this.camera.position.set(...pose.position);
      this.controls.target.set(...pose.target);
      this.controls.update();
    } finally {
      this.posing = false;
    }
    this.updateWalls();
    this.requestRender();
  }

  setJoystick(x: number, y: number): void {
    this.walk.setJoystick(x, y);
    this.requestRender();
  }

  /** The point on the edited floor under a screen position, in house mm (for dropping items and new rooms). */
  planPointAt(clientX: number, clientY: number, elevationMm = 0): Point | null {
    const base = this.stage.elevation(this.view.level) + elevationMm;
    const hit = this.hitPlane(clientX, clientY, new Plane(new Vector3(0, 1, 0), -base * MM));
    return hit ? { x: Math.round(hit.x / MM), y: Math.round(-hit.z / MM) } : null;
  }

  /** House points (mm, `h` above the edited floor) in CSS pixels, as the camera sees them now (the action ring). */
  project(points: readonly { x: number; y: number; h: number }[]): {
    points: { x: number; y: number }[];
    width: number;
    height: number;
  } {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    const base = this.stage.elevation(this.view.level);
    this.camera.updateMatrixWorld();
    const out: { x: number; y: number }[] = [];
    const v = new Vector3();
    for (const p of points) {
      v.set(p.x * MM, (base + p.h) * MM, -p.y * MM).project(this.camera);
      if (v.z > 1 || v.z < -1) continue;
      out.push({ x: ((v.x + 1) / 2) * width, y: ((1 - v.y) / 2) * height });
    }
    return { points: out, width, height };
  }

  /** Looks at the edited floor from above one corner. */
  frameHouse(): void {
    const { target, position, far } = this.framing(this.camera, this.stage.bounds(this.view.level));
    this.controls.target.copy(target);
    this.camera.position.copy(position);
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  /** The current view as a PNG at `scale` times its size (capped), without selection outlines. */
  exportImage(scale = 2): Promise<Blob> {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(exportPixelRatio(width, height, scale));
      this.renderer.setSize(width, height, false);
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

  /** The whole house from outside, every floor and roof, at {@link THUMBNAIL_SIZE}: the version's thumbnail. */
  renderThumbnail(): Promise<Blob> | null {
    if (!this.shown) return null;
    const { width, height } = THUMBNAIL_SIZE;
    const camera = new PerspectiveCamera(50, width / height, 0.05, 400);
    this.stage.showWholeHouse();
    const view = this.framing(camera, this.stage.bounds());
    camera.position.copy(view.position);
    camera.far = view.far;
    camera.lookAt(view.target);
    camera.updateProjectionMatrix();
    const cssWidth = Math.max(1, this.container.clientWidth);
    const cssHeight = Math.max(1, this.container.clientHeight);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      return this.stage.drawClean(() => {
        this.renderer.render(this.stage.scene, camera);
        return canvasToBlob(this.canvas, 'image/webp', 0.85);
      });
    } finally {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(cssWidth, cssHeight, false);
      this.stage.setView(this.view);
      this.updateWalls();
      this.requestRender();
    }
  }

  requestRender(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      const seconds = this.lastFrame ? (now - this.lastFrame) / 1000 : 0;
      this.lastFrame = now;
      if (this.walk.update(seconds)) this.updateWalls();
      this.renderer.render(this.stage.scene, this.camera);
      this.options.events.rendered?.();
      if (this.walk.moving) this.requestRender();
      else this.lastFrame = 0;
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

  // ---- Modes ----

  private enterMode(): void {
    this.controls.enabled = this.mode === 'orbit';
    this.walk.setEnabled(this.mode === 'walk');
    if (this.mode === 'walk') this.placeWalker();
    else this.frameHouse();
  }

  /** Starts the walkthrough in the selected room, or the biggest room on the edited floor, looking along it. */
  private placeWalker(): void {
    const model = this.stage.house;
    const map = this.stage.walk;
    if (!model || !map) return;
    const onFloor = model.rooms.filter((r) => r.floorLevel === this.view.level);
    const selected = this.selection && 'roomId' in this.selection ? this.selection.roomId : null;
    const room =
      onFloor.find((r) => r.id === selected) ??
      [...onFloor].sort((a, b) => area(b) - area(a))[0] ??
      model.rooms[0];
    if (!room) return;
    // Looking down the room's longer side, so the room is in view (from the middle of a 4 m x 3 m room, facing north
    // put a bare wall 1.5 m away across the whole screen).
    const corners = room.geometry.corners.map((c) => toHouse(room, c));
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const centre = centreOf(room);
    const alongX = maxX - minX >= maxY - minY;
    const yaw = alongX ? -Math.PI / 2 : 0; // East, or north.
    // Spots across the room, each looking four ways: the one with the longest run of plain floor ahead wins, so a
    // stair, its opening or a railing isn't the first thing seen (a stair's opening can cross the whole room). Ties go
    // to the spot met first (west, then south), and at one spot to looking down the longer side.
    const spots: [Point, number][] = [];
    const step = 400;
    for (let x = minX + step / 2; x < maxX; x += step) {
      for (let y = minY + step / 2; y < maxY; y += step) {
        for (const facing of [yaw, yaw + Math.PI, yaw + Math.PI / 2, yaw - Math.PI / 2])
          spots.push([{ x, y }, facing]);
      }
    }
    const base = this.stage.elevation(room.floorLevel);
    const plainFloor = (p: Point, from: Point): boolean => {
      const ground = stepTo(map, from, p, base);
      // On the floor itself: not on a stair, nor over the opening a stair comes up through.
      return !!ground && ground.level === room.floorLevel && ground.heightMm === base;
    };
    let best: { p: Point; facing: number; clear: number } | null = null;
    for (const [p, facing] of spots) {
      if (!plainFloor(p, p)) continue;
      // Forward at yaw 0 is north (+y); at -pi/2 east (+x).
      const dir = { x: -Math.sin(facing), y: Math.cos(facing) };
      let clear = 0;
      let at = p;
      while (clear < 6000) {
        const next = { x: at.x + dir.x * 200, y: at.y + dir.y * 200 };
        if (!plainFloor(next, at)) break;
        at = next;
        clear += 200;
      }
      if (!best || clear > best.clear) best = { p, facing, clear };
    }
    if (best) {
      this.standing = { p: best.p, ground: { level: room.floorLevel, heightMm: base } };
      this.candidate = null;
      this.walk.place(best.p.x * MM, -best.p.y * MM, best.facing, -0.15);
      return;
    }
    this.standing = { p: centre, ground: { level: room.floorLevel, heightMm: base } };
    this.walk.place(centre.x * MM, -centre.y * MM, yaw, -0.15);
  }

  private canStandAt(x: number, z: number): boolean {
    const map = this.stage.walk;
    const standing = this.standing;
    if (!map || !standing) return true;
    const p = { x: x / MM, y: -z / MM };
    const ground = stepTo(map, standing.p, p, standing.ground.heightMm);
    this.candidate = ground ? { x, z, ground } : null;
    return !!ground;
  }

  /** The ground at the spot {@link canStandAt} last accepted, which is where the walker moves. */
  private groundAt(x: number, z: number): number {
    const c = this.candidate;
    if (c && c.x === x && c.z === z) {
      const before = this.standing?.ground.level;
      this.standing = { p: { x: x / MM, y: -z / MM }, ground: c.ground };
      if (before !== undefined && before !== c.ground.level) this.options.events.level?.(c.ground.level);
      return c.ground.heightMm * MM;
    }
    return (this.standing?.ground.heightMm ?? 0) * MM;
  }

  private updateWalls(): void {
    this.stage.showFrom(this.camera.position, this.mode === 'orbit');
  }

  private framing(camera: PerspectiveCamera, box: ReturnType<HouseStage['bounds']>) {
    const centre = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
    const vertical = (camera.fov * Math.PI) / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * camera.aspect);
    const distance = (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.02;
    const target = centre.clone().setY(box.min.y + size.y * 0.3);
    return {
      target,
      position: target.clone().addScaledVector(FRAME_DIRECTION, distance),
      far: Math.max(80, distance * 20),
    };
  }

  // ---- Pointer input ----

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.activePointers.add(event.pointerId);
    if (this.activePointers.size > 1) {
      this.cancelGesture();
      return;
    }
    const start = new Vector2(event.clientX, event.clientY);
    if (this.mode === 'walk') {
      this.beginGesture(event, { kind: 'look', target: null, start });
      return;
    }

    this.pointerRay(event.clientX, event.clientY);
    const furniture = this.stage.furnitureGroups;
    const handle = this.raycaster
      .intersectObjects(furniture, true)
      .find((h) => h.object.name === FURNITURE_PART.rotateHandle && visibleChain(h.object));
    if (handle) {
      const roomId = this.stage.roomOfItem(handle.object);
      const itemId = handle.object.userData['rotateItemId'] as string | undefined;
      const found = roomId && itemId ? this.itemInHouse(roomId, itemId) : null;
      if (found && roomId && itemId) {
        const plane = this.itemPlane(found);
        const p = this.planPointOnPlane(event, plane) ?? found.centre;
        const angle = (Math.atan2(p.y - found.centre.y, p.x - found.centre.x) * 180) / Math.PI;
        this.controls.enabled = false;
        this.beginGesture(event, {
          kind: 'rotate',
          target: { roomId, id: itemId },
          start,
          plane,
          angleOffset: angle - found.item.rotationDeg,
        });
        return;
      }
    }

    const pick = this.stage.pick(this.raycaster);
    if (pick?.kind === 'item') {
      const found = this.itemInHouse(pick.roomId, pick.itemId);
      if (found && !found.item.locked) {
        const base = this.itemPlane(found);
        const plane = new Plane(
          new Vector3(0, 1, 0),
          -dragPlaneHeight(this.raycaster.ray, pick.point.y, -base.constant),
        );
        const p = this.planPointOnPlane(event, plane);
        this.controls.enabled = false;
        this.beginGesture(event, {
          kind: 'pending',
          target: { roomId: pick.roomId, id: pick.itemId },
          start,
          plane,
          offset: p ? { x: found.centre.x - p.x, y: found.centre.y - p.y } : { x: 0, y: 0 },
          above: -plane.constant / MM - this.stage.groundHeight(found.centre),
        });
        return;
      }
    }
    const stair =
      pick?.kind === 'stair' && this.options.events.stair
        ? this.stage.house?.layout.stairs.find((s) => s.id === pick.stairId)
        : undefined;
    if (stair && pick?.kind === 'stair') {
      const plane = new Plane(new Vector3(0, 1, 0), -pick.point.y);
      const p = this.planPointOnPlane(event, plane) ?? { x: stair.x, y: stair.y };
      this.controls.enabled = false;
      this.beginGesture(event, {
        kind: 'stair',
        target: { roomId: '', id: stair.id },
        start,
        plane,
        offset: { x: stair.x - p.x, y: stair.y - p.y },
      });
      return;
    }
    const sel = this.selection;
    if (
      pick?.kind === 'room' &&
      sel?.kind === 'room' &&
      sel.roomId === pick.roomId &&
      this.options.events.room
    ) {
      const plane = this.floorPlane(0);
      this.controls.enabled = false;
      this.beginGesture(event, {
        kind: 'room',
        target: { roomId: pick.roomId, id: pick.roomId },
        start,
        plane,
        offset: this.planPointOnPlane(event, plane) ?? { x: 0, y: 0 },
      });
      return;
    }
    if (
      pick?.kind === 'wall' &&
      !pick.interior &&
      sel?.kind === 'wall' &&
      sel.roomId === pick.roomId &&
      sel.wallId === pick.wallId &&
      this.options.events.wall
    ) {
      const room = this.stage.house?.rooms.find((r) => r.id === pick.roomId);
      const frame = room ? wallFrame(room.geometry, pick.wallId) : undefined;
      if (room && frame) {
        const plane = new Plane(new Vector3(0, 1, 0), -pick.point.y);
        this.controls.enabled = false;
        this.beginGesture(event, {
          kind: 'wall',
          target: { roomId: room.id, id: pick.wallId },
          start,
          plane,
          offset: { x: pick.point.x / MM, y: -pick.point.z / MM },
          normal: rotatePoint({ x: frame.nx, y: frame.ny }, room.rotationDeg),
        });
        return;
      }
    }
    this.beginGesture(event, { kind: 'pending', target: null, start });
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
    const events = this.options.events;

    if (g.kind === 'look') {
      this.walk.look(dx, dy);
    } else if (g.kind === 'rotate' && g.target) {
      const found = this.itemInHouse(g.target.roomId, g.target.id);
      const p = this.planPointOnPlane(event, g.plane);
      if (found && p) {
        const angle = (Math.atan2(p.y - found.centre.y, p.x - found.centre.x) * 180) / Math.PI;
        events.rotate(g.target.roomId, g.target.id, angle - g.angleOffset, 'move', event.shiftKey);
      }
    } else if (g.kind === 'room' && g.target) {
      const p = this.planPointOnPlane(event, g.plane);
      if (p) {
        g.last2 = { x: round10(p.x - g.offset.x), y: round10(p.y - g.offset.y) };
        events.room?.(g.target.roomId, g.last2.x, g.last2.y, 'move');
      }
    } else if (g.kind === 'stair' && g.target) {
      const p = this.planPointOnPlane(event, g.plane);
      if (p) {
        g.last2 = { x: round10(p.x + g.offset.x), y: round10(p.y + g.offset.y) };
        events.stair?.(g.target.id, g.last2.x, g.last2.y, 'move');
      }
    } else if (g.kind === 'wall' && g.target) {
      const p = this.planPointOnPlane(event, g.plane);
      if (p) {
        const offset = round10((p.x - g.offset.x) * g.normal.x + (p.y - g.offset.y) * g.normal.y);
        g.last2 = { x: offset, y: 0 };
        events.wall?.(g.target.roomId, g.target.id, offset, 'move');
      }
    } else if (g.target && !this.controls.enabled) {
      g.kind = 'drag';
      const centre = this.draggedCentre(event, g);
      if (centre) {
        g.last2 = centre;
        events.drag(g.target.roomId, g.target.id, centre, 'move');
      }
    }
    // Asked for here, after the edit has queued the editor's own update for this frame, it is drawn in the same frame
    // rather than the next.
    if (g.target) this.requestRender();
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
    const events = this.options.events;
    if (!g.moved) {
      if (g.kind !== 'look') this.tap(event);
      return;
    }
    if (g.kind === 'drag' && g.target) {
      const centre = this.draggedCentre(event, g) ?? g.last2;
      if (centre) events.drag(g.target.roomId, g.target.id, centre, 'end');
    } else if (g.kind === 'rotate' && g.target) {
      const found = this.itemInHouse(g.target.roomId, g.target.id);
      if (found) events.rotate(g.target.roomId, g.target.id, found.item.rotationDeg, 'end', event.shiftKey);
    } else if (g.kind === 'room' && g.target) {
      events.room?.(g.target.roomId, g.last2?.x ?? 0, g.last2?.y ?? 0, 'end');
    } else if (g.kind === 'stair' && g.target) {
      if (g.last2) events.stair?.(g.target.id, g.last2.x, g.last2.y, 'end');
    } else if (g.kind === 'wall' && g.target) {
      events.wall?.(g.target.roomId, g.target.id, g.last2?.x ?? 0, 'end');
    }
  };

  /** A tap: the nearest thing under the pointer is selected, or nothing. */
  private tap(event: PointerEvent): void {
    this.pointerRay(event.clientX, event.clientY);
    const pick = this.stage.pick(this.raycaster);
    this.options.events.select(pick ? withoutPoint(pick) : null);
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (this.mode !== 'walk' || isTyping(event.target)) return;
    if (
      event.type === 'keydown' &&
      /^Key[A-Z]$/.test(event.code) &&
      !(event.target instanceof Node && this.container.contains(event.target))
    )
      return;
    if (this.walk.key(event.code, event.type === 'keydown')) {
      event.preventDefault();
      this.requestRender();
    }
  };

  private beginGesture(
    event: PointerEvent,
    init: Partial<Pick<Gesture, 'plane' | 'offset' | 'angleOffset' | 'normal' | 'above'>> &
      Pick<Gesture, 'kind' | 'target' | 'start'>,
  ): void {
    // Orbiting is OrbitControls' drag, which captures its own.
    if (init.target || init.kind === 'look') capturePointer(this.canvas, event.pointerId);
    this.gesture = {
      pointerId: event.pointerId,
      last: init.start.clone(),
      moved: false,
      plane: new Plane(new Vector3(0, 1, 0), 0),
      offset: { x: 0, y: 0 },
      angleOffset: 0,
      normal: { x: 0, y: 0 },
      above: 0,
      ...init,
    };
  }

  private cancelGesture(): void {
    const g = this.gesture;
    this.gesture = null;
    this.controls.enabled = this.mode === 'orbit';
    if (!g?.moved || !g.target) return;
    const events = this.options.events;
    const found = g.kind === 'rotate' ? this.itemInHouse(g.target.roomId, g.target.id) : null;
    // From the last step, not from the item: it may be in another room, under another id, by now.
    if (g.kind === 'drag' && g.last2) events.drag(g.target.roomId, g.target.id, g.last2, 'end');
    if (g.kind === 'rotate' && found)
      events.rotate(g.target.roomId, g.target.id, found.item.rotationDeg, 'end', false);
    if (g.kind === 'room') events.room?.(g.target.roomId, 0, 0, 'end');
    if (g.kind === 'stair' && g.last2) events.stair?.(g.target.id, g.last2.x, g.last2.y, 'end');
    if (g.kind === 'wall') events.wall?.(g.target.roomId, g.target.id, 0, 'end');
  }

  /** An item and where its footprint centre is in the house, with its rotation in the house's frame. */
  private itemInHouse(roomId: string, itemId: string) {
    if (roomId === GARDEN) {
      const item = this.garden?.items.find((i) => i.id === itemId);
      return item ? { room: null, item, centre: { x: item.position.x, y: item.position.y } } : null;
    }
    const room = this.stage.house?.rooms.find((r) => r.id === roomId);
    const item = this.scenes.get(roomId)?.items.find((i) => i.id === itemId);
    if (!room || !item) return null;
    return {
      room,
      item: { ...item, rotationDeg: item.rotationDeg + room.rotationDeg },
      centre: toHouse(room, { x: item.position.x, y: item.position.y }),
    };
  }

  /**
   * Where a dragged item's centre goes, keeping the grabbed spot under the pointer. Outdoors the item rides up and down
   * with the ground, so the height it is dragged at follows the ground where it stands.
   */
  private draggedCentre(event: PointerEvent, g: Gesture): Point | null {
    const at = (plane: Plane): Point | null => {
      const p = this.planPointOnPlane(event, plane);
      return p ? { x: p.x + g.offset.x, y: p.y + g.offset.y } : null;
    };
    let centre = at(g.plane);
    if (g.target?.roomId !== GARDEN) return centre;
    for (let i = 0; centre && i < 4; i++) {
      const height = this.stage.groundHeight(centre) + g.above;
      if (Math.abs(height * MM + g.plane.constant) < 1e-6) break;
      const next = at(new Plane(new Vector3(0, 1, 0), -height * MM));
      if (!next) break;
      const settled = Math.hypot(next.x - centre.x, next.y - centre.y) < 1;
      centre = next;
      if (settled) break;
    }
    return centre;
  }

  /** The plane an item is turned on, and dragged on when seen from too low to use the grabbed spot's height: at its elevation above its floor, or above the ground under it outdoors. */
  private itemPlane(found: {
    room: HouseRoom | null;
    item: { position: { elevationMm: number } };
    centre: Point;
  }) {
    if (found.room) return this.floorPlane(found.item.position.elevationMm);
    const base = this.stage.groundHeight(found.centre) + found.item.position.elevationMm;
    return new Plane(new Vector3(0, 1, 0), -base * MM);
  }

  /** A horizontal plane `elevationMm` above the edited floor. */
  private floorPlane(elevationMm: number): Plane {
    return new Plane(new Vector3(0, 1, 0), -(this.stage.elevation(this.view.level) + elevationMm) * MM);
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

  private fit(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }
}

function withoutPoint(pick: HousePick): HouseSelection | null {
  switch (pick.kind) {
    case 'item':
      return { kind: 'item', roomId: pick.roomId, itemId: pick.itemId };
    case 'opening':
      return { kind: 'opening', roomId: pick.roomId, openingId: pick.openingId };
    case 'wall':
      return { kind: 'wall', roomId: pick.roomId, wallId: pick.wallId, interior: pick.interior };
    case 'room':
      return { kind: 'room', roomId: pick.roomId };
    case 'stair':
      return { kind: 'stair', stairId: pick.stairId };
    case 'roof':
      return { kind: 'roof', roofId: pick.roofId };
    case 'garden':
      return { kind: 'garden', gardenKind: pick.owner.kind, id: pick.owner.id };
    case 'ground':
      return null;
  }
}

function centreOf(room: HouseRoom): Point {
  const xs = room.geometry.corners.map((c) => c.x);
  const ys = room.geometry.corners.map((c) => c.y);
  return toHouse(room, {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  });
}

function area(room: HouseRoom): number {
  const c = room.geometry.corners;
  return Math.abs(
    c.reduce((s, p, i) => s + p.x * c[(i + 1) % c.length].y - c[(i + 1) % c.length].x * p.y, 0) / 2,
  );
}

const round10 = (v: number): number => Math.round(v / 10) * 10;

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
