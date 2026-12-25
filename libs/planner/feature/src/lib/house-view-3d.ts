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
import type { HouseDocument, Point } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE, type CameraMode, markOnce, MODELS_MARK } from './design-view-3d';

/** Performance mark: the house's rooms are first on screen (PLAN section 20.8); models follow with MODELS_MARK. */
export const HOUSE_MARK = 'sc:house-shown';
import type { HouseEditorSelection, HouseShow } from './house-editor.store';
import { furnitureLookup } from './export/export-content';

type HouseView = import('@spacecraft/planner/three').HouseView;
type FurnitureLookup = import('@spacecraft/planner/three').FurnitureLookup;
export type HouseCameraPose = import('@spacecraft/planner/three').CameraPose;

/** A house drag step from the 3D view. */
export type HouseGesture3d =
  | {
      readonly kind: 'item';
      readonly roomId: string;
      readonly itemId: string;
      readonly centre: Point;
      readonly phase: 'move' | 'end';
    }
  | {
      readonly kind: 'rotate';
      readonly roomId: string;
      readonly itemId: string;
      readonly degrees: number;
      readonly phase: 'move' | 'end';
      readonly free: boolean;
    }
  | {
      readonly kind: 'room';
      readonly roomId: string;
      readonly dx: number;
      readonly dy: number;
      readonly phase: 'move' | 'end';
    }
  | {
      /** A stair's middle, in the house. */
      readonly kind: 'stair';
      readonly stairId: string;
      readonly x: number;
      readonly y: number;
      readonly phase: 'move' | 'end';
    }
  | {
      readonly kind: 'wall';
      readonly roomId: string;
      readonly wallId: string;
      readonly offsetMm: number;
      readonly phase: 'move' | 'end';
    };

/**
 * The house in 3D (PLAN section 20.1): the floors up to the edited one, walls cut away or low, the open version's
 * furniture, stairs and roofs; orbit, or walk through the rooms and up the stairs. Three.js is imported when this
 * first renders, so it stays out of every other bundle (CLAUDE.md section 5). Without WebGL it says so.
 */
@Component({
  selector: 'sc-house-view-3d',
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
            ? 'Drag to look · use the pad to walk · walk onto a stair to climb'
            : 'Drag to look · arrow keys to walk (WASD once the view has focus) · walk onto a stair to climb'
        }}
      </p>
    }
  `,
})
export class HouseView3d {
  readonly house = input.required<HouseDocument>();
  readonly catalogue = input.required<ReadonlyMap<string, CatalogueItemResponse>>();
  readonly level = input(0);
  readonly show = input<HouseShow>({ showAbove: false, walls: 'cut', showRoofs: false });
  readonly selection = input<HouseEditorSelection | null>(null);
  /** `roomId/itemId` of items standing outside their walls or overlapping. */
  readonly warned = input<ReadonlySet<string>>(new Set());
  /** Signed photo-texture URLs by room id, then wall id. */
  readonly textureUrls = input<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  readonly mode = input<CameraMode>('orbit');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  /** False for a read-only view (compare): taps select nothing and catalogue cards can't be dropped. */
  readonly interactive = input(true);
  /** Overrides the view's spoken label (compare names the version). */
  readonly description = input<string | null>(null);

  readonly selected = output<HouseEditorSelection | null>();
  readonly gesture = output<HouseGesture3d>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();
  /** The walkthrough climbed or came down to another floor. */
  readonly levelChanged = output<number>();
  readonly viewChanged = output<void>();
  /** The user moved the orbit camera: a compare view puts the other one in the same place. */
  readonly cameraMoved = output<HouseCameraPose>();
  /** There is no WebGL here. */
  readonly unsupported = output<void>();

  protected readonly state = signal<'loading' | 'ready' | 'unsupported'>('loading');
  readonly modelsReady = signal(false);
  protected readonly knob = signal('translate(0, 0)');
  private readonly stage = viewChild.required<ElementRef<HTMLDivElement>>('stage');
  private readonly view = signal<HouseView | null>(null);
  private padCentre: { x: number; y: number; radius: number } | null = null;
  protected readonly coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;

  protected readonly label = () =>
    this.description() ??
    (this.mode() === 'walk'
      ? '3D walkthrough of the house. Drag to look around; walk with the arrow keys, WASD or the on-screen pad, through doors and up stairs.'
      : '3D view of the house. Drag empty space to orbit, scroll or pinch to zoom, drag furniture to move it into any room.');

  /** The same function until the catalogue changes, so a drag step doesn't make every room look its models up again. */
  private readonly lookup = computed<FurnitureLookup>(() =>
    furnitureLookup(this.catalogue(), this.resolveUrl()),
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    let destroyed = false;
    destroyRef.onDestroy(() => {
      destroyed = true;
      this.view()?.dispose();
    });

    afterNextRender(async () => {
      try {
        const { HouseView } = await import('@spacecraft/planner/three');
        if (destroyed) return;
        this.view.set(
          new HouseView(this.stage().nativeElement, {
            lowPower: this.coarse,
            events: {
              select: (selection) => this.interactive() && this.selected.emit(selection),
              drag: (roomId, itemId, centre, phase) =>
                this.gesture.emit({ kind: 'item', roomId, itemId, centre, phase }),
              rotate: (roomId, itemId, degrees, phase, free) =>
                this.gesture.emit({ kind: 'rotate', roomId, itemId, degrees, phase, free }),
              room: (roomId, dx, dy, phase) => this.gesture.emit({ kind: 'room', roomId, dx, dy, phase }),
              wall: (roomId, wallId, offsetMm, phase) =>
                this.gesture.emit({ kind: 'wall', roomId, wallId, offsetMm, phase }),
              stair: (stairId, x, y, phase) => this.gesture.emit({ kind: 'stair', stairId, x, y, phase }),
              level: (level) => this.levelChanged.emit(level),
              modelsPending: (count) => this.onModelsPending(count),
              rendered: () => this.viewChanged.emit(),
              camera: (pose) => this.cameraMoved.emit(pose),
            },
          }),
        );
        this.state.set('ready');
      } catch {
        this.state.set('unsupported');
        this.unsupported.emit();
      }
    });

    // The built house: rebuilt when its rooms, layout, outside finishes or textures change.
    let shell: { rooms: unknown; layout: unknown; finishes: unknown; urls: unknown } | null = null;
    effect(() => {
      const view = this.view();
      const house = this.house();
      const urls = this.textureUrls();
      if (!view) return;
      if (
        shell &&
        shell.rooms === house.rooms &&
        shell.layout === house.layout &&
        shell.finishes === house.finishes &&
        shell.urls === urls
      )
        return;
      shell = { rooms: house.rooms, layout: house.layout, finishes: house.finishes, urls };
      void view
        .setHouse({ rooms: house.rooms, layout: house.layout, finishes: house.finishes }, urls)
        .then(() => markOnce(HOUSE_MARK));
    });

    // Furniture, finishes and the garden: cheap, incremental, on every edit.
    effect(() => {
      const view = this.view();
      if (!view) return;
      const s = this.selection();
      const house = this.house();
      const scenes = new Map(Object.entries(house.scenes));
      // The garden first: setScenes draws its items too, with this lookup and selection.
      view.setGarden(house.layout.plot ? house.garden : null);
      view.setScenes(
        scenes,
        this.lookup(),
        s?.kind === 'item' ? { roomId: s.roomId, itemId: s.itemId } : null,
        this.warned(),
      );
    });

    effect(() => {
      const view = this.view();
      const show = this.show();
      view?.setViewState({ level: this.level(), ...show });
    });
    effect(() => {
      // The plot and height points are picked in the plan; in 3D they select nothing to outline.
      const s = this.selection();
      this.view()?.setSelection(s?.kind === 'plot' || s?.kind === 'height' ? null : s);
    });
    effect(() => this.view()?.setCameraMode(this.mode()));
  }

  private onModelsPending(count: number): void {
    this.stage().nativeElement.dataset['models'] = count > 0 ? 'loading' : 'loaded';
    this.modelsReady.set(count === 0);
    if (count === 0) markOnce(MODELS_MARK);
  }

  /** House points (mm, `h` above the edited floor) in CSS pixels, for the action ring. Null before it is ready. */
  project(
    points: readonly { x: number; y: number; h: number }[],
  ): { points: { x: number; y: number }[]; width: number; height: number } | null {
    return this.view()?.project(points) ?? null;
  }

  /** The point on the edited floor under a screen position (house mm), or null. */
  planPointAt(clientX: number, clientY: number): Point | null {
    return this.view()?.planPointAt(clientX, clientY) ?? null;
  }

  exportImage(scale = 2): Promise<Blob> | null {
    return this.view()?.exportImage(scale) ?? null;
  }

  /** The whole house from outside, every floor and roof: the version's thumbnail. */
  renderThumbnail(): Promise<Blob> | null {
    return this.view()?.renderThumbnail() ?? null;
  }

  /** Puts the orbit camera where another view's is; not echoed through `cameraMoved`. */
  setCameraPose(pose: HouseCameraPose): void {
    this.view()?.setCameraPose(pose);
  }

  resetCamera(): void {
    this.view()?.frameHouse();
  }

  protected onDragOver(event: DragEvent): void {
    if (this.interactive() && event.dataTransfer?.types.includes(CATALOGUE_DRAG_TYPE)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  protected onDrop(event: DragEvent): void {
    const id = event.dataTransfer?.getData(CATALOGUE_DRAG_TYPE);
    if (!id || !this.interactive()) return;
    event.preventDefault();
    this.dropped.emit({ catalogueItemId: id, at: this.planPointAt(event.clientX, event.clientY) });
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
