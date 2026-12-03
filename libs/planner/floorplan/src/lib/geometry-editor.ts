import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LucideMaximize, LucideMinus, LucidePlus } from '@lucide/angular';
import {
  distance,
  formatLength,
  moveCorner,
  moveOpening,
  neighbourCorners,
  removeCorner,
  removeOpening,
  snapPoint,
  wallFrames,
  type LengthUnits,
  type Point,
  type SnapGuide,
  type WallFrame,
} from '@spacecraft/planner/engine';
import type { RoomGeometry } from '@spacecraft/shared/models';
import type { PlanSelection } from './room-plan.store';

export type EditorMode = 'select' | 'draw';

export interface GeometryEdit {
  readonly geometry: RoomGeometry;
  /** Steps of one drag share a key so they undo together. */
  readonly mergeKey: string | null;
}

/** Snapping: 50 mm grid, and alignment within 10 screen pixels. */
const GRID_MM = 50;
const SNAP_PX = 10;
const KEY_STEP_MM = 10;
const KEY_STEP_FAST_MM = 100;
const MIN_MM_PER_PX = 0.5;
const MAX_MM_PER_PX = 200;

type Drag =
  | { kind: 'corner'; id: string; key: string; moved: boolean }
  | { kind: 'opening'; id: string; key: string; startOffset: number; startAlong: number; moved: boolean }
  | { kind: 'pan'; startX: number; startY: number; cx: number; cy: number; moved: boolean };

interface Viewport {
  /** Plan point (mm) at the centre of the canvas. */
  readonly cx: number;
  readonly cy: number;
  readonly mmPerPx: number;
}

let serial = 0;

/**
 * The 2D floor-plan editor (PLAN section 7.2). It is controlled: it draws `geometry` and emits edits, which the
 * caller records (undo history, validation, saving). The plan is drawn north-up in millimetres, so SVG y is the
 * negated plan y. Corners and openings are focusable and move with the arrow keys; walls and openings are
 * selectable; drags snap to neighbouring corners, 15-degree angles and a 50 mm grid.
 */
@Component({
  selector: 'sc-geometry-editor',
  imports: [LucideMaximize, LucideMinus, LucidePlus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './geometry-editor.scss',
  template: `
    <p id="sc-plan-help-{{ uid }}" class="sc-visually-hidden">
      @if (mode() === 'draw') {
        Drawing a new outline. Click or tap to place each corner, then click the first corner or press Enter
        to finish. Backspace removes the last corner, Escape cancels.
      } @else {
        Tab moves between corners, walls and openings. Arrow keys move the focused corner or opening by 1 cm,
        with Shift by 10 cm. Delete removes it.
      }
    </p>
    <svg
      #svg
      class="plan"
      [class.plan--draw]="mode() === 'draw'"
      [class.plan--tagging]="tagging()"
      [attr.viewBox]="viewBox()"
      role="group"
      [attr.aria-label]="mode() === 'draw' ? 'Floor plan: drawing a new outline' : 'Floor plan editor'"
      [attr.aria-describedby]="'sc-plan-help-' + uid"
      tabindex="-1"
      (pointerdown)="onBackgroundDown($event)"
      (pointermove)="onMove($event)"
      (pointerup)="onUp($event)"
      (pointercancel)="onUp($event)"
      (wheel)="onWheel($event)"
      (keydown)="onDrawKey($event)"
    >
      <defs>
        <pattern [attr.id]="'sc-grid-minor-' + uid" width="100" height="100" patternUnits="userSpaceOnUse">
          <path d="M 100 0 L 0 0 0 100" class="grid grid--minor" />
        </pattern>
        <pattern [attr.id]="'sc-grid-major-' + uid" width="1000" height="1000" patternUnits="userSpaceOnUse">
          @if (view().mmPerPx < 8) {
            <rect width="1000" height="1000" [attr.fill]="'url(#sc-grid-minor-' + uid + ')'" />
          }
          <path d="M 1000 0 L 0 0 0 1000" class="grid grid--major" />
        </pattern>
      </defs>
      <rect
        class="grid-fill"
        [attr.x]="bounds().x"
        [attr.y]="bounds().y"
        [attr.width]="bounds().w"
        [attr.height]="bounds().h"
        [attr.fill]="'url(#sc-grid-major-' + uid + ')'"
      />

      @if (mode() === 'select') {
        <polygon class="floor" [attr.points]="floorPoints()" />

        @for (w of walls(); track w.frame.wall.id) {
          <polygon
            class="wall"
            [class.wall--selected]="isSelected('wall', w.frame.wall.id)"
            [attr.points]="w.points"
            tabindex="0"
            role="button"
            [attr.aria-label]="w.label"
            [attr.aria-pressed]="isSelected('wall', w.frame.wall.id)"
            (pointerdown)="onWallDown($event, w.frame.wall.id)"
            (keydown)="onWallKey($event, w.frame.wall.id)"
          />
        }

        @for (o of openings(); track o.id) {
          <g
            class="opening opening--{{ o.type }}"
            [class.opening--selected]="isSelected('opening', o.id)"
            tabindex="0"
            role="button"
            [attr.aria-label]="o.label"
            [attr.aria-pressed]="isSelected('opening', o.id)"
            (pointerdown)="onOpeningDown($event, o.id)"
            (keydown)="onOpeningKey($event, o.id)"
          >
            <polygon class="opening__gap" [attr.points]="o.gap" />
            @for (line of o.lines; track $index) {
              <line
                class="opening__line"
                [attr.x1]="line[0]"
                [attr.y1]="line[1]"
                [attr.x2]="line[2]"
                [attr.y2]="line[3]"
              />
            }
            @if (o.arc) {
              <path class="opening__arc" [attr.d]="o.arc" />
            }
          </g>
        }

        @for (d of dimensions(); track d.id) {
          <text
            class="dimension"
            [class.dimension--selected]="isSelected('wall', d.id)"
            [attr.x]="d.x"
            [attr.y]="d.y"
            [attr.font-size]="fontMm()"
            aria-hidden="true"
            (pointerdown)="onWallDown($event, d.id)"
          >
            {{ d.text }}
          </text>
        }

        @for (c of corners(); track c.id) {
          <g
            class="corner"
            [class.corner--selected]="isSelected('corner', c.id)"
            tabindex="0"
            role="button"
            [attr.aria-label]="c.label"
            [attr.aria-pressed]="isSelected('corner', c.id)"
            (pointerdown)="onCornerDown($event, c.id)"
            (keydown)="onCornerKey($event, c.id)"
          >
            <circle class="corner__hit" [attr.cx]="c.x" [attr.cy]="c.y" [attr.r]="px(16)" />
            <circle class="corner__dot" [attr.cx]="c.x" [attr.cy]="c.y" [attr.r]="px(6)" />
          </g>
        }
      } @else {
        @if (draft().length > 0) {
          <polyline class="draft" [attr.points]="draftPoints()" />
          @if (cursor(); as cur) {
            <line
              class="draft draft--next"
              [attr.x1]="draft()[draft().length - 1].x"
              [attr.y1]="-draft()[draft().length - 1].y"
              [attr.x2]="cur.x"
              [attr.y2]="-cur.y"
            />
            <text
              class="dimension"
              [attr.x]="cur.x + px(12)"
              [attr.y]="-cur.y - px(12)"
              [attr.font-size]="fontMm()"
            >
              {{ format(segmentLength()) }}
            </text>
          }
          @for (p of draft(); track $index) {
            <circle
              class="corner__dot"
              [class.corner__dot--close]="$first && draft().length >= 3"
              [attr.cx]="p.x"
              [attr.cy]="-p.y"
              [attr.r]="px($first && draft().length >= 3 ? 9 : 6)"
            />
          }
        }
        @if (cursor(); as cur) {
          <circle class="cursor" [attr.cx]="cur.x" [attr.cy]="-cur.y" [attr.r]="px(4)" />
        }
      }

      @for (g of guides(); track $index) {
        <line
          class="guide"
          [attr.x1]="g.from.x"
          [attr.y1]="-g.from.y"
          [attr.x2]="g.to.x"
          [attr.y2]="-g.to.y"
        />
      }
    </svg>

    <div class="zoom" role="toolbar" aria-label="Zoom">
      <button type="button" class="zoom__button" aria-label="Zoom in" (click)="zoom(1 / 1.25)">
        <svg lucidePlus aria-hidden="true"></svg>
      </button>
      <button type="button" class="zoom__button" aria-label="Zoom out" (click)="zoom(1.25)">
        <svg lucideMinus aria-hidden="true"></svg>
      </button>
      <button type="button" class="zoom__button" aria-label="Fit the room in view" (click)="fit()">
        <svg lucideMaximize aria-hidden="true"></svg>
      </button>
    </div>
    <p class="sc-visually-hidden" role="status" aria-live="polite">{{ announcement() }}</p>
  `,
})
export class GeometryEditor {
  readonly geometry = input.required<RoomGeometry>();
  readonly selection = input<PlanSelection>(null);
  readonly units = input<LengthUnits>('metric');
  readonly mode = input<EditorMode>('select');
  /** Clicking a wall tags a photo: walls are highlighted as targets. */
  readonly tagging = input(false);

  readonly edited = output<GeometryEdit>();
  readonly gestureEnded = output<void>();
  readonly selected = output<PlanSelection>();
  /** Draw mode: the finished outline, as plan points in drawing order. */
  readonly drawn = output<Point[]>();
  readonly drawCancelled = output<void>();

  protected readonly uid = serial++;
  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly size = signal({ w: 800, h: 600 });
  protected readonly view = signal<Viewport>({ cx: 0, cy: 0, mmPerPx: 10 });
  protected readonly guides = signal<readonly SnapGuide[]>([]);
  protected readonly draft = signal<readonly Point[]>([]);
  protected readonly cursor = signal<Point | null>(null);
  protected readonly announcement = signal('');
  private drag: Drag | null = null;
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinch: { distance: number; mmPerPx: number } | null = null;
  private fitted = false;

  protected readonly fontMm = computed(() => this.view().mmPerPx * 12);

  protected readonly viewBox = computed(() => {
    const b = this.bounds();
    return `${b.x} ${b.y} ${b.w} ${b.h}`;
  });

  /** The visible area in SVG units. */
  protected readonly bounds = computed(() => {
    const { cx, cy, mmPerPx } = this.view();
    const { w, h } = this.size();
    return { x: cx - (w * mmPerPx) / 2, y: -cy - (h * mmPerPx) / 2, w: w * mmPerPx, h: h * mmPerPx };
  });

  private readonly frames = computed(() => wallFrames(this.geometry()));

  protected readonly floorPoints = computed(() =>
    this.geometry()
      .corners.map((c) => `${c.x},${-c.y}`)
      .join(' '),
  );

  protected readonly walls = computed(() =>
    this.frames().map((frame, i) => {
      const t = frame.wall.thicknessMm;
      const quad: Point[] = [
        frame.from,
        frame.to,
        { x: frame.to.x + frame.nx * t, y: frame.to.y + frame.ny * t },
        { x: frame.from.x + frame.nx * t, y: frame.from.y + frame.ny * t },
      ];
      return {
        frame,
        points: svgPoints(quad),
        label: `Wall ${i + 1}, ${this.format(frame.length)}${this.tagging() ? '. Select to tag the photo with this wall' : ''}`,
      };
    }),
  );

  protected readonly dimensions = computed(() => {
    const offset = this.view().mmPerPx * 22;
    return this.frames().map((frame) => ({
      id: frame.wall.id,
      text: this.format(frame.length),
      x: (frame.from.x + frame.to.x) / 2 + frame.nx * (frame.wall.thicknessMm + offset),
      y: -((frame.from.y + frame.to.y) / 2 + frame.ny * (frame.wall.thicknessMm + offset)),
    }));
  });

  protected readonly openings = computed(() => {
    const byWall = new Map(this.frames().map((f) => [f.wall.id, f]));
    return this.geometry().openings.flatMap((o) => {
      const frame = byWall.get(o.wallId);
      return frame ? [openingShape(o, frame, this.format(o.widthMm))] : [];
    });
  });

  protected readonly corners = computed(() =>
    this.geometry().corners.map((c, i) => ({
      id: c.id,
      x: c.x,
      y: -c.y,
      label: `Corner ${i + 1}, ${this.format(c.x)} east, ${this.format(c.y)} north`,
    })),
  );

  protected readonly draftPoints = computed(() => svgPoints(this.draft()));

  protected readonly segmentLength = computed(() => {
    const d = this.draft();
    const c = this.cursor();
    return d.length > 0 && c ? distance(d[d.length - 1], c) : 0;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const element = this.svg().nativeElement;
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(element);
      destroyRef.onDestroy(() => observer.disconnect());
      this.measure();
    });

    // Leaving draw mode clears the draft.
    effect(() => {
      if (this.mode() === 'select') {
        untracked(() => {
          this.draft.set([]);
          this.cursor.set(null);
        });
      } else {
        untracked(() => this.svg().nativeElement.focus());
      }
    });
  }

  /** Frames the whole room. */
  fit(): void {
    const corners = this.geometry().corners;
    if (corners.length === 0) return;
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const { w, h } = this.size();
    const padding = 72;
    const mmPerPx = clamp(
      Math.max((maxX - minX) / Math.max(1, w - 2 * padding), (maxY - minY) / Math.max(1, h - 2 * padding)),
      MIN_MM_PER_PX,
      MAX_MM_PER_PX,
    );
    this.view.set({ cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, mmPerPx });
  }

  zoom(factor: number, around?: Point): void {
    this.view.update((v) => {
      const mmPerPx = clamp(v.mmPerPx * factor, MIN_MM_PER_PX, MAX_MM_PER_PX);
      const k = mmPerPx / v.mmPerPx;
      const anchor = around ?? { x: v.cx, y: v.cy };
      return { cx: anchor.x + (v.cx - anchor.x) * k, cy: anchor.y + (v.cy - anchor.y) * k, mmPerPx };
    });
  }

  protected px(pixels: number): number {
    return pixels * this.view().mmPerPx;
  }

  protected format(mm: number): string {
    return formatLength(Math.round(mm), this.units());
  }

  protected isSelected(kind: 'corner' | 'wall' | 'opening', id: string): boolean {
    const s = this.selection();
    return !!s && s.kind === kind && s.id === id;
  }

  // ---- Pointer input

  protected onCornerDown(event: PointerEvent, id: string): void {
    if (this.mode() !== 'select' || event.button > 0) return;
    event.stopPropagation();
    this.capture(event);
    this.selected.emit({ kind: 'corner', id });
    this.drag = { kind: 'corner', id, key: `corner:${id}:${serial++}`, moved: false };
  }

  protected onOpeningDown(event: PointerEvent, id: string): void {
    if (this.mode() !== 'select' || event.button > 0) return;
    event.stopPropagation();
    this.capture(event);
    this.selected.emit({ kind: 'opening', id });
    const opening = this.geometry().openings.find((o) => o.id === id);
    const frame = opening && this.frames().find((f) => f.wall.id === opening.wallId);
    if (!opening || !frame) return;
    this.drag = {
      kind: 'opening',
      id,
      key: `opening:${id}:${serial++}`,
      startOffset: opening.offsetMm,
      startAlong: along(frame, this.toPlan(event)),
      moved: false,
    };
  }

  protected onWallDown(event: PointerEvent, id: string): void {
    if (this.mode() !== 'select' || event.button > 0) return;
    event.stopPropagation();
    this.selected.emit({ kind: 'wall', id });
  }

  protected onBackgroundDown(event: PointerEvent): void {
    if (event.button > 0) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.capture(event);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), mmPerPx: this.view().mmPerPx };
      this.drag = null;
      return;
    }
    if (this.mode() === 'draw') {
      this.placeDraftPoint(this.toPlan(event));
      return;
    }
    const v = this.view();
    this.drag = {
      kind: 'pan',
      startX: event.clientX,
      startY: event.clientY,
      cx: v.cx,
      cy: v.cy,
      moved: false,
    };
  }

  protected onMove(event: PointerEvent): void {
    if (this.pointers.has(event.pointerId)) {
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0)
        this.view.update((v) => ({
          ...v,
          mmPerPx: clamp(
            ((this.pinch?.mmPerPx ?? v.mmPerPx) * (this.pinch?.distance ?? d)) / d,
            MIN_MM_PER_PX,
            MAX_MM_PER_PX,
          ),
        }));
      return;
    }

    if (this.mode() === 'draw') {
      this.cursor.set(this.snapDraft(this.toPlan(event)).point);
      return;
    }

    const drag = this.drag;
    if (!drag) return;
    if (drag.kind === 'pan') {
      const mmPerPx = this.view().mmPerPx;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      this.view.set({ cx: drag.cx - dx * mmPerPx, cy: drag.cy + dy * mmPerPx, mmPerPx });
      return;
    }

    const geometry = this.geometry();
    const point = this.toPlan(event);
    if (drag.kind === 'corner') {
      const snapped = snapPoint(point, neighbourCorners(geometry, drag.id), {
        gridMm: GRID_MM,
        toleranceMm: this.px(SNAP_PX),
        angleStepDeg: 15,
      });
      this.guides.set(snapped.guides);
      drag.moved = true;
      this.edited.emit({ geometry: moveCorner(geometry, drag.id, snapped.point), mergeKey: drag.key });
    } else {
      const opening = geometry.openings.find((o) => o.id === drag.id);
      const frame = opening && this.frames().find((f) => f.wall.id === opening.wallId);
      if (!frame) return;
      const offset = Math.round((drag.startOffset + along(frame, point) - drag.startAlong) / 10) * 10;
      drag.moved = true;
      this.edited.emit({ geometry: moveOpening(geometry, drag.id, offset), mergeKey: drag.key });
    }
  }

  protected onUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    const drag = this.drag;
    this.drag = null;
    this.guides.set([]);
    if (!drag) return;
    if (drag.kind === 'pan') {
      if (!drag.moved) this.selected.emit(null);
    } else if (drag.moved) {
      this.gestureEnded.emit();
    }
  }

  protected onWheel(event: WheelEvent): void {
    event.preventDefault();
    this.zoom(event.deltaY > 0 ? 1.1 : 1 / 1.1, this.toPlan(event));
  }

  // ---- Keyboard input

  protected onCornerKey(event: KeyboardEvent, id: string): void {
    const step = this.arrowStep(event);
    const geometry = this.geometry();
    if (step) {
      event.preventDefault();
      const corner = geometry.corners.find((c) => c.id === id);
      if (!corner) return;
      this.selected.emit({ kind: 'corner', id });
      this.edited.emit({
        geometry: moveCorner(geometry, id, { x: corner.x + step.x, y: corner.y + step.y }),
        mergeKey: `key-corner:${id}`,
      });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      const next = removeCorner(geometry, id);
      if (next) {
        this.edited.emit({ geometry: next, mergeKey: null });
        this.selected.emit(null);
        this.announcement.set('Corner removed.');
      } else {
        this.announcement.set('A room needs at least three corners.');
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selected.emit({ kind: 'corner', id });
    }
  }

  protected onOpeningKey(event: KeyboardEvent, id: string): void {
    const step = this.arrowStep(event);
    const geometry = this.geometry();
    const opening = geometry.openings.find((o) => o.id === id);
    if (!opening) return;
    if (step) {
      event.preventDefault();
      const frame = this.frames().find((f) => f.wall.id === opening.wallId);
      if (!frame) return;
      // Move along the wall in whichever direction the arrow points most.
      const delta =
        Math.sign(step.x * frame.ux + step.y * frame.uy || step.x + step.y) *
        Math.max(Math.abs(step.x), Math.abs(step.y));
      this.selected.emit({ kind: 'opening', id });
      this.edited.emit({
        geometry: moveOpening(geometry, id, opening.offsetMm + delta),
        mergeKey: `key-opening:${id}`,
      });
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      this.edited.emit({ geometry: removeOpening(geometry, id), mergeKey: null });
      this.selected.emit(null);
      this.announcement.set('Opening removed.');
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selected.emit({ kind: 'opening', id });
    }
  }

  protected onWallKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selected.emit({ kind: 'wall', id });
    }
  }

  protected onDrawKey(event: KeyboardEvent): void {
    if (this.mode() !== 'draw') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      this.drawCancelled.emit();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.finishDraft();
    } else if (event.key === 'Backspace') {
      event.preventDefault();
      this.draft.update((d) => d.slice(0, -1));
    }
  }

  // ---- Drawing

  private placeDraftPoint(raw: Point): void {
    const draft = this.draft();
    const snapped = this.snapDraft(raw).point;
    if (draft.length >= 3 && distance(snapped, draft[0]) <= this.px(SNAP_PX * 1.5)) {
      this.finishDraft();
      return;
    }
    const last = draft[draft.length - 1];
    if (last && distance(last, snapped) < 1) return;
    this.draft.set([...draft, snapped]);
    this.announcement.set(`Corner ${draft.length + 1} placed.`);
  }

  private snapDraft(raw: Point): { point: Point } {
    const draft = this.draft();
    const neighbours = draft.length === 0 ? [] : [draft[draft.length - 1], draft[0]];
    const result = snapPoint(raw, neighbours, {
      gridMm: GRID_MM,
      toleranceMm: this.px(SNAP_PX),
      angleStepDeg: 15,
    });
    this.guides.set(result.guides);
    return result;
  }

  private finishDraft(): void {
    const draft = this.draft();
    if (draft.length < 3) {
      this.announcement.set('Place at least three corners.');
      return;
    }
    this.guides.set([]);
    this.drawn.emit([...draft]);
  }

  // ---- Helpers

  private arrowStep(event: KeyboardEvent): Point | null {
    const step = event.shiftKey ? KEY_STEP_FAST_MM : KEY_STEP_MM;
    switch (event.key) {
      case 'ArrowLeft':
        return { x: -step, y: 0 };
      case 'ArrowRight':
        return { x: step, y: 0 };
      case 'ArrowUp':
        return { x: 0, y: step };
      case 'ArrowDown':
        return { x: 0, y: -step };
      default:
        return null;
    }
  }

  /** Client (screen) coordinates to plan millimetres. */
  private toPlan(event: { clientX: number; clientY: number }): Point {
    const rect = this.svg().nativeElement.getBoundingClientRect();
    const b = this.bounds();
    const x = b.x + ((event.clientX - rect.left) / Math.max(1, rect.width)) * b.w;
    const y = b.y + ((event.clientY - rect.top) / Math.max(1, rect.height)) * b.h;
    return { x, y: -y };
  }

  private capture(event: PointerEvent): void {
    try {
      this.svg().nativeElement.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events in tests have no active pointer.
    }
  }

  private measure(): void {
    const rect = this.svg().nativeElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.size.set({ w: rect.width, h: rect.height });
    if (!this.fitted) {
      this.fitted = true;
      this.fit();
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function svgPoints(points: readonly Point[]): string {
  return points.map((p) => `${p.x},${-p.y}`).join(' ');
}

/** Distance of `p` along the wall from its start, in mm. */
function along(frame: WallFrame, p: Point): number {
  return (p.x - frame.from.x) * frame.ux + (p.y - frame.from.y) * frame.uy;
}

interface OpeningShape {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  readonly gap: string;
  readonly lines: readonly (readonly [number, number, number, number])[];
  readonly arc: string | null;
}

/** Plan symbols: a door leaf and swing arc, a double line for a window, an open gap for a passage. */
function openingShape(o: RoomGeometry['openings'][number], frame: WallFrame, width: string): OpeningShape {
  const t = frame.wall.thicknessMm;
  const at = (s: number, n: number): Point => ({
    x: frame.from.x + frame.ux * s + frame.nx * n,
    y: frame.from.y + frame.uy * s + frame.ny * n,
  });
  const start = o.offsetMm;
  const end = o.offsetMm + o.widthMm;
  const gap = svgPoints([at(start, -1), at(end, -1), at(end, t + 1), at(start, t + 1)]);
  const seg = (a: Point, b: Point): readonly [number, number, number, number] => [a.x, -a.y, b.x, -b.y];
  const name = o.type.charAt(0).toUpperCase() + o.type.slice(1);
  const label = `${name}, ${width} wide`;

  if (o.type === 'window') {
    return {
      id: o.id,
      type: o.type,
      label,
      gap,
      lines: [seg(at(start, t * 0.35), at(end, t * 0.35)), seg(at(start, t * 0.65), at(end, t * 0.65))],
      arc: null,
    };
  }
  if (o.type === 'door') {
    const hingeAtStart = (o.door?.hinge ?? 'left') === 'left';
    const inward = (o.door?.swing ?? 'in') === 'in';
    const hingeS = hingeAtStart ? start : end;
    const freeS = hingeAtStart ? end : start;
    const side = inward ? -o.widthMm : t + o.widthMm;
    const base = inward ? 0 : t;
    const hinge = at(hingeS, base);
    const leafEnd = at(hingeS, side);
    const free = at(freeS, base);
    // The swing arc runs from the open leaf's tip back to the closed position.
    const sweep = (hingeAtStart ? 1 : 0) ^ (inward ? 1 : 0) ? 1 : 0;
    return {
      id: o.id,
      type: o.type,
      label: `${label}, hinged ${o.door?.hinge ?? 'left'}, opens ${o.door?.swing ?? 'in'}`,
      gap,
      lines: [seg(hinge, leafEnd)],
      arc: `M ${leafEnd.x} ${-leafEnd.y} A ${o.widthMm} ${o.widthMm} 0 0 ${sweep} ${free.x} ${-free.y}`,
    };
  }
  return { id: o.id, type: o.type, label, gap, lines: [], arc: null };
}
