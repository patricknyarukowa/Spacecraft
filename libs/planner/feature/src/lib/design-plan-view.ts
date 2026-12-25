import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  FLOOR_COVERING_MAX_HEIGHT_MM,
  formatLength,
  interiorWallOutline,
  itemClearances,
  type LengthUnits,
  type Point,
  openingLabel,
  openingSymbol,
  roomWalls,
  snapDrawPoint,
  snapMeasurePoint,
  svgArcPath,
  wallClearances,
  wallFrames,
} from '@spacecraft/planner/engine';
import type {
  CatalogueItemResponse,
  RoomGeometry,
  SceneDocument,
  SceneItem,
} from '@spacecraft/shared/models';
import {
  CATALOGUE_DRAG_TYPE,
  type DragEvent3d,
  type RotateEvent3d,
  type WallMoveEvent,
} from './design-view-3d';
import { rasteriseSvg } from './image-export';

const MARGIN_MM = 900;
const HANDLE_GAP_MM = 300;

/** Arrow keys as plan directions (plan y runs north, up the screen). */
const ARROWS: Readonly<Record<string, Point>> = {
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
  ArrowRight: { x: 1, y: 0 },
  ArrowLeft: { x: -1, y: 0 },
};

interface Gesture {
  readonly pointerId: number;
  readonly kind: 'drag' | 'rotate' | 'wall' | 'interior' | 'opening' | 'measure' | 'measure-end';
  /** The item, wall or dimension line being dragged. */
  readonly id: string;
  /** Drag: pointer-to-centre offset. Wall: its outward normal. Measure end: which end (x 0 for a, 1 for b). */
  readonly offset: Point;
  readonly start: Point;
  moved: boolean;
  lastOffset?: number;
  /** Interior wall drag: how far it has moved, in mm. */
  lastMove?: Point;
  /** Opening drag: where it started along its wall. */
  readonly baseOffset?: number;
  /** Where the pointer went down, in screen pixels. */
  readonly client?: Point;
}

/** A dimension line as drawn (ADR-126). */
export interface MeasureEvent {
  readonly id: string | null;
  readonly a: Point;
  readonly b: Point;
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
      opacity: 0.45;
    }
    .grid--major {
      opacity: 0.9;
    }
    .floor {
      fill: var(--sc-color-surface-sunken);
    }
    .floor--selected {
      fill: color-mix(in srgb, var(--sc-color-accent) 14%, var(--sc-color-surface-sunken));
    }
    .wall {
      fill: none;
      stroke: var(--sc-color-text);
      stroke-linecap: square;
    }
    .interior-wall {
      fill: var(--sc-color-text);
    }
    .opening__gap {
      fill: var(--sc-color-surface);
    }
    .opening__line,
    .opening__arc,
    .opening__dashed {
      fill: none;
      stroke: var(--sc-color-text-muted);
      stroke-width: 1.25;
      vector-effect: non-scaling-stroke;
    }
    .opening__arc,
    .opening__dashed {
      stroke-dasharray: 4 3;
    }
    .window .opening__line {
      stroke: #6f93ad;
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
    .wall-hit,
    .interior-hit {
      stroke: transparent;
      fill: transparent;
      cursor: pointer;
      outline: none;
      pointer-events: all;
    }
    .room-editing .wall-hit,
    .room-editing .interior-hit {
      cursor: move;
    }
    .wall-hit:focus-visible,
    .interior-hit:focus-visible {
      stroke: color-mix(in srgb, var(--sc-color-accent) 35%, transparent);
    }
    @media (hover: hover) {
      .wall-hit:hover,
      .interior-hit:hover {
        stroke: color-mix(in srgb, var(--sc-color-accent) 35%, transparent);
      }
    }
    .opening-hit {
      stroke: transparent;
      fill: transparent;
      cursor: pointer;
      outline: none;
      pointer-events: all;
    }
    .room-editing .opening-hit {
      cursor: ew-resize;
    }
    .opening-hit:focus-visible,
    .opening-hit--selected {
      stroke: color-mix(in srgb, var(--sc-color-accent-strong) 55%, transparent);
    }
    @media (hover: hover) {
      .opening-hit:hover {
        stroke: color-mix(in srgb, var(--sc-color-accent) 35%, transparent);
      }
    }
    .wall-hit--selected,
    .interior-hit--selected {
      stroke: color-mix(in srgb, var(--sc-color-accent-strong) 55%, transparent);
    }
    .measure__line {
      stroke: var(--sc-color-text);
      stroke-width: 1.25;
      vector-effect: non-scaling-stroke;
    }
    .measure__text {
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 600;
      fill: var(--sc-color-text);
      paint-order: stroke;
      stroke: var(--sc-color-surface);
      stroke-width: 0.3em;
    }
    .measure--editable {
      cursor: pointer;
      outline: none;
    }
    .measure--editable:focus-visible .measure__line,
    .measure--selected .measure__line {
      stroke: var(--sc-color-accent);
      stroke-width: 2.5;
    }
    .measure__remove circle {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-danger, #c0503a);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
      cursor: pointer;
    }
    .measure__remove path {
      stroke: var(--sc-color-danger, #c0503a);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .wall-draft__line {
      stroke: var(--sc-color-accent-strong);
      stroke-opacity: 0.7;
      stroke-linecap: butt;
    }
    .wall-draft__end {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
    }
    .wall-draft__end--snapped {
      fill: var(--sc-color-accent-strong);
    }
    svg.measuring {
      cursor: crosshair;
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
      [class.measuring]="measuring() || drawingWalls()"
      [attr.aria-label]="label()"
      (pointerdown)="onBackgroundDown($event)"
      (dblclick)="onDoubleClick()"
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
            [class.grid--major]="line[4]"
            [attr.x1]="line[0]"
            [attr.y1]="line[1]"
            [attr.x2]="line[2]"
            [attr.y2]="line[3]"
          />
        }
        <polygon class="floor" [class.floor--selected]="roomSelected()" [attr.points]="floorPoints()" />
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
        @for (w of interiorWalls(); track w.id) {
          <polygon class="interior-wall" [attr.points]="w.points" />
        }
        @for (o of openings(); track o.id) {
          <g class="opening" [class.window]="o.window">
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
            @for (arc of o.arcs; track $index) {
              <path class="opening__arc" [attr.d]="arc" />
            }
            @for (line of o.dashed; track $index) {
              <line
                class="opening__dashed"
                [attr.x1]="line[0]"
                [attr.y1]="line[1]"
                [attr.x2]="line[2]"
                [attr.y2]="line[3]"
              />
            }
          </g>
        }
      </g>

      @if (wallDraft(); as d) {
        <g class="wall-draft" aria-hidden="true">
          <line
            class="wall-draft__line"
            [attr.x1]="d.a.x"
            [attr.y1]="-d.a.y"
            [attr.x2]="d.b.x"
            [attr.y2]="-d.b.y"
            stroke-width="100"
          />
          <circle class="wall-draft__end" [attr.cx]="d.a.x" [attr.cy]="-d.a.y" [attr.r]="fontSize() * 0.35" />
          <circle
            class="wall-draft__end"
            [class.wall-draft__end--snapped]="d.snapped !== 'grid'"
            [attr.cx]="d.b.x"
            [attr.cy]="-d.b.y"
            [attr.r]="fontSize() * 0.35"
          />
          @if (d.length > 0) {
            <text
              class="measure__text"
              text-anchor="middle"
              [attr.x]="(d.a.x + d.b.x) / 2"
              [attr.y]="-(d.a.y + d.b.y) / 2 - fontSize() * 0.9"
              [attr.font-size]="fontSize()"
            >
              {{ d.text }}
            </text>
          }
        </g>
      }

      @if (interactive() && !measuring() && !drawingWalls()) {
        <g class="wall-handles" [class.room-editing]="roomEditing()">
          @for (w of walls(); track w.id) {
            <line
              class="wall-hit"
              [class.wall-hit--selected]="w.id === selectedWallId()"
              role="button"
              tabindex="0"
              [attr.aria-pressed]="w.id === selectedWallId()"
              [attr.aria-label]="
                w.name +
                (roomEditing() || w.id === selectedWallId()
                  ? '. Drag, or use the arrow keys, to move it in or out. Enter selects it.'
                  : '. Press Enter to select it.')
              "
              [attr.x1]="w.a.x"
              [attr.y1]="-w.a.y"
              [attr.x2]="w.b.x"
              [attr.y2]="-w.b.y"
              [attr.stroke-width]="w.thickness + fontSize() * 1.2"
              [attr.transform]="w.offset"
              (pointerdown)="onWallDown($event, w)"
              (keydown)="onWallKey($event, w)"
            />
          }
          @for (w of interiorWalls(); track w.id) {
            <polygon
              class="interior-hit"
              [class.interior-hit--selected]="w.id === selectedWallId()"
              role="button"
              tabindex="0"
              [attr.aria-pressed]="w.id === selectedWallId()"
              [attr.aria-label]="
                w.name +
                (roomEditing() || w.id === selectedWallId()
                  ? '. Drag, or use the arrow keys, to move it. Enter selects it.'
                  : '. Press Enter to select it.')
              "
              [attr.points]="w.points"
              [attr.stroke-width]="fontSize()"
              (pointerdown)="onInteriorDown($event, w.id)"
              (keydown)="onInteriorKey($event, w.id)"
            />
          }
          @for (o of openings(); track o.id) {
            <polygon
              class="opening-hit"
              [class.opening-hit--selected]="o.id === selectedOpeningId()"
              role="button"
              tabindex="0"
              [attr.aria-pressed]="o.id === selectedOpeningId()"
              [attr.aria-label]="
                o.name +
                (roomEditing() || o.id === selectedOpeningId()
                  ? '. Drag, or use the arrow keys, to move it along the wall. Enter selects it.'
                  : '. Press Enter to select it.')
              "
              [attr.points]="o.gap"
              [attr.stroke-width]="fontSize() * 0.8"
              (pointerdown)="onOpeningDown($event, o)"
              (keydown)="onOpeningKey($event, o)"
            />
          }
        </g>
      }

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

      @for (m of measures(); track m.id) {
        <g
          class="measure"
          [class.measure--selected]="m.selected"
          [class.measure--editable]="measuring() && !!m.id"
          [attr.role]="measuring() && m.id ? 'button' : null"
          [attr.tabindex]="measuring() && m.id ? 0 : null"
          [attr.aria-label]="'Dimension line, ' + m.text + '. Press Delete to remove it.'"
          [attr.aria-hidden]="measuring() && m.id ? null : 'true'"
          (pointerdown)="onMeasureDown($event, m.id)"
          (keydown)="onMeasureKey($event, m.id)"
        >
          <line
            class="measure__line"
            [attr.x1]="m.a.x"
            [attr.y1]="m.a.y"
            [attr.x2]="m.b.x"
            [attr.y2]="m.b.y"
          />
          @for (t of m.ticks; track $index) {
            <line class="measure__line" [attr.x1]="t[0]" [attr.y1]="t[1]" [attr.x2]="t[2]" [attr.y2]="t[3]" />
          }
          <text
            class="measure__text"
            text-anchor="middle"
            dominant-baseline="central"
            [attr.x]="m.label.x"
            [attr.y]="m.label.y"
            [attr.transform]="m.label.rotate"
            [attr.font-size]="fontSize()"
          >
            {{ m.text }}
          </text>
          @if (m.selected) {
            <circle
              class="handle"
              [attr.cx]="m.a.x"
              [attr.cy]="m.a.y"
              [attr.r]="fontSize() * 0.6"
              (pointerdown)="onMeasureEndDown($event, m.id, 0)"
            />
            <circle
              class="handle"
              [attr.cx]="m.b.x"
              [attr.cy]="m.b.y"
              [attr.r]="fontSize() * 0.6"
              (pointerdown)="onMeasureEndDown($event, m.id, 1)"
            />
            <g
              class="measure__remove"
              [attr.transform]="'translate(' + m.remove.x + ',' + m.remove.y + ')'"
              (pointerdown)="removeSelectedMeasure($event, m.id)"
            >
              <circle [attr.r]="fontSize() * 0.7" />
              <path
                [attr.d]="
                  'M' +
                  -fontSize() * 0.3 +
                  ',' +
                  -fontSize() * 0.3 +
                  'L' +
                  fontSize() * 0.3 +
                  ',' +
                  fontSize() * 0.3 +
                  'M' +
                  -fontSize() * 0.3 +
                  ',' +
                  fontSize() * 0.3 +
                  'L' +
                  fontSize() * 0.3 +
                  ',' +
                  -fontSize() * 0.3
                "
              />
            </g>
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
  /** The Room tab is open: walls drag in or out, and arrow keys move a focused wall (ADR-121). */
  readonly roomEditing = input(false);
  /** The selected room wall or interior wall, outlined (ADR-132). */
  readonly selectedWallId = input<string | null>(null);
  /** The room is selected: the floor is tinted. */
  readonly roomSelected = input(false);
  /** The selected door, window or doorway (ADR-132). */
  readonly selectedOpeningId = input<string | null>(null);
  /** The dimension-line tool is on: drag across the plan to add a line, drag its ends to move it (ADR-126). */
  readonly measuring = input(false);
  /**
   * Drawing interior walls (PLAN 18.4): click where a wall starts and where it ends, and the next starts there;
   * a double-click stops. Shift draws at any angle.
   */
  readonly drawingWalls = input(false);

  readonly selected = output<string | null>();
  readonly wallMoved = output<WallMoveEvent>();
  /** A room wall or interior wall was clicked, or chosen with Enter. */
  readonly wallSelected = output<string>();
  /** The empty floor was clicked. */
  readonly roomClicked = output<void>();
  /** A door, window or doorway was clicked, or chosen with Enter. */
  readonly openingSelected = output<string>();
  /** A door, window or doorway dragged along its wall: where it would start, in mm from the wall's start. */
  readonly openingMoved = output<{ id: string; offsetMm: number; phase: 'move' | 'end' }>();
  /** An interior wall dragged (Build open): how far it has moved since the press, in mm. */
  readonly interiorWallMoved = output<{ id: string; dx: number; dy: number; phase: 'move' | 'end' }>();
  /** A dimension line was drawn (id null) or one was moved. */
  readonly measured = output<MeasureEvent>();
  readonly measureRemoved = output<string>();
  /** A wall was drawn, from where it started to where it ends. */
  readonly wallDrawn = output<{ from: Point; to: Point }>();
  /** A double-click: drawing is over. */
  readonly drawingDone = output<void>();
  readonly dragged = output<DragEvent3d>();
  readonly rotated = output<RotateEvent3d>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();
  /** The plan moved on screen (drawn again, re-framed or resized): anything placed over it should follow. */
  readonly viewChanged = output<void>();

  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Plan points (millimetres, y north) in CSS pixels from the view's top-left, with the view's size: where the action
   * ring goes (ADR-133). Null before the plan is on screen.
   */
  project(points: readonly { x: number; y: number }[]): {
    points: { x: number; y: number }[];
    width: number;
    height: number;
  } | null {
    const host = this.host.nativeElement;
    const matrix = this.svg().nativeElement.getScreenCTM?.();
    if (!matrix) return null;
    const box = host.getBoundingClientRect();
    return {
      points: points.map((p) => ({
        x: matrix.a * p.x + matrix.c * -p.y + matrix.e - box.left,
        y: matrix.b * p.x + matrix.d * -p.y + matrix.f - box.top,
      })),
      width: host.clientWidth,
      height: host.clientHeight,
    };
  }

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
  /** The dimension line being drawn or moved, before it is committed. */
  protected readonly draft = signal<{ id: string | null; a: Point; b: Point } | null>(null);
  protected readonly selectedMeasure = signal<string | null>(null);
  /** The wall being drawn: from its start to the pointer, snapped. */
  protected readonly wallDraft = signal<{
    a: Point;
    b: Point;
    length: number;
    text: string;
    snapped: 'corner' | 'wall' | 'grid';
  } | null>(null);

  constructor() {
    // Drawing ends (Esc, the Build button, another tool): drop the wall in progress.
    effect(() => {
      if (!this.drawingWalls()) this.wallDraft.set(null);
    });
    // Once a new framing or scene is on screen, and whenever the view is resized, say so.
    afterRenderEffect(() => {
      this.viewBox();
      this.scene();
      this.geometry();
      this.viewChanged.emit();
    });
    if (typeof ResizeObserver !== 'undefined') {
      const resize = new ResizeObserver(() => this.viewChanged.emit());
      resize.observe(this.host.nativeElement);
      inject(DestroyRef).onDestroy(() => resize.disconnect());
    }
  }

  /**
   * The framing while a wall is dragged: held still, because re-framing to the growing room would move the plan under
   * the pointer and turn the drag into a tug of war (the wall then went the wrong way).
   */
  private readonly heldBounds = signal<{ minX: number; maxX: number; minY: number; maxY: number } | null>(
    null,
  );

  private readonly bounds = computed(() => {
    const held = this.heldBounds();
    if (held) return held;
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

  /**
   * Small squares over the whole view, like the ground in 3D (ADR-135): a fine line every 250 mm (500 mm or 1 m in
   * bigger rooms, so there are never too many) and a stronger one every metre. It reaches well past the room, so a
   * wide or tall view has no bare edges.
   */
  protected readonly grid = computed(() => {
    const b = this.bounds();
    const span = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const step = span <= 10_000 ? 250 : span <= 20_000 ? 500 : 1000;
    const reach = MARGIN_MM + span * 1.5;
    const x0 = Math.floor((b.minX - reach) / 1000) * 1000;
    const x1 = Math.ceil((b.maxX + reach) / 1000) * 1000;
    const y0 = Math.floor((b.minY - reach) / 1000) * 1000;
    const y1 = Math.ceil((b.maxY + reach) / 1000) * 1000;
    const lines: [number, number, number, number, boolean][] = [];
    for (let x = x0; x <= x1; x += step) lines.push([x, -y1, x, -y0, x % 1000 === 0]);
    for (let y = y0; y <= y1; y += step) lines.push([x0, -y, x1, -y, y % 1000 === 0]);
    return lines;
  });

  protected readonly floorPoints = computed(() =>
    this.geometry()
      .corners.map((c) => `${c.x},${-c.y}`)
      .join(' '),
  );

  protected readonly walls = computed(() => {
    const thickness = new Map(this.geometry().walls.map((w) => [w.id, w.thicknessMm]));
    return roomWalls(this.geometry()).map((w, i) => {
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
        outward: w.outward,
        name: `Wall ${i + 1}, ${formatLength(w.length, this.units())}`,
        thickness: t,
        offset: `translate(${dx},${dy})`,
        length: formatLength(w.length, this.units()),
        label: { x: lx, y: ly, rotate: `rotate(${Math.round(angle * 10) / 10} ${lx} ${ly})` },
      };
    });
  });

  /** Interior walls (ADR-130), solid like the room's walls. */
  protected readonly interiorWalls = computed(() =>
    (this.geometry().interiorWalls ?? []).map((w, i) => ({
      id: w.id,
      name: `Inside wall ${i + 1}, ${formatLength(Math.hypot(w.to.x - w.from.x, w.to.y - w.from.y), this.units())}`,
      points: interiorWallOutline(w)
        .map((p) => `${p.x},${-p.y}`)
        .join(' '),
    })),
  );

  /** Doors, windows and passages drawn as on the floor-plan editor (ADR-123). */
  protected readonly openings = computed(() => {
    const frames = new Map(wallFrames(this.geometry()).map((f) => [f.wall.id, f]));
    return this.geometry().openings.flatMap((o) => {
      const frame = frames.get(o.wallId);
      if (!frame) return [];
      const symbol = openingSymbol(o, frame);
      return [
        {
          id: o.id,
          name: `${openingLabel(this.geometry(), o)} in wall ${frame.index + 1}`,
          along: { x: frame.ux, y: frame.uy },
          offsetMm: o.offsetMm,
          window: o.type === 'window',
          gap: symbol.gap.map((p) => `${p.x},${-p.y}`).join(' '),
          lines: symbol.lines.map(([a, b]) => [a.x, -a.y, b.x, -b.y] as const),
          arcs: symbol.arcs.map(svgArcPath),
          dashed: symbol.dashed.map(([a, b]) => [a.x, -a.y, b.x, -b.y] as const),
        },
      ];
    });
  });

  /** The design's dimension lines (ADR-126), with the one being drawn or moved in place of its saved self. */
  protected readonly measures = computed(() => {
    const draft = this.draft();
    const saved = (this.scene().measures ?? []).map((m) =>
      draft && draft.id === m.id ? { ...draft, id: m.id } : m,
    );
    const all = draft && draft.id === null ? [...saved, { ...draft, id: '' }] : saved;
    const tick = this.fontSize() * 0.35;
    return all.map((m) => {
      const length = Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y);
      const ux = length ? (m.b.x - m.a.x) / length : 1;
      const uy = length ? (m.b.y - m.a.y) / length : 0;
      // Ticks across each end, and the label just off the middle on the left of a to b (turned to read upright).
      const nx = -uy;
      const ny = ux;
      let angle = (Math.atan2(-(m.b.y - m.a.y), m.b.x - m.a.x) * 180) / Math.PI;
      if (angle >= 90) angle -= 180;
      if (angle < -90) angle += 180;
      const lx = (m.a.x + m.b.x) / 2 + nx * this.fontSize() * 0.6;
      const ly = -((m.a.y + m.b.y) / 2 + ny * this.fontSize() * 0.6);
      // The remove button sits just past the line's end, clear of its length and of the walls' own labels.
      const remove = { x: m.b.x + ux * this.fontSize() * 1.1, y: -(m.b.y + uy * this.fontSize() * 1.1) };
      const text = formatLength(Math.round(length), this.units());
      return {
        id: m.id,
        a: { x: m.a.x, y: -m.a.y },
        b: { x: m.b.x, y: -m.b.y },
        ticks: [m.a, m.b].map(
          (p) => [p.x - nx * tick, -(p.y - ny * tick), p.x + nx * tick, -(p.y + ny * tick)] as const,
        ),
        text,
        remove,
        label: { x: lx, y: ly, rotate: `rotate(${Math.round(angle * 10) / 10} ${lx} ${ly})` },
        selected: !this.picture() && m.id !== '' && m.id === this.selectedMeasure(),
      };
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
    // The nearer of the wall and the nearest furniture straight ahead of each face (PLAN 17.5).
    const walls = wallClearances(item, this.geometry());
    const others = itemClearances(item, this.scene());
    const nearer = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
    const clear = {
      back: nearer(walls.back, others.back),
      front: nearer(walls.front, others.front),
      right: nearer(walls.right, others.right),
      left: nearer(walls.left, others.left),
    };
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
    // With the dimension-line tool on, a press on furniture starts a line (it snaps to the item's corners); while
    // drawing walls it places a wall end.
    if (!this.interactive() || this.measuring() || this.drawingWalls()) return;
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
      client: { x: event.clientX, y: event.clientY },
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
    if (this.drawingWalls() && event.button === 0) {
      this.drawClick(event);
      return;
    }
    if (this.measuring() && event.button === 0) {
      const p = this.planPoint(event);
      if (!p) return;
      const a = this.snap(p);
      this.svg().nativeElement.setPointerCapture?.(event.pointerId);
      this.selectedMeasure.set(null);
      this.gesture = {
        pointerId: event.pointerId,
        kind: 'measure',
        id: '',
        offset: a,
        start: p,
        moved: false,
      };
      return;
    }
    if ((event.target as Element).classList?.contains('floor')) {
      this.roomClicked.emit();
      return;
    }
    if (event.target === this.svg().nativeElement || (event.target as Element).closest('g[aria-hidden]')) {
      this.selected.emit(null);
    }
  }

  protected onWallDown(event: PointerEvent, wall: { id: string; outward: Point }): void {
    // A click selects the wall; with Build open, a drag moves it.
    if (!this.interactive() || this.measuring() || event.button > 0) return;
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    // The selection stays: clearing it would close the item panel and shift the plan under the pointer.
    this.heldBounds.set(this.bounds());
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'wall',
      id: wall.id,
      offset: wall.outward,
      start: p,
      client: { x: event.clientX, y: event.clientY },
      moved: false,
    };
  }

  /** A press on a door or window: a click selects it; with Build open or it selected, a drag slides it along. */
  protected onOpeningDown(
    event: PointerEvent,
    opening: { id: string; along: Point; offsetMm: number },
  ): void {
    if (!this.interactive() || this.measuring() || event.button > 0) return;
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.heldBounds.set(this.bounds());
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'opening',
      id: opening.id,
      offset: opening.along,
      start: p,
      client: { x: event.clientX, y: event.clientY },
      moved: false,
      lastOffset: opening.offsetMm,
      baseOffset: opening.offsetMm,
    };
  }

  /** Enter selects a focused door or window; arrows along its wall move it 10 mm (100 mm with Shift). */
  protected onOpeningKey(
    event: KeyboardEvent,
    opening: { id: string; along: Point; offsetMm: number },
  ): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.openingSelected.emit(opening.id);
      return;
    }
    const d = ARROWS[event.key];
    if (!d || !this.canMove(opening.id)) return;
    const along = d.x * opening.along.x + d.y * opening.along.y;
    if (Math.abs(along) < 0.5) return;
    event.preventDefault();
    const offsetMm = opening.offsetMm + (event.shiftKey ? 100 : 10) * Math.sign(along);
    for (const phase of ['move', 'end'] as const) this.openingMoved.emit({ id: opening.id, offsetMm, phase });
  }

  /** Walls, doors and windows move with Build open, or once selected (ADR-132). */
  private canMove(id: string): boolean {
    return this.roomEditing() || id === this.selectedWallId() || id === this.selectedOpeningId();
  }

  /** A press on an interior wall: a click selects it, a drag (Build open) moves it. */
  protected onInteriorDown(event: PointerEvent, id: string): void {
    if (!this.interactive() || this.measuring() || event.button > 0) return;
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.heldBounds.set(this.bounds());
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'interior',
      id,
      offset: { x: 0, y: 0 },
      start: p,
      client: { x: event.clientX, y: event.clientY },
      moved: false,
    };
  }

  /** Enter selects a focused interior wall; with Build open, arrow keys move it 10 mm (100 mm with Shift). */
  protected onInteriorKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.wallSelected.emit(id);
      return;
    }
    const d = ARROWS[event.key];
    if (!d || !this.canMove(id)) return;
    event.preventDefault();
    const step = event.shiftKey ? 100 : 10;
    for (const phase of ['move', 'end'] as const) {
      this.interiorWallMoved.emit({ id, dx: d.x * step, dy: d.y * step, phase });
    }
  }

  /** Arrow keys move a focused wall out or in along the arrow nearest its normal: 10 mm, 100 mm with Shift. */
  protected onWallKey(event: KeyboardEvent, wall: { id: string; outward: Point }): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.wallSelected.emit(wall.id);
      return;
    }
    if (!this.canMove(wall.id)) return;
    const arrows: Record<string, Point> = {
      ArrowUp: { x: 0, y: 1 },
      ArrowDown: { x: 0, y: -1 },
      ArrowRight: { x: 1, y: 0 },
      ArrowLeft: { x: -1, y: 0 },
    };
    const d = arrows[event.key];
    if (!d) return;
    const along = d.x * wall.outward.x + d.y * wall.outward.y;
    if (Math.abs(along) < 0.5) return;
    event.preventDefault();
    const step = (event.shiftKey ? 100 : 10) * Math.sign(along);
    this.wallMoved.emit({ wallId: wall.id, offsetMm: step, phase: 'move' });
    this.wallMoved.emit({ wallId: wall.id, offsetMm: step, phase: 'end' });
  }

  protected onMeasureDown(event: PointerEvent, id: string): void {
    if (!this.measuring() || !id) return;
    event.stopPropagation();
    this.selectedMeasure.set(id);
  }

  protected onMeasureEndDown(event: PointerEvent, id: string, end: 0 | 1): void {
    if (!this.measuring()) return;
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.selectedMeasure.set(id);
    this.gesture = {
      pointerId: event.pointerId,
      kind: 'measure-end',
      id,
      offset: { x: end, y: 0 },
      start: p,
      moved: false,
    };
  }

  protected onMeasureKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      this.selectedMeasure.set(null);
      this.measureRemoved.emit(id);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selectedMeasure.set(id);
    }
  }

  protected removeSelectedMeasure(event: Event, id: string): void {
    event.stopPropagation();
    this.selectedMeasure.set(null);
    this.measureRemoved.emit(id);
  }

  private snap(p: Point): Point {
    return snapMeasurePoint(p, this.geometry(), this.scene(), this.fontSize() * 0.8).point;
  }

  /** A click while drawing: the first starts a wall, the next ends it and starts another from there. */
  private drawClick(event: PointerEvent): void {
    const raw = this.planPoint(event);
    if (!raw) return;
    const draft = this.wallDraft();
    const end = snapDrawPoint(this.geometry(), raw, draft?.a ?? null, this.fontSize() * 0.8, event.shiftKey);
    if (draft && Math.hypot(end.point.x - draft.a.x, end.point.y - draft.a.y) >= 100) {
      this.wallDrawn.emit({ from: draft.a, to: end.point });
    }
    if (!draft || Math.hypot(end.point.x - draft.a.x, end.point.y - draft.a.y) >= 100) {
      this.wallDraft.set({ a: end.point, b: end.point, length: 0, text: '', snapped: end.snapped });
    }
  }

  /**
   * A double-click stops drawing. (Chrome leaves `detail` at 0 on pointer events, so the click count can't come from
   * pointerdown; its two presses at one spot add nothing, as a wall needs 100 mm.)
   */
  protected onDoubleClick(): void {
    if (!this.drawingWalls()) return;
    this.wallDraft.set(null);
    this.drawingDone.emit();
  }

  /** While drawing, the wall in progress follows the pointer, with its length. */
  private drawMove(event: PointerEvent): void {
    const draft = this.wallDraft();
    const raw = draft ? this.planPoint(event) : null;
    if (!draft || !raw) return;
    const end = snapDrawPoint(this.geometry(), raw, draft.a, this.fontSize() * 0.8, event.shiftKey);
    const length = Math.hypot(end.point.x - draft.a.x, end.point.y - draft.a.y);
    this.wallDraft.set({
      a: draft.a,
      b: end.point,
      length,
      text: formatLength(length, this.units()),
      snapped: end.snapped,
    });
  }

  protected onPointerMove(event: PointerEvent): void {
    if (this.drawingWalls()) {
      this.drawMove(event);
      return;
    }
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    const p = this.planPoint(event);
    if (!p) return;
    if (!g.moved && !this.pastSlop(event, g, p)) return;
    // Walls and openings move with Build open or once selected; otherwise a press just selects.
    if ((g.kind === 'wall' || g.kind === 'interior' || g.kind === 'opening') && !this.canMove(g.id)) return;
    g.moved = true;
    this.dragging.set(true);
    if (g.kind === 'wall') {
      // Measured from how far the pointer moved on screen, so a layout change during the drag can't skew it.
      const d = this.planDelta(event.clientX - (g.client?.x ?? 0), event.clientY - (g.client?.y ?? 0));
      const offset = Math.round((d.x * g.offset.x + d.y * g.offset.y) / 10) * 10;
      g.lastOffset = offset;
      this.wallMoved.emit({ wallId: g.id, offsetMm: offset, phase: 'move' });
    } else if (g.kind === 'opening') {
      const d = this.planDelta(event.clientX - (g.client?.x ?? 0), event.clientY - (g.client?.y ?? 0));
      const offset = Math.round(((g.baseOffset ?? 0) + d.x * g.offset.x + d.y * g.offset.y) / 10) * 10;
      g.lastOffset = offset;
      this.openingMoved.emit({ id: g.id, offsetMm: offset, phase: 'move' });
    } else if (g.kind === 'interior') {
      const d = this.planDelta(event.clientX - (g.client?.x ?? 0), event.clientY - (g.client?.y ?? 0));
      const moved = { x: Math.round(d.x / 10) * 10, y: Math.round(d.y / 10) * 10 };
      g.lastMove = moved;
      this.interiorWallMoved.emit({ id: g.id, dx: moved.x, dy: moved.y, phase: 'move' });
    } else if (g.kind === 'measure') {
      this.draft.set({ id: null, a: g.offset, b: this.snap(p) });
    } else if (g.kind === 'measure-end') {
      const m = this.scene().measures?.find((x) => x.id === g.id);
      if (m) {
        const moved = this.snap(p);
        this.draft.set(g.offset.x === 0 ? { id: g.id, a: moved, b: m.b } : { id: g.id, a: m.a, b: moved });
      }
    } else if (g.kind === 'drag') {
      this.dragged.emit({ id: g.id, centre: { x: p.x + g.offset.x, y: p.y + g.offset.y }, phase: 'move' });
    } else {
      const item = this.scene().items.find((i) => i.id === g.id);
      if (!item) return;
      // At rotation 0 the handle sits behind the item (plan +y, 90 degrees).
      const angle = (Math.atan2(p.y - item.position.y, p.x - item.position.x) * 180) / Math.PI - 90;
      this.rotated.emit({ id: g.id, degrees: angle, phase: 'move', free: event.shiftKey });
    }
  }

  /**
   * Whether a press has moved far enough to drag. Furniture is measured on the screen, little for a mouse, so it starts
   * with the pointer; the rest by the plan's scale.
   */
  private pastSlop(event: PointerEvent, g: Gesture, p: Point): boolean {
    if (g.kind === 'drag' && g.client)
      return (
        Math.hypot(event.clientX - g.client.x, event.clientY - g.client.y) >
        (event.pointerType === 'touch' ? 6 : 3)
      );
    return Math.hypot(p.x - g.start.x, p.y - g.start.y) >= this.fontSize() * 0.4;
  }

  protected onPointerUp(event: PointerEvent): void {
    const g = this.gesture;
    if (!g || g.pointerId !== event.pointerId) return;
    this.gesture = null;
    this.dragging.set(false);
    if (
      g.kind === 'wall' ||
      g.kind === 'interior' ||
      g.kind === 'opening' ||
      g.kind === 'measure' ||
      g.kind === 'measure-end'
    ) {
      const draft = this.draft();
      this.draft.set(null);
      this.heldBounds.set(null);
      if (!g.moved) {
        if (event.type !== 'pointercancel') {
          if (g.kind === 'wall' || g.kind === 'interior') this.wallSelected.emit(g.id);
          if (g.kind === 'opening') this.openingSelected.emit(g.id);
        }
        return;
      }
      if (g.kind === 'opening') {
        this.openingMoved.emit({ id: g.id, offsetMm: g.lastOffset ?? 0, phase: 'end' });
        return;
      }
      if (g.kind === 'wall') this.wallMoved.emit({ wallId: g.id, offsetMm: g.lastOffset ?? 0, phase: 'end' });
      else if (g.kind === 'interior') {
        const m = g.lastMove ?? { x: 0, y: 0 };
        this.interiorWallMoved.emit({ id: g.id, dx: m.x, dy: m.y, phase: 'end' });
      } else if (draft && event.type !== 'pointercancel') this.measured.emit(draft);
      return;
    }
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

  /** A screen-pixel movement in plan millimetres (y up). */
  private planDelta(dx: number, dy: number): Point {
    const matrix = this.svg().nativeElement.getScreenCTM?.();
    if (!matrix) return { x: 0, y: 0 };
    const m = matrix.inverse();
    return { x: m.a * dx + m.c * dy, y: -(m.b * dx + m.d * dy) };
  }

  private planPoint(event: { clientX: number; clientY: number }): Point | null {
    const svg = this.svg().nativeElement;
    const matrix = svg.getScreenCTM?.();
    if (!matrix) return null;
    // Screen to SVG units by the inverse matrix's affine terms (no DOMPoint needed).
    const m = matrix.inverse();
    const x = m.a * event.clientX + m.c * event.clientY + m.e;
    const y = m.b * event.clientX + m.d * event.clientY + m.f;
    return { x: Math.round(x), y: Math.round(-y) };
  }
}

/** Plan position and counter-clockwise rotation as an SVG transform (y flipped, so the angle flips too). */
function transformOf(item: SceneItem): string {
  return `translate(${item.position.x},${-item.position.y}) rotate(${-item.rotationDeg})`;
}
