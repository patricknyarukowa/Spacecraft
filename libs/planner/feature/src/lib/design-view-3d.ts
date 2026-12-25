import {
  ChangeDetectionStrategy,
  computed,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { CatalogueItemResponse, RoomGeometry, SceneDocument } from '@spacecraft/shared/models';
import type { Point } from '@spacecraft/planner/engine';

type PlannerView = import('@spacecraft/planner/three').PlannerView;
type FurnitureLookup = import('@spacecraft/planner/three').FurnitureLookup;
export type CameraMode = 'orbit' | 'walk';

/** Performance marks for the planner load budget. */
export const DESIGN_MARK = 'sc:planner-design';
export const MODELS_MARK = 'sc:planner-models';

/** Records a performance mark the first time only. Best effort: measuring must never break the planner. */
export function markOnce(name: string): void {
  try {
    if (performance.getEntriesByName(name, 'mark').length === 0) performance.mark(name);
  } catch {
    // No User Timing support: nothing to record.
  }
}

/** The MIME type catalogue cards put on a drag so views can accept a drop. */
export const CATALOGUE_DRAG_TYPE = 'application/x-spacecraft-catalogue-item';

export interface DragEvent3d {
  readonly id: string;
  readonly centre: Point;
  readonly phase: 'move' | 'end';
}

/** A wall drag step (ADR-121): `offsetMm` out of the room (negative: in) from where the wall was at the start. */
export interface WallMoveEvent {
  readonly wallId: string;
  readonly offsetMm: number;
  readonly phase: 'move' | 'end';
}

export interface RotateEvent3d {
  readonly id: string;
  readonly degrees: number;
  readonly phase: 'move' | 'end';
  readonly free: boolean;
}

/**
 * The design in 3D. Three.js is imported when this first renders, so it stays out of every other bundle
 * (CLAUDE.md section 5). Orbit by dragging empty space, drag furniture to move it, turn it with the ring; in the
 * walkthrough, drag to look and walk with WASD or the on-screen pad. Without WebGL it says so instead of failing.
 */
@Component({
  selector: 'sc-design-view-3d',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      background: var(--sc-color-surface-sunken);
    }
    .stage {
      position: absolute;
      inset: 0;
    }
    /* The host clips outer shadows, so the focus ring is drawn inside the view. */
    .stage:focus-visible {
      box-shadow:
        inset 0 0 0 2px var(--sc-color-accent-strong),
        inset 0 0 0 4px var(--sc-color-bg);
      border-radius: 0;
    }
    .note {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      margin: 0;
      padding: var(--sc-space-4);
      text-align: center;
      color: var(--sc-color-text-muted);
    }
    .pad {
      position: absolute;
      inset-inline-start: var(--sc-space-4);
      /* The planner raises it above the tools sheet on phones. */
      inset-block-end: var(--sc-planner-overlay-bottom, var(--sc-space-4));
      width: 7.5rem;
      height: 7.5rem;
      border-radius: 50%;
      background: color-mix(in srgb, var(--sc-color-surface) 70%, transparent);
      border: var(--sc-border-width) solid var(--sc-color-border);
      touch-action: none;
    }
    .pad__knob {
      position: absolute;
      left: 50%;
      top: 50%;
      width: 2.75rem;
      height: 2.75rem;
      margin: -1.375rem 0 0 -1.375rem;
      border-radius: 50%;
      background: var(--sc-color-text);
      opacity: 0.75;
      pointer-events: none;
    }
    .hint {
      position: absolute;
      inset-inline-end: var(--sc-space-3);
      inset-block-end: var(--sc-planner-overlay-bottom, var(--sc-space-3));
      margin: 0;
      padding: var(--sc-space-1) var(--sc-space-2);
      border-radius: var(--sc-radius-sm);
      background: color-mix(in srgb, var(--sc-color-surface) 85%, transparent);
      font-size: var(--sc-text-xs, 0.75rem);
      color: var(--sc-color-text-muted);
    }
  `,
  template: `
    <div
      #stage
      class="stage"
      role="img"
      tabindex="0"
      [attr.aria-label]="label()"
      [attr.data-state]="state()"
      (pointerdown)="stage.focus({ preventScroll: true })"
      (keydown)="onTurnKey($event)"
      (dragover)="onDragOver($event)"
      (drop)="onDrop($event)"
    ></div>
    @if (state() === 'loading') {
      <p class="note">Loading the 3D view…</p>
    } @else if (state() === 'unsupported') {
      <p class="note">
        This device can't show the 3D view (WebGL is not available). The plan view still works.
      </p>
    } @else if (mode() === 'walk') {
      <div
        class="pad"
        role="presentation"
        (pointerdown)="padStart($event)"
        (pointermove)="padMove($event)"
        (pointerup)="padEnd()"
        (pointercancel)="padEnd()"
      >
        <span class="pad__knob" [style.transform]="knob()"></span>
      </div>
      <p class="hint">
        {{
          coarse
            ? 'Drag to look · use the pad to walk'
            : 'Drag to look · arrow keys to walk (WASD once the view has focus)'
        }}
      </p>
    }
  `,
})
export class DesignView3d {
  readonly geometry = input.required<RoomGeometry>();
  readonly scene = input.required<SceneDocument>();
  readonly catalogue = input.required<ReadonlyMap<string, CatalogueItemResponse>>();
  readonly selectedId = input<string | null>(null);
  readonly warnedIds = input<ReadonlySet<string>>(new Set());
  /** Signed photo-texture URLs by wall id. */
  readonly textureUrls = input<ReadonlyMap<string, string>>(new Map());
  readonly mode = input<CameraMode>('orbit');
  /** Turns server-relative media paths into loadable URLs (the Android app needs the API origin). */
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  /** The Room tab is open: dragging a wall in the orbit view moves it (ADR-121). */
  readonly roomEditing = input(false);
  /** The selected wall (room or interior), door or window, outlined (ADR-132). */
  readonly selectedWallId = input<string | null>(null);
  /** Walls hidden for this visit (ADR-132). */
  readonly hiddenWalls = input<ReadonlySet<string>>(new Set());

  /** Only looking: any drag turns the view, and so do the left and right arrow keys (the room wizard). */
  readonly lookOnly = input(false);

  readonly selected = output<string | null>();
  /** A wall drag step: `offsetMm` out of the room from where the wall was when the drag began. */
  readonly wallMoved = output<WallMoveEvent>();
  readonly wallSelected = output<string>();
  readonly roomClicked = output<void>();
  readonly openingSelected = output<string>();
  readonly interiorWallMoved = output<{ id: string; dx: number; dy: number; phase: 'move' | 'end' }>();
  readonly dragged = output<DragEvent3d>();
  readonly rotated = output<RotateEvent3d>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();
  /** A frame was drawn (the camera moved or the design changed): anything placed over the view should follow. */
  readonly viewChanged = output<void>();

  protected readonly state = signal<'loading' | 'ready' | 'unsupported'>('loading');
  /** Every placed model has arrived (or shows its placeholder box): a render now shows the design as it is. */
  readonly modelsReady = signal(false);
  protected readonly knob = signal('translate(0, 0)');
  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly view = signal<PlannerView | null>(null);
  private padCentre: { x: number; y: number; radius: number } | null = null;
  /** A touch screen: the walk hint mentions the pad rather than keys, and rendering is lighter. */
  protected readonly coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;

  protected readonly label = () =>
    this.mode() === 'walk'
      ? '3D walkthrough of the design. Drag to look around; walk with the arrow keys, WASD or the on-screen pad.'
      : this.lookOnly()
        ? '3D view of the room. Drag, or press the left and right arrow keys, to turn it; scroll or pinch to zoom.'
        : this.roomEditing()
          ? '3D view of the design. Drag a wall to move it in or out; drag empty space to orbit, scroll or pinch to zoom.'
          : '3D view of the design. Drag empty space to orbit, scroll or pinch to zoom, drag furniture to move it.';

  /** The same function until the catalogue changes, so an edit doesn't look every item's model up again. */
  private readonly lookup = computed<FurnitureLookup>(() => {
    const catalogue = this.catalogue();
    const resolve = this.resolveUrl();
    return (id) => {
      const item = catalogue.get(id);
      return item
        ? {
            modelUrl: item.modelUrl ? resolve(item.modelUrl) : null,
            variants: new Map(item.variants.map((v) => [v.name, v.colourHex])),
          }
        : undefined;
    };
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    let destroyed = false;
    destroyRef.onDestroy(() => {
      destroyed = true;
      this.view()?.dispose();
    });

    afterNextRender(async () => {
      try {
        const { PlannerView } = await import('@spacecraft/planner/three');
        if (destroyed) return;
        this.view.set(
          new PlannerView(this.stage().nativeElement, {
            lowPower: this.coarse,
            events: {
              select: (id) => this.selected.emit(id),
              drag: (id, centre, phase) => this.dragged.emit({ id, centre, phase }),
              rotate: (id, degrees, phase, free) => this.rotated.emit({ id, degrees, phase, free }),
              modelsPending: (count) => this.onModelsPending(count),
              wall: (wallId, offsetMm, phase) => this.wallMoved.emit({ wallId, offsetMm, phase }),
              wallSelect: (wallId) => this.wallSelected.emit(wallId),
              roomSelect: () => this.roomClicked.emit(),
              openingSelect: (id) => this.openingSelected.emit(id),
              interiorWall: (id, dx, dy, phase) => this.interiorWallMoved.emit({ id, dx, dy, phase }),
              rendered: () => this.viewChanged.emit(),
            },
          }),
        );
        this.state.set('ready');
      } catch {
        this.state.set('unsupported');
      }
    });

    // Room shell: rebuilt only when the geometry or wall textures change.
    effect(() => {
      const view = this.view();
      const geometry = this.geometry();
      const urls = this.textureUrls();
      if (view) void view.setRoom(geometry, urls);
    });

    // Design: cheap, incremental, on every edit.
    effect(() => {
      const view = this.view();
      if (!view) return;
      view.setDesign(this.scene(), this.lookup(), this.selectedId(), this.warnedIds());
    });

    effect(() => this.view()?.setCameraMode(this.mode()));
    effect(() => this.view()?.setRoomEditing(this.roomEditing()));
    effect(() => this.view()?.setLookOnly(this.lookOnly()));
    effect(() => this.view()?.setSelectedWall(this.selectedWallId()));
    effect(() => this.view()?.setHiddenWalls(this.hiddenWalls()));
  }

  /**
   * 'loaded' on the stage once every placed model has arrived, plus a `sc:planner-models` performance mark the first
   * time: the load budget (CLAUDE.md section 5) is measured from these, in tests and with remote debugging on a phone.
   */
  private onModelsPending(count: number): void {
    this.stage().nativeElement.dataset['models'] = count > 0 ? 'loading' : 'loaded';
    this.modelsReady.set(count === 0);
    if (count === 0) markOnce(MODELS_MARK);
  }

  /**
   * Plan points (mm, `h` above the floor) in CSS pixels from the view's top-left as the camera sees them, with the
   * view's size, for the action ring (ADR-133). Null before the view is ready.
   */
  project(
    points: readonly { x: number; y: number; h: number }[],
  ): { points: { x: number; y: number }[]; width: number; height: number } | null {
    return this.view()?.project(points) ?? null;
  }

  /** The current view as a PNG data URL (null before the view is ready). */
  snapshot(): string | null {
    return this.view()?.snapshot() ?? null;
  }

  /** The current view as a PNG at `scale` times its size (null before the view is ready). */
  exportImage(scale = 2): Promise<Blob> | null {
    return this.view()?.exportImage(scale) ?? null;
  }

  /** The design from the default corner view, for its thumbnail (null before the room is shown). */
  renderThumbnail(): Promise<Blob> | null {
    return this.view()?.renderThumbnail() ?? null;
  }

  /** Turns the room under the camera, clockwise seen from above. */
  turnBy(degrees: number): void {
    this.view()?.turnBy(degrees);
  }

  protected onTurnKey(event: KeyboardEvent): void {
    if (!this.lookOnly() || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    this.turnBy(event.key === 'ArrowRight' ? 15 : -15);
  }

  resetCamera(): void {
    this.view()?.frameRoom();
  }

  protected onDragOver(event: DragEvent): void {
    if (event.dataTransfer?.types.includes(CATALOGUE_DRAG_TYPE)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  protected onDrop(event: DragEvent): void {
    const id = event.dataTransfer?.getData(CATALOGUE_DRAG_TYPE);
    if (!id) return;
    event.preventDefault();
    this.dropped.emit({
      catalogueItemId: id,
      at: this.view()?.planPointAt(event.clientX, event.clientY) ?? null,
    });
  }

  protected padStart(event: PointerEvent): void {
    const pad = event.currentTarget as HTMLElement;
    pad.setPointerCapture?.(event.pointerId);
    const rect = pad.getBoundingClientRect();
    this.padCentre = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, radius: rect.width / 2 };
    this.padMove(event);
  }

  protected padMove(event: PointerEvent): void {
    const c = this.padCentre;
    if (!c) return;
    let dx = (event.clientX - c.x) / c.radius;
    let dy = (event.clientY - c.y) / c.radius;
    const length = Math.hypot(dx, dy);
    if (length > 1) {
      dx /= length;
      dy /= length;
    }
    this.knob.set(`translate(${dx * c.radius * 0.6}px, ${dy * c.radius * 0.6}px)`);
    this.view()?.setJoystick(dx, -dy);
  }

  protected padEnd(): void {
    this.padCentre = null;
    this.knob.set('translate(0, 0)');
    this.view()?.setJoystick(0, 0);
  }
}
