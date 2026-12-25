import type { RoomGeometry } from '@spacecraft/shared/models';
import { roomWalls, type Point } from '@spacecraft/planner/engine';
import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  type PerspectiveCamera,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { MM, roomBounds } from './room-builder';

/** The renderer every planner view uses: sRGB output, filmic tone mapping, soft shadows, readable pixels. */
export function createRenderer(lowPower: boolean): WebGLRenderer {
  const renderer = new WebGLRenderer({
    antialias: !lowPower,
    alpha: false,
    // A pool's opening is marked in it, so the ground beyond the plot isn't drawn over the water.
    stencil: true,
    // Keeps the last frame readable for PNG export and thumbnails without forcing a fresh render first.
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, lowPower ? 1.5 : 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  const canvas = renderer.domElement;
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none' });
  return renderer;
}

/** Where the default orbit view looks from: above one corner, towards the room's lower middle. */
export const FRAME_DIRECTION = new Vector3(0.55, 0.8, 0.62).normalize();

/**
 * Camera distance and target that fit the whole room into a view with the given aspect (width / height): the
 * room's bounding sphere fits the narrower field of view, with 2% to spare.
 */
export function frameRoomView(
  geometry: RoomGeometry,
  fovDeg: number,
  aspect: number,
): { target: Vector3; position: Vector3; far: number } {
  const { centre, size } = roomBounds(geometry);
  const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
  const vertical = (fovDeg * Math.PI) / 180;
  const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
  const distance = (radius / Math.sin(Math.min(vertical, horizontal) / 2)) * 1.02;
  const target = centre.clone().setY(size.y * 0.3);
  return {
    target,
    position: target.clone().addScaledVector(FRAME_DIRECTION, distance),
    far: Math.max(50, distance * 20),
  };
}

/** Points the camera at the framed room (no controls: thumbnails and exports use their own camera). */
export function frameCamera(camera: PerspectiveCamera, geometry: RoomGeometry): Vector3 {
  const view = frameRoomView(geometry, camera.fov, camera.aspect);
  camera.position.copy(view.position);
  camera.far = view.far;
  camera.lookAt(view.target);
  camera.updateProjectionMatrix();
  return view.target;
}

/**
 * The walls an orbit camera at this scene position looks through from outside: their outward side faces the
 * camera. Hiding them lets you see into the room.
 */
export function wallsFacingCamera(geometry: RoomGeometry, cameraPosition: Vector3): Set<string> {
  const camera: Point = { x: cameraPosition.x / MM, y: -cameraPosition.z / MM };
  const hidden = new Set<string>();
  for (const wall of roomWalls(geometry)) {
    const mid = { x: (wall.a.x + wall.b.x) / 2, y: (wall.a.y + wall.b.y) / 2 };
    if ((camera.x - mid.x) * wall.outward.x + (camera.y - mid.y) * wall.outward.y > 0) hidden.add(wall.id);
  }
  return hidden;
}

/**
 * How far a pointer travels before a press becomes a drag, in CSS pixels: little for a mouse, so the item starts with
 * the pointer rather than sticking and then jumping to it; more for a finger, which never lands quite still.
 */
export function tapSlop(event: { readonly pointerType?: string }): number {
  return event.pointerType === 'touch' ? 6 : 3;
}

/** The least a view ray must fall (its direction's y) for the grabbed height to be a steady plane to drag across. */
const MIN_RAY_FALL = 0.15;

/**
 * The height (scene units) of the horizontal plane an item is dragged across: where it was grabbed, so that spot stays
 * under the pointer. Across the floor instead, an item grabbed near its top outran the pointer, the more so the taller
 * it was. A ray that is nearly level, or looks up at the spot, has no steady crossing there: `base`, the item's own
 * height, is used.
 */
export function dragPlaneHeight(ray: { readonly direction: Vector3 }, grabbed: number, base: number): number {
  return ray.direction.y < -MIN_RAY_FALL ? grabbed : base;
}

/**
 * Keeps a drag's events coming to the canvas when the pointer passes over the action ring or side bar, or leaves the
 * window: without it a release out there was never heard, and the item went on following the pointer with no button
 * down (and nothing saved). OrbitControls does the same for its own drags.
 */
export function capturePointer(canvas: HTMLElement, pointerId: number): void {
  try {
    canvas.setPointerCapture?.(pointerId);
  } catch {
    // The pointer has gone already.
  }
}

/** A mouse moving with no button down: the release was missed, so the drag is over. */
export function buttonLost(event: PointerEvent): boolean {
  return event.pointerType === 'mouse' && event.buttons === 0;
}

/** A viewport in CSS pixels from the top-left of the canvas. */
export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Two equal halves for comparing designs: side by side on a landscape view, one above the other on a portrait one
 * (phones), with a gap between them that shows the page behind.
 */
export function splitViewports(width: number, height: number, gap = 2): [Viewport, Viewport] {
  if (width >= height) {
    const half = Math.max(1, Math.floor((width - gap) / 2));
    return [
      { x: 0, y: 0, width: half, height },
      { x: width - half, y: 0, width: half, height },
    ];
  }
  const half = Math.max(1, Math.floor((height - gap) / 2));
  return [
    { x: 0, y: 0, width, height: half },
    { x: 0, y: height - half, width, height: half },
  ];
}

/** Exports never exceed this many pixels on their longer side (a safe texture and canvas size on phones). */
export const MAX_EXPORT_SIDE = 4096;

/** The pixel ratio for an export at `scale` times the view's CSS size, capped at {@link MAX_EXPORT_SIDE}. */
export function exportPixelRatio(cssWidth: number, cssHeight: number, scale: number): number {
  const longer = Math.max(1, cssWidth, cssHeight);
  return Math.max(0.1, Math.min(scale, MAX_EXPORT_SIDE / longer));
}

/** The canvas as an image. Browsers that cannot encode the type fall back to PNG; check the blob's type. */
export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The view could not be turned into an image.'))),
      type,
      quality,
    ),
  );
}
