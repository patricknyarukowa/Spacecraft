import type { RoomGeometry, SceneDocument } from '@spacecraft/shared/models';
import { PerspectiveCamera, type WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { AssetCache } from './assets';
import { DesignStage } from './design-stage';
import type { FurnitureLookup } from './furniture';
import {
  canvasToBlob,
  createRenderer,
  exportPixelRatio,
  frameRoomView,
  splitViewports,
  type Viewport,
} from './view-helpers';

/** Both designs at once (split: side by side, or stacked on a portrait screen), or one at a time (toggle). */
export type CompareLayout = 'split' | 'toggle';
export type CompareSide = 'a' | 'b';

export interface CompareViewOptions {
  readonly assetBase?: string;
  readonly lowPower?: boolean;
  /** How many furniture models are still loading across both designs. */
  readonly modelsPending?: (count: number) => void;
}

export interface CompareDesign {
  readonly scene: SceneDocument;
  readonly lookup: FurnitureLookup;
}

/**
 * Two designs of one room compared in 3D (PLAN section 7.5). One WebGL context draws both, each into its own
 * scissored viewport, through one camera: orbiting or zooming either half moves both, so the same corner of the
 * room is always side by side. Orbit only, read-only (no selection or dragging). Renders on demand.
 */
export class CompareView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(55, 1, 0.05, 200);
  private readonly controls: OrbitControls;
  private readonly assets: AssetCache;
  private readonly stages: Record<CompareSide, DesignStage>;
  private readonly pending: Record<CompareSide, number> = { a: 0, b: 0 };
  private readonly resize: ResizeObserver;
  private layout: CompareLayout = 'split';
  private shown: CompareSide = 'a';
  private framed = false;
  private frame = 0;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: CompareViewOptions = {},
  ) {
    this.renderer = createRenderer(!!options.lowPower);
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);
    this.assets = new AssetCache(this.renderer, options.assetBase ?? '/planner/');
    const stage = (side: CompareSide) =>
      new DesignStage({
        renderer: this.renderer,
        assets: this.assets,
        shadowMapSize: options.lowPower ? 1024 : 2048,
        requestRender: () => this.requestRender(),
        modelsPending: (count) => {
          this.pending[side] = count;
          this.options.modelsPending?.(this.pending.a + this.pending.b);
        },
      });
    this.stages = { a: stage('a'), b: stage('b') };

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = false;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.addEventListener('change', () => this.requestRender());
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(container);
    this.fit();
  }

  /** Both designs belong to the same room, so they share its shell. */
  async setRoom(
    geometry: RoomGeometry,
    wallTextureUrls: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    const built = await Promise.all([
      this.stages.a.setRoom(geometry, wallTextureUrls),
      this.stages.b.setRoom(geometry, wallTextureUrls),
    ]);
    if (this.disposed || !built.every(Boolean)) return;
    if (!this.framed) {
      this.framed = true;
      this.frameRoom();
    }
    this.requestRender();
  }

  setDesigns(a: CompareDesign, b: CompareDesign): void {
    this.stages.a.setDesign(a.scene, a.lookup);
    this.stages.b.setDesign(b.scene, b.lookup);
  }

  /** In toggle layout, `shown` picks the design on screen; in split, both are. */
  setLayout(layout: CompareLayout, shown: CompareSide = this.shown): void {
    this.layout = layout;
    this.shown = shown;
    this.fit();
  }

  /** The viewports in CSS pixels, for placing labels over each design. */
  viewports(): Partial<Record<CompareSide, Viewport>> {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    if (this.layout === 'toggle') return { [this.shown]: { x: 0, y: 0, width, height } };
    const [a, b] = splitViewports(width, height);
    return { a, b };
  }

  /** Looks at the whole room from above one corner, fitted to one viewport. */
  frameRoom(): void {
    const geometry = this.stages.a.geometry;
    if (!geometry) return;
    const view = frameRoomView(geometry, this.camera.fov, this.camera.aspect);
    this.controls.target.copy(view.target);
    this.camera.position.copy(view.position);
    this.camera.far = view.far;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  /** What is on screen as a PNG at `scale` times its size: both halves in split layout. */
  exportImage(scale = 2): Promise<Blob> {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const ratio = this.renderer.getPixelRatio();
    try {
      this.renderer.setPixelRatio(exportPixelRatio(width, height, scale));
      this.renderer.setSize(width, height, false);
      this.draw();
      return canvasToBlob(this.canvas, 'image/png');
    } finally {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
      this.requestRender();
    }
  }

  requestRender(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.stages.a.dispose();
    this.stages.b.dispose();
    this.assets.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  private draw(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const viewports = this.viewports();
    // The gap between the halves shows this tone (the page's sunken surface).
    this.renderer.setScissorTest(true);
    this.renderer.setViewport(0, 0, width, height);
    this.renderer.setScissor(0, 0, width, height);
    this.renderer.setClearColor(0xe9e4dc);
    this.renderer.clear();
    for (const side of ['a', 'b'] as const) {
      const v = viewports[side];
      if (!v) continue;
      const stage = this.stages[side];
      stage.showFrom(this.camera.position, true);
      // WebGL viewports count from the bottom-left.
      const y = height - v.y - v.height;
      this.renderer.setViewport(v.x, y, v.width, v.height);
      this.renderer.setScissor(v.x, y, v.width, v.height);
      this.renderer.render(stage.scene, this.camera);
    }
    this.renderer.setScissorTest(false);
  }

  private fit(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    const one = this.viewports()[this.layout === 'toggle' ? this.shown : 'a'];
    this.camera.aspect = one ? one.width / one.height : width / height;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }
}
