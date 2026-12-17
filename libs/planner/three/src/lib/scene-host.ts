import type { RoomGeometry } from '@spacecraft/shared/models';
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  HemisphereLight,
  PerspectiveCamera,
  SRGBColorSpace,
  Scene,
  TextureLoader,
  WebGLRenderer,
  type Group,
  type Texture,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildRoom, disposeObject, roomBounds, type RoomLook } from './room-builder';
import { Sky } from './sky';

export interface SceneHostOptions {
  /** Shown before the first frame, under the day sky (ADR-135); the design system's warm off-white by default. */
  readonly background?: string;
}

/**
 * Owns one WebGL canvas: renderer, camera, orbit controls and lights. It renders on demand (after a change or a
 * camera move), not every frame, so an idle preview costs nothing; and {@link dispose} releases every GPU resource.
 */
export class SceneHost {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  /** The same day sky and ground grid as the planner, so the room looks the same in both (ADR-135). */
  private readonly sky = new Sky();
  private readonly camera = new PerspectiveCamera(50, 1, 0.05, 200);
  private readonly controls: OrbitControls;
  private readonly resize: ResizeObserver;
  private readonly loader = new TextureLoader();
  private readonly textures = new Map<string, Promise<Texture>>();
  private readonly loaded = new Set<Texture>();
  private room: Group | null = null;
  private frame = 0;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    options: SceneHostOptions = {},
  ) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    container.appendChild(this.canvas);

    this.scene.background = new Color(options.background ?? '#faf8f5');
    this.scene.add(this.sky.group);
    this.scene.add(new HemisphereLight('#ffffff', '#d8d2c8', 1.6));
    const sun = new DirectionalLight('#fff6e8', 1.4);
    sun.position.set(4, 8, 3);
    this.scene.add(sun);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener('change', () => this.requestRender());

    this.loader.setCrossOrigin('anonymous');
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(container);
    this.fit();
  }

  /**
   * Replaces the room. `textureUrls` maps wall ids to signed texture URLs; images are cached by URL. The first
   * call also frames the camera; later calls keep the user's view.
   */
  async setRoom(
    geometry: RoomGeometry,
    look: Omit<RoomLook, 'wallTextures'> = {},
    textureUrls: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    const wallTextures = new Map<string, Texture>();
    const loads = [...textureUrls].map(async ([wallId, url]) => {
      try {
        wallTextures.set(wallId, await this.texture(url));
      } catch {
        // A texture that fails to load (expired link, offline) falls back to the paint colour.
      }
    });
    await Promise.all(loads);
    if (this.disposed) return;

    const firstRoom = this.room === null;
    this.clearRoom();
    this.room = buildRoom(geometry, { ...look, wallTextures });
    this.scene.add(this.room);
    if (firstRoom) this.frameRoom(geometry);
    this.requestRender();
  }

  /** Looks at the whole room from above one corner. */
  frameRoom(geometry: RoomGeometry): void {
    const { centre, size } = roomBounds(geometry);
    const radius = Math.max(size.x, size.z, size.y) * 1.25 + 1;
    this.controls.target.copy(centre).setY(size.y * 0.35);
    this.camera.position.set(centre.x + radius * 0.75, size.y + radius * 0.9, centre.z + radius * 0.85);
    this.camera.near = 0.05;
    this.camera.far = radius * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  requestRender(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderer.render(this.scene, this.camera);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.clearRoom();
    this.sky.dispose();
    for (const texture of this.loaded) texture.dispose();
    this.loaded.clear();
    this.textures.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  private texture(url: string): Promise<Texture> {
    let pending = this.textures.get(url);
    if (!pending) {
      pending = this.loader.loadAsync(url).then((texture) => {
        texture.colorSpace = SRGBColorSpace;
        texture.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
        this.loaded.add(texture);
        return texture;
      });
      pending.catch(() => this.textures.delete(url));
      this.textures.set(url, pending);
    }
    return pending;
  }

  private clearRoom(): void {
    if (!this.room) return;
    this.scene.remove(this.room);
    // Cached textures outlive one room; the host disposes them at the end.
    disposeObject(this.room, this.loaded);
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
