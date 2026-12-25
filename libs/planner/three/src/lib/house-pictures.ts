import type { SceneDocument } from '@spacecraft/shared/models';
import {
  frontDirection,
  type HouseDocument,
  type Point,
  roomViewpoint,
  toHouse,
} from '@spacecraft/planner/engine';
import { type Box3, PerspectiveCamera, Vector3, type WebGLRenderer } from 'three';
import { AssetCache } from './assets';
import type { FurnitureLookup } from './furniture';
import { HouseStage } from './house-stage';
import { MM } from './room-builder';
import { canvasToBlob, createRenderer } from './view-helpers';

/** One picture of a house for an export (PLAN section 27). */
export type PictureView =
  /** The whole house from outside: its front, or the opposite corner. */
  | { readonly kind: 'outside'; readonly from: 'front' | 'back' }
  /** One floor from above, with the walls nearest the camera taken away and nothing over it. */
  | { readonly kind: 'floor'; readonly level: number }
  /** Standing in a room. */
  | { readonly kind: 'room'; readonly roomId: string };

export interface HousePicturesOptions {
  readonly house: HouseDocument;
  readonly lookup: FurnitureLookup;
  readonly wallTextureUrls: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Tests draw without WebGL. */
  readonly renderer?: WebGLRenderer;
}

/** Models and textures that haven't come by now are drawn without: a label box, plain paint. */
const LOAD_LIMIT_MS = 40_000;
const EYE_MM = 1550;
const LOOK_MM = 950;

/**
 * Takes the pictures of an export on a canvas of its own, so the editor's view, camera and selection stay as they are
 * while it works. Load it once, take as many as needed, then {@link dispose} of it (a page may only have a few WebGL
 * contexts).
 */
export class HousePictures {
  private readonly renderer: WebGLRenderer;
  private readonly assets: AssetCache;
  private readonly stage: HouseStage;

  constructor(private readonly options: HousePicturesOptions) {
    this.renderer = options.renderer ?? createRenderer(false);
    this.renderer.setPixelRatio(1);
    this.assets = new AssetCache(this.renderer);
    this.stage = new HouseStage({
      renderer: this.renderer,
      assets: this.assets,
      shadowMapSize: 2048,
      requestRender: () => undefined,
    });
  }

  async load(): Promise<void> {
    const { house, lookup, wallTextureUrls } = this.options;
    await this.stage.setHouse(
      { rooms: house.rooms, layout: house.layout, finishes: house.finishes },
      wallTextureUrls,
    );
    this.stage.setGarden(house.layout.plot ? house.garden : null);
    this.stage.setScenes(new Map<string, SceneDocument>(Object.entries(house.scenes)), lookup);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.assets.settled(),
      new Promise((resolve) => (timer = setTimeout(resolve, LOAD_LIMIT_MS))),
    ]);
    clearTimeout(timer);
  }

  take(view: PictureView, width: number, height: number, type: string, quality?: number): Promise<Blob> {
    this.renderer.setSize(width, height, false);
    const camera =
      view.kind === 'outside'
        ? this.outside(view.from, width / height)
        : view.kind === 'floor'
          ? this.above(view.level, width / height)
          : this.inside(view.roomId, width / height);
    return this.stage.drawClean(() => {
      this.renderer.render(this.stage.scene, camera);
      return canvasToBlob(this.renderer.domElement, type, quality);
    });
  }

  dispose(): void {
    this.stage.dispose();
    this.assets.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private outside(from: 'front' | 'back', aspect: number): PerspectiveCamera {
    this.stage.setView({ level: 0, showAbove: true, walls: 'full', showRoofs: true });
    this.stage.showFrom(new Vector3(), true);
    this.stage.showWholeHouse();
    const front = frontDirection(this.options.house);
    // Turned a little to the side, so two faces of the house show.
    const side = turned(front, from === 'front' ? 32 : 212);
    const direction = new Vector3(side.x, 0.34, -side.y).normalize();
    const camera = new PerspectiveCamera(38, aspect, 0.05, 400);
    fit(camera, this.stage.bounds(), direction, 1.25);
    // Ground that rises towards the camera mustn't swallow it.
    const at = { x: camera.position.x / MM, y: -camera.position.z / MM };
    const least = this.stage.groundHeight(at) * MM + 1.6;
    if (camera.position.y < least) {
      camera.position.y = least;
      camera.lookAt(this.stage.bounds().getCenter(new Vector3()));
    }
    return camera;
  }

  private above(level: number, aspect: number): PerspectiveCamera {
    this.stage.setView({ level, showAbove: false, walls: 'cut', showRoofs: false });
    const front = frontDirection(this.options.house);
    const side = turned(front, 32);
    const direction = new Vector3(side.x * 0.75, 1, -side.y * 0.75).normalize();
    const camera = new PerspectiveCamera(38, aspect, 0.05, 400);
    fit(camera, this.stage.bounds(level), direction, 1.05);
    this.stage.showFrom(camera.position, true);
    return camera;
  }

  private inside(roomId: string, aspect: number): PerspectiveCamera {
    const { house } = this.options;
    const room = house.rooms.find((r) => r.id === roomId);
    if (!room) throw new Error('This room is not in the house.');
    const { eye, target } = roomViewpoint(room, house.scenes[roomId]);
    const base = this.stage.elevation(room.floorLevel);
    const place = (p: Point, up: number): Vector3 => {
      const h = toHouse(room, p);
      return new Vector3(h.x * MM, (base + up) * MM, -h.y * MM);
    };
    // About 85 degrees from side to side: a room is seen from inside it, so the view has to be wide.
    const camera = new PerspectiveCamera(
      (2 * Math.atan(Math.tan((85 * Math.PI) / 360) / aspect) * 180) / Math.PI,
      aspect,
      0.05,
      400,
    );
    const ceiling = room.geometry.ceilingHeightMm;
    camera.position.copy(place(eye, Math.min(EYE_MM, ceiling - 300)));
    camera.lookAt(place(target, Math.min(LOOK_MM, ceiling / 2)));
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.stage.setView({ level: room.floorLevel, showAbove: true, walls: 'full', showRoofs: true });
    this.stage.showFrom(camera.position, false);
    return camera;
  }
}

function turned(p: Point, deg: number): Point {
  const a = (deg * Math.PI) / 180;
  return { x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) };
}

/** Puts a camera along a direction from the box's middle, just far enough away for all of the box to be in view. */
export function fit(camera: PerspectiveCamera, bounds: Box3, direction: Vector3, margin: number): void {
  const centre = bounds.getCenter(new Vector3());
  const back = direction.clone().normalize();
  const right = new Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  const tanV = Math.tan((camera.fov * Math.PI) / 360);
  const tanH = tanV * camera.aspect;
  let away = 0.5;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const p = new Vector3(x, y, z).sub(centre);
        away = Math.max(
          away,
          p.dot(back) + (Math.abs(p.dot(right)) / tanH) * margin,
          p.dot(back) + (Math.abs(p.dot(up)) / tanV) * margin,
        );
      }
    }
  }
  camera.position.copy(centre).addScaledVector(back, away);
  camera.far = Math.max(400, away * 20);
  camera.lookAt(centre);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
