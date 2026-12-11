import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  FLOOR_COVERING_MAX_HEIGHT_MM,
  formatLength,
  type LengthUnits,
  type Point,
  roomWalls,
  wallClearances,
} from '@spacecraft/planner/engine';
import type {
  CatalogueItemResponse,
  RoomGeometry,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE, type DragEvent3d, type RotateEvent3d } from './design-view-3d';
import { rasteriseSvg } from './image-export';

const MARGIN_MM = 900;
const HANDLE_GAP_MM = 300;

interface Gesture {
  readonly pointerId: number;
  readonly kind: 'drag' | 'rotate';
  readonly id: string;
  readonly offset: Point;
  readonly start: Point;
  moved: boolean;
}

interface ItemView {
  readonly item: SceneItem;
  readonly name: string;
  readonly transform: string;
  readonly elevated: boolean;
  readonly covering: boolean;
  readonly selected: boolean;
  readonly warned: boolean;
}

/**
 * The design from above (CLAUDE.md section 5, "2D top-down plan with dimensions"): walls with their lengths, doors
 * and windows, every item's footprint (rugs underneath, wall-mounted items dashed), and for the selected item a
 * rotate handle and its distances to the nearest walls. Items are dragged with a pointer and are focusable buttons,
 * so the plan works with a keyboard too. Plan millimetres map to SVG units with north up.
 */
@Component({
  selector: 'sc-design-plan-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      position: relative;
      background: var(--sc-color-surface);
      touch-action: none;
    }
    svg {
      width: 100%;
      height: 100%;
      display: block;
      user-select: none;
    }
    .grid {
      stroke: var(--sc-color-border);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
      opacity: 0.6;
    }
    .floor {
      fill: var(--sc-color-surface-sunken);
    }
    .wall {
      fill: none;
      stroke: var(--sc-color-text);
      stroke-linecap: square;
    }
    .opening {
      stroke: var(--sc-color-surface);
      stroke-linecap: butt;
    }
    .window {
      stroke: #8fb0c9;
    }
    .dim {
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 500;
      fill: var(--sc-color-text-muted);
    }
    .item {
      cursor: grab;
      outline: none;
    }
    .item rect {
      fill: color-mix(in srgb, var(--sc-color-surface) 80%, var(--sc-color-text) 8%);
      stroke: var(--sc-color-text-muted);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .item .front {
      stroke: var(--sc-color-text);
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    .item--covering rect {
      fill: color-mix(in srgb, var(--sc-color-accent) 10%, transparent);
      stroke-dasharray: 2 3;
    }
    .item--elevated rect {
      fill: color-mix(in srgb, var(--sc-color-surface) 60%, transparent);
      stroke-dasharray: 6 4;
    }
    .item--selected rect,
    .item:focus-visible rect {
      stroke: var(--sc-color-accent);
      stroke-width: 2.5;
    }
    .item--warned rect {
      stroke: var(--sc-color-danger, #c0503a);
      stroke-width: 2.5;
    }
    .label {
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 500;
      fill: var(--sc-color-text);
      pointer-events: none;
    }
    .handle {
      fill: var(--sc-color-accent);
      stroke: var(--sc-color-surface);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
      cursor: grab;
    }
    .handle-line {
      stroke: var(--sc-color-accent);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .clearance {
      stroke: var(--sc-color-accent);
      stroke-width: 1;
      stroke-dasharray: 4 3;
      vector-effect: non-scaling-stroke;
    }
    .clearance-text {
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 600;
      fill: var(--sc-color-accent-strong, var(--sc-color-accent));
      paint-order: stroke;
      stroke: var(--sc-color-surface);
      stroke-width: 0.3em;
    }
  `,
  template: `
    <svg
      #svg
      [attr.viewBox]="viewBox()"
      [attr.role]="interactive() ? 'group' : 'img'"
      [attr.aria-label]="label()"
      (pointerdown)="onBackgroundDown($event)"
      (pointermove)="onPointerMove($event)"
      (pointerup)="onPointerUp($event)"
      (pointercancel)="onPointerUp($event)"
      (dragover)="onDragOver($event)"
      (drop)="onDrop($event)"
    >
      <g aria-hidden="true">
        @for (line of grid(); track $index) {
          <line
            class="grid"
            [attr.x1]="line[0]"
            [attr.y1]="line[1]"
            [attr.x2]="line[2]"
            [attr.y2]="line[3]"
          />
        }
        <polygon class="floor" [attr.points]="floorPoints()" />
        @for (w of walls(); track w.id) {
          <line
            class="wall"
            [attr.x1]="w.a.x"
            [attr.y1]="-w.a.y"
            [attr.x2]="w.b.x"
            [attr.y2]="-w.b.y"
            [attr.stroke-width]="w.thickness"
            [attr.transform]="w.offset"
          />
          <text
            class="dim"
            text-anchor="middle"
            dominant-baseline="central"
            [attr.x]="w.label.x"
            [attr.y]="w.label.y"
            [attr.transform]="w.label.rotate"
            [attr.font-size]="fontSize()"
          >
            {{ w.length }}
          </text>
        }
        @for (o of openings(); track o.id) {
          <line
            class="opening"
            [class.window]="o.window"
            [attr.x1]="o.a.x"
            [attr.y1]="o.a.y"
            [attr.x2]="o.b.x"
            [attr.y2]="o.b.y"
            [attr.stroke-width]="o.thickness"
          />
        }
      </g>

      @for (v of items(); track v.item.id) {
        <g
          class="item"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [attr.aria-hidden]="interactive() ? null : 'true'"
          [class.item--covering]="v.covering"
          [class.item--elevated]="v.elevated"
          [class.item--selected]="v.selected"
          [class.item--warned]="v.warned"
          [attr.aria-label]="
            v.name + (v.item.locked ? ', locked' : '') + (v.warned ? ', needs attention' : '')
          "
          [attr.aria-pressed]="interactive() ? v.selected : null"
          [attr.transform]="v.transform"
          (pointerdown)="onItemDown($event, v.item)"
          (keydown.enter)="interactive() && selected.emit(v.item.id)"
          (keydown.space)="$event.preventDefault(); interactive() && selected.emit(v.item.id)"
        >
          <rect
            [attr.x]="-v.item.dimensionsMm.w / 2"
            [attr.y]="-v.item.dimensionsMm.d / 2"
            [attr.width]="v.item.dimensionsMm.w"
            [attr.height]="v.item.dimensionsMm.d"
            rx="20"
          />
          <line
            class="front"
            [attr.x1]="-v.item.dimensionsMm.w / 2"
            [attr.y1]="v.item.dimensionsMm.d / 2"
            [attr.x2]="v.item.dimensionsMm.w / 2"
            [attr.y2]="v.item.dimensionsMm.d / 2"
          />
          @if (v.item.dimensionsMm.w > fontSize() * 4) {
            <text
              class="label"
              text-anchor="middle"
              dominant-baseline="middle"
              [attr.font-size]="fontSize()"
              [attr.transform]="'rotate(' + v.item.rotationDeg + ')'"
            >
              {{ v.name }}
            </text>
          }
        </g>
      }

      @if (selection(); as s) {
        <g aria-hidden="true">
          @for (c of s.clearances; track c.key) {
            <line
              class="clearance"
              [attr.x1]="c.from.x"
              [attr.y1]="c.from.y"
              [attr.x2]="c.to.x"
              [attr.y2]="c.to.y"
            />
            <text
              class="clearance-text"
              text-anchor="middle"
              [attr.x]="c.label.x"
              [attr.y]="c.label.y"
              [attr.font-size]="fontSize()"
            >
              {{ c.text }}
            </text>
          }
        </g>
        @if (!s.item.locked) {
          <g [attr.transform]="s.transform">
            <line
              class="handle-line"
              x1="0"
              [attr.y1]="-s.item.dimensionsMm.d / 2"
              x2="0"
              [attr.y2]="s.handleY"
            />
            <circle
              class="handle"
              cx="0"
              [attr.cy]="s.handleY"
              [attr.r]="fontSize() * 0.9"
              role="presentation"
              (pointerdown)="onHandleDown($event, s.item)"
            />
          </g>
        }
      }
    </svg>
  `,
})
export class DesignPlanView {
  readonly geometry = input.required<RoomGeometry>();
  readonly scene = input.required<SceneDocument>();
  readonly catalogue = input.required<ReadonlyMap<string, CatalogueItemResponse>>();
  readonly selectedId = input<string | null>(null);
  readonly warnedIds = input<ReadonlySet<string>>(new Set());
  readonly units = input<LengthUnits>('metric');
  /** False draws the plan only (the compare page): no selecting, dragging or dropping, and it reads as an image. */
  readonly interactive = input(true);
  readonly label = input(
    'Plan view of the design. Select furniture to move it; arrow keys nudge the selected item.',
  );

  readonly selected = output<string | null>();
  readonly dragged = output<DragEvent3d>();
  readonly rotated = output<RotateEvent3d>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();

  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The plan as on screen, as a PNG at `scale` times its size, on the view's background. */
  /**
   * The plan as a PNG: the design, not the editor, so without the selection, its clearances and handle, or warning
   * outlines. They are dropped for one synchronous render while {@link rasteriseSvg} serialises the SVG (it does so
   * before its first await), then restored in the same task, so the screen never shows the difference.
   */
  exportImage(scale = 2): Promise<Blob> {
    const background = getComputedStyle(this.host.nativeElement).backgroundColor || '#ffffff';
    this.picture.set(true);
    this.changes.detectChanges();
    try {
      return rasteriseSvg(this.svg().nativeElement, scale, background);
    } finally {
      this.picture.set(false);
      this.changes.detectChanges();
    }
  }
  private readonly changes = inject(ChangeDetectorRef);
  /** Drawing for an export: no editing marks. */
  private readonly picture = signal(false);
  private readonly shownSelectedId = computed(() => (this.picture() ? null : this.selectedId()));
  private readonly shownWarnedIds = computed(() => (this.picture() ? new Set<string>() : this.warnedIds()));
  private gesture: Gesture | null = null;
  /** Items keep their place while dragged; re-render only follows the scene input. */
  protected readonly dragging = signal(false);

  private readonly bounds = computed(() => {
    const xs = this.geometry().corners.map((c) => c.x);
    const ys = this.geometry().corners.map((c) => c.y);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });

  protected readonly viewBox = computed(() => {
    const b = this.bounds();
    return `${b.minX - MARGIN_MM} ${-b.maxY - MARGIN_MM} ${b.maxX - b.minX + 2 * MARGIN_MM} ${b.maxY - b.minY + 2 * MARGIN_MM}`;
  });

  /** Text and handles scale with the room so they read at any size. */
  protected readonly fontSize = computed(() => {
    const b = this.bounds();
    return Math.max(110, Math.round(Math.max(b.maxX - b.minX, b.maxY - b.minY) / 34));
  });

  protected readonly grid = computed(() => {
    const b = this.bounds();
    const step = 500;
    const x0 = Math.floor((b.minX - MARGIN_MM) / step) * step;
    const x1 = b.maxX + MARGIN_MM;
    const y0 = Math.floor((b.minY - MARGIN_MM) / step) * step;
    const y1 = b.maxY + MARGIN_MM;
    const lines: [number, number, number, number][] = [];
    for (let x = x0; x <= x1; x += step) lines.push([x, -y1, x, -y0]);
    for (let y = y0; y <= y1; y += step) lines.push([x0, -y, x1, -y]);
    return lines;
  });

  protected readonly floorPoints = computed(() =>
    this.geometry()
      .corners.map((c) => `${c.x},${-c.y}`)
      .join(' '),
  );

  protected readonly walls = computed(() => {
    const thickness = new Map(this.geometry().walls.map((w) => [w.id, w.thicknessMm]));
    return roomWalls(this.geometry()).map((w) => {
      const t = thickness.get(w.id) ?? 100;
      // Walls extrude outward from the interior line: shift the stroke out by half its thickness.
      const dx = (w.outward.x * t) / 2;
      const dy = (-w.outward.y * t) / 2;
      // Labels run along their wall (turned to read left to right or bottom to top), just outside it.
      const labelOffset = t + this.fontSize() * 0.9;
      let angle = (Math.atan2(-(w.b.y - w.a.y), w.b.x - w.a.x) * 180) / Math.PI;
      if (angle >= 90) angle -= 180;
      if (angle < -90) angle += 180;
      const lx = (w.a.x + w.b.x) / 2 + w.outward.x * labelOffset;
      const ly = -((w.a.y + w.b.y) / 2 + w.outward.y * labelOffset);
      return {
        id: w.id,
        a: w.a,
        b: w.b,
        thickness: t,
        offset: `translate(${dx},${dy})`,
        length: formatLength(w.length, this.units()),
        label: { x: lx, y: ly, rotate: `rotate(${Math.round(angle * 10) / 10} ${lx} ${ly})` },
      };
    });
  });

  protected readonly openings = computed(() => {
    const walls = new Map(roomWalls(this.geometry()).map((w) => [w.id, w]));
    const thickness = new Map(this.geometry().walls.map((w) => [w.id, w.thicknessMm]));
    const stored = new Map(this.geometry().walls.map((w) => [w.id, w]));
    const corners = new Map(this.geometry().corners.map((c) => [c.id, c]));
    return this.geometry().openings.flatMap((o) => {
      const wall = walls.get(o.wallId);
      const raw = stored.get(o.wallId);
      if (!wall || !raw) return [];
      // Offsets run from the stored wall's `from` corner, whatever the winding.
      const from = corners.get(raw.from);
      const to = corners.get(raw.to);
      if (!from || !to) return [];
      const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      const ux = (to.x - from.x) / length;
      const uy = (to.y - from.y) / length;
      const t = thickness.get(o.wallId) ?? 100;
      const shift = { x: (wall.outward.x * t) / 2, y: (wall.outward.y * t) / 2 };
      const at = (d: number) => ({ x: from.x + ux * d + shift.x, y: -(from.y + uy * d + shift.y) });
      return [
        {
          id: o.id,
          window: o.type === 'window',
          a: at(o.offsetMm),
          b: at(o.offsetMm + o.widthMm),
          thickness: t + 4,
        },
      ];
    });
  });

  protected readonly items = computed<ItemView[]>(() => {
    const catalogue = this.catalogue();
    const selected = this.shownSelectedId();
    const warned = this.shownWarnedIds();
    const rank = (i: SceneItem) =>
      i.position.elevationMm > 0 ? 2 : i.dimensionsMm.h <= FLOOR_COVERING_MAX_HEIGHT_MM ? 0 : 1;
    return [...this.scene().items]
      .sort((a, b) => rank(a) - rank(b))
      .map((item) => ({
        item,
        name: item.label ?? catalogue.get(item.catalogueItemId)?.name ?? 'Item',
        transform: transformOf(item),
        elevated: item.position.elevationMm > 0,
        covering: rank(item) === 0,
        selected: item.id === selected,
        warned: warned.has(item.id),
      }));
  });

  protected readonly selection = computed(() => {
    const id = this.shownSelectedId();
    const item = id ? this.scene().items.find((i) => i.id === id) : undefined;
    if (!item) return null;
    const clear = wallClearances(item, this.geometry());
    const r = (item.rotationDeg * Math.PI) / 180;
    const u = { x: Math.cos(r), y: Math.sin(r) };
    const v = { x: -u.y, y: u.x };
    const faces = [
      { key: 'back', dir: v, half: item.dimensionsMm.d / 2, value: clear.back },
      { key: 'front', dir: { x: -v.x, y: -v.y }, half: item.dimensionsMm.d / 2, value: clear.front },
      { key: 'right', dir: u, half: item.dimensionsMm.w / 2, value: clear.right },
      { key: 'left', dir: { x: -u.x, y: -u.y }, half: item.dimensionsMm.w / 2, value: clear.left },
    ];
    const clearances = faces
      .filter((f): f is typeof f & { value: number } => f.value !== null && f.value > 0 && f.value < 20_000)
      .map((f) => {
        const from = { x: item.position.x + f.dir.x * f.half, y: item.position.y + f.dir.y * f.half };
        const to = { x: from.x + f.dir.x * f.value, y: from.y + f.dir.y * f.value };
        return {
          key: f.key,
          from: { x: from.x, y: -from.y },
          to: { x: to.x, y: -to.y },
          label: { x: (from.x + to.x) / 2, y: -(from.y + to.y) / 2 - this.fontSize() * 0.3 },
          text: formatLength(f.value, this.units()),
        };
      });
    return {
      item,
      transform: transformOf(item),
      handleY: -(item.dimensionsMm.d / 2 + HANDLE_GAP_MM + this.fontSize()),
      clearances,
    };
  });

  protected onItemDown(event: PointerEvent, item: SceneItem): void {
    if (!this.interactive()) return;
    event.stopPropagation();
    this.selected.emit(item.id);
    if (item.locked || event.button > 0) return;
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'drag',
      id: item.id,
      offset: { x: item.position.x - p.x, y: item.position.y - p.y },
      start: p,
      moved: false,
    };
  }

  protected onHandleDown(event: PointerEvent, item: SceneItem): void {
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'rotate',
      id: item.id,
      offset: { x: 0, y: 0 },
      start: p,
      moved: false,
    };
  }

  protected onBackgroundDown(event: PointerEvent): void {
    if (!this.interactive()) return;
    if (event.target === this.svg().nativeElement || (event.target as Element).closest('g[aria-hidden]')) {
      this.selected.emit(null);
    }
  }

  protected onPointerMove(event: PointerEvent): void {
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    const p = this.planPoint(event);
    if (!p) return;
    if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) < this.fontSize() * 0.4) return;
    g.moved = true;
    this.dragging.set(true);
    if (g.kind === 'drag') {
      this.dragged.emit({ id: g.id, centre: { x: p.x + g.offset.x, y: p.y + g.offset.y }, phase: 'move' });
    } else {
      const item = this.scene().items.find((i) => i.id === g.id);
      if (!item) return;
      // At rotation 0 the handle sits behind the item (plan +y, 90 degrees).
      const angle = (Math.atan2(p.y - item.position.y, p.x - item.position.x) * 180) / Math.PI - 90;
      this.rotated.emit({ id: g.id, degrees: angle, phase: 'move', free: event.shiftKey });
    }
  }

  protected onPointerUp(event: PointerEvent): void {
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    this.gesture = null;
    this.dragging.set(false);
    if (!g.moved) return;
    const item = this.scene().items.find((i) => i.id === g.id);
    if (!item) return;
    if (g.kind === 'drag') {
      this.dragged.emit({ id: g.id, centre: { x: item.position.x, y: item.position.y }, phase: 'end' });
    } else {
      this.rotated.emit({ id: g.id, degrees: item.rotationDeg, phase: 'end', free: true });
    }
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
    this.dropped.emit({ catalogueItemId: id, at: this.planPoint(event) });
  }

  private planPoint(event: { clientX: number; clientY: number }): Point | null {
    const svg = this.svg().nativeElement;
    const matrix = svg.getScreenCTM?.();
    if (!matrix) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: Math.round(p.x), y: Math.round(-p.y) };
  }
}

/** Plan position and counter-clockwise rotation as an SVG transform (y flipped, so the angle flips too). */
function transformOf(item: SceneItem): string {
  return `translate(${item.position.x},${-item.position.y}) rotate(${-item.rotationDeg})`;
}
