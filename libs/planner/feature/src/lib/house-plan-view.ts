import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  formatLength,
  GARDEN,
  type GardenKind,
  type HouseDocument,
  type HouseRoom,
  interiorWallLength,
  interiorWallOutline,
  type LengthUnits,
  lineLength,
  openingName,
  placedPolygon,
  type Point,
  pointAlong,
  poolOutline,
  stairArrow,
  stairPlan,
  toHouse,
  wallPieces,
  type WallPiece,
} from '@spacecraft/planner/engine';
import type { CatalogueItemResponse, SceneItem } from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE } from './design-view-3d';
import type { HouseEditorSelection } from './house-editor.store';
import type { HouseGesture3d } from './house-view-3d';
import { snapWallPoint } from './house-wall-draw';
import { rasteriseSvg } from './image-export';
import { FENCE_NAMES, MATERIAL_COLOURS, PATH_NAMES, SURFACE_NAMES } from './outdoor-names';

/** A drag step from the plan: the 3D view's gestures, plus moving a stair. */
export type HousePlanGesture =
  | HouseGesture3d
  | {
      /** A wall drawn inside a room, moved by house mm. */
      readonly kind: 'inside-wall';
      readonly roomId: string;
      readonly wallId: string;
      readonly dx: number;
      readonly dy: number;
      readonly phase: 'move' | 'end';
    }
  | {
      readonly kind: 'stair';
      readonly stairId: string;
      readonly x: number;
      readonly y: number;
      readonly phase: 'move' | 'end';
    }
  | {
      readonly kind: 'plot-corner';
      readonly index: number;
      readonly at: Point;
      readonly phase: 'move' | 'end';
    }
  | {
      readonly kind: 'plot-side';
      readonly index: number;
      readonly byMm: number;
      readonly phase: 'move' | 'end';
    }
  | { readonly kind: 'height'; readonly id: string; readonly at: Point; readonly phase: 'move' | 'end' }
  | {
      readonly kind: 'garden';
      readonly gardenKind: GardenKind;
      readonly id: string;
      readonly dx: number;
      readonly dy: number;
      readonly phase: 'move' | 'end';
    };

/**
 * A drawing tool running in the plan (PLAN section 21): each click adds a point (snapped to 100 mm and, on a line or
 * outline, squared up with the point before); a point tool takes one click. A wall snaps to its room instead (corners,
 * walls, 15 degree steps, 10 mm) and is made at its second click. The editor holds the points (`draft`).
 */
export interface PlanDrawing {
  readonly mode: 'line' | 'outline' | 'point' | 'wall';
  /** What the user is drawing, spoken with the plan's label. */
  readonly prompt: string;
}

/** A floor plan image shown under the ground floor while the plot is traced (PLAN section 21.2). */
export interface PlanBackdrop {
  readonly href: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly rotation: number;
  readonly mmPerPixel: number;
}

/**
 * The SVG transform drawing the image's pixels at their plan millimetres (the plan's top-left at 0,0, y down, which is
 * the plan view's own frame): turned clockwise by the rotation, then scaled, as the engine's pixelToPlan.
 */
export function backdropTransform(b: PlanBackdrop): string {
  const s = b.mmPerPixel;
  const w = b.widthPx * s;
  const h = b.heightPx * s;
  switch (b.rotation) {
    case 90:
      return `matrix(0 ${s} ${-s} 0 ${h} 0)`;
    case 180:
      return `matrix(${-s} 0 0 ${-s} ${w} ${h})`;
    case 270:
      return `matrix(0 ${-s} ${s} 0 0 ${w})`;
    default:
      return `matrix(${s} 0 0 ${s} 0 0)`;
  }
}

/** A drawing click snapped to 100 mm, and squared up with `previous` when within 8 degrees of north or east. */
export function snapDrawPoint(p: Point, previous: Point | null): Point {
  const snapped = { x: Math.round(p.x / 100) * 100, y: Math.round(p.y / 100) * 100 };
  if (!previous) return snapped;
  const dx = snapped.x - previous.x;
  const dy = snapped.y - previous.y;
  const angle = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 90;
  if (angle < 8 || angle > 82) {
    return Math.abs(dx) >= Math.abs(dy) ? { x: snapped.x, y: previous.y } : { x: previous.x, y: snapped.y };
  }
  return snapped;
}

/** How each fence style is drawn: line width in pixels, dashes, and a fixed colour where it has no paint. */
const FENCE_LOOK: Record<string, { width: number; dashes: string | null; colour: string | null }> = {
  picket: { width: 4, dashes: '2 1.5', colour: null },
  panel: { width: 5, dashes: null, colour: null },
  'post-and-rail': { width: 3, dashes: '8 3', colour: null },
  wire: { width: 2, dashes: '4 3', colour: '#6f7377' },
  'brick-wall': { width: 6, dashes: null, colour: '#a0583d' },
  'stone-wall': { width: 7, dashes: null, colour: '#8d8a84' },
  hedge: { width: 10, dashes: null, colour: '#5f8a4e' },
};

const MARGIN_MM = 1200;
/** How far a press travels before it drags, in CSS pixels: a finger never lands quite still. */
const TAP_SLOP_PX = { touch: 6, other: 3 } as const;

interface Drag {
  readonly pointerId: number;
  readonly kind:
    'item' | 'room' | 'wall' | 'inside-wall' | 'stair' | 'plot-corner' | 'plot-side' | 'height' | 'garden';
  readonly gardenKind?: GardenKind;
  readonly startClient: Point;
  readonly start: Point;
  /** Item: pointer-to-centre offset. Stair: its centre at the start. */
  readonly offset: Point;
  readonly roomId: string;
  readonly id: string;
  readonly normal: Point;
  moved: boolean;
  last: Point;
}

const pts = (points: readonly Point[]): string =>
  points.map((p) => `${Math.round(p.x)},${Math.round(-p.y)}`).join(' ');

function polygonArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function centroid(points: readonly Point[]): Point {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

const along = (p: Point, n: Point, d: number): Point => ({ x: p.x + n.x * d, y: p.y + n.y * d });

/**
 * One floor of the house from above (PLAN section 20.1): its rooms, walls (a wall two rooms share drawn once),
 * doors and windows, furniture and stairs, with the floor below faded behind it. Click a room's floor, a wall, an
 * item or a stair to select it; drag an item into any room, drag the selected room, wall or stair to move it; drop
 * a catalogue card to place it. Everything is in house millimetres, y north.
 */
@Component({
  selector: 'sc-house-plan-view',
  host: { '[class.static]': '!interactive()' },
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
    .below {
      fill: none;
      stroke: var(--sc-color-text-muted);
      stroke-width: 1;
      stroke-dasharray: 6 4;
      vector-effect: non-scaling-stroke;
      opacity: 0.6;
    }
    .floor {
      fill: color-mix(in srgb, var(--sc-color-surface-sunken) 70%, var(--sc-color-surface));
      cursor: pointer;
    }
    .floor--selected {
      fill: color-mix(in srgb, var(--sc-color-accent) 18%, var(--sc-color-surface));
      cursor: move;
    }
    .floor:focus-visible {
      outline: none;
      stroke: var(--sc-color-accent-strong);
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    .wall {
      fill: var(--sc-color-text);
      cursor: pointer;
    }
    .wall--shared {
      fill: color-mix(in srgb, var(--sc-color-text) 80%, var(--sc-color-surface));
    }
    .wall--selected {
      fill: var(--sc-color-accent-strong);
      cursor: move;
    }
    .opening-target:focus-visible .wall--inside {
      fill: var(--sc-color-accent-strong);
    }
    .opening {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-text);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }
    .opening--window {
      fill: color-mix(in srgb, var(--sc-color-accent) 25%, var(--sc-color-surface));
    }
    /* Where a wall was removed: only its outline, dashed. */
    .opening--removed {
      fill: transparent;
      stroke-dasharray: 6 4;
    }
    .wall:focus-visible {
      outline: none;
      fill: var(--sc-color-accent-strong);
    }
    .opening-target {
      cursor: pointer;
    }
    .opening-target:focus-visible {
      outline: none;
    }
    /* A wall is a few pixels thick on screen: the target reaches past it, so a door can be clicked or tapped. */
    .opening-hit {
      fill: transparent;
      stroke: transparent;
      stroke-width: 16;
      vector-effect: non-scaling-stroke;
      pointer-events: all;
    }
    .opening-target--selected .opening,
    .opening-target:focus-visible .opening {
      fill: var(--sc-color-accent-soft);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 3;
    }
    .room-label {
      font-family: var(--sc-font-sans, sans-serif);
      fill: var(--sc-color-text);
      pointer-events: none;
    }
    .room-label__area {
      fill: var(--sc-color-text-muted);
    }
    .item rect {
      fill: color-mix(in srgb, var(--sc-color-surface) 80%, transparent);
      stroke: var(--sc-color-text);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .item .front {
      stroke: var(--sc-color-text);
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    .item {
      cursor: move;
    }
    .item--selected rect {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 3;
    }
    .item--warned rect {
      stroke: var(--sc-color-danger);
      stroke-dasharray: 6 3;
    }
    .item:focus-visible {
      outline: none;
    }
    .item:focus-visible rect {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 4;
    }
    .item text {
      font-family: var(--sc-font-sans, sans-serif);
      fill: var(--sc-color-text);
      pointer-events: none;
    }
    .stair {
      cursor: pointer;
    }
    .stair polygon {
      fill: color-mix(in srgb, var(--sc-color-surface) 60%, var(--sc-color-surface-sunken));
      stroke: var(--sc-color-text);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }
    .stair--selected polygon {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
    }
    .stair .stair-way {
      fill: none;
      stroke: var(--sc-color-text);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .stair .stair-way--head {
      fill: var(--sc-color-text);
    }
    .hole {
      fill: none;
      stroke: var(--sc-color-text-muted);
      stroke-dasharray: 8 4;
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }
    .railing {
      stroke: var(--sc-color-text);
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    :host(.static) svg {
      pointer-events: none;
    }
    .plot {
      stroke: none;
    }
    .plot--faded {
      opacity: 0.35;
    }
    .backdrop {
      opacity: 0.55;
      pointer-events: none;
    }
    .cover--grass {
      fill: #dde9d0;
    }
    .cover--soil {
      fill: #e3d5c2;
    }
    .cover--sand {
      fill: #f0e6cc;
    }
    .cover--rock {
      fill: #d6d3cd;
    }
    .plot-edge {
      fill: none;
      stroke: #5a6b5b;
      stroke-width: 2;
      stroke-dasharray: 10 5;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .plot-edge--selected {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 3;
    }
    .plot-side {
      stroke: transparent;
      stroke-width: 16;
      vector-effect: non-scaling-stroke;
      cursor: pointer;
    }
    .plot-side--selected {
      cursor: move;
    }
    .handle {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
      cursor: move;
    }
    .handle--add {
      fill: var(--sc-color-accent-strong);
      stroke: var(--sc-color-surface);
      cursor: copy;
    }
    .side-length {
      font-family: var(--sc-font-sans, sans-serif);
      fill: #3f4d40;
      pointer-events: none;
    }
    .garden {
      cursor: pointer;
    }
    .garden--selected {
      cursor: move;
    }
    .garden:focus-visible {
      outline: none;
    }
    .shape {
      stroke: color-mix(in srgb, var(--sc-color-text) 45%, transparent);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
    }
    .garden--selected .shape,
    .garden:focus-visible .shape {
      stroke: var(--sc-color-accent-strong);
      stroke-width: 3;
    }
    .garden--warned .shape {
      stroke: var(--sc-color-danger);
      stroke-width: 2;
      stroke-dasharray: 6 3;
    }
    .m-lawn {
      fill: #b9d3a1;
    }
    .m-paving-sandstone {
      fill: #e3d3b0;
    }
    .m-paving-slate,
    .m-stepping-stones {
      fill: #9da3a6;
    }
    .m-paving-brick {
      fill: #c98b6b;
    }
    .m-gravel {
      fill: #d8d3c8;
    }
    .m-decking {
      fill: #b8875a;
    }
    .m-concrete {
      fill: #c9c7c2;
    }
    .m-tiles {
      fill: #e8e4dc;
    }
    .m-soil {
      fill: #8b6b4e;
    }
    .m-sand {
      fill: #eadbb4;
    }
    .path {
      fill: none;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    .path--outline {
      fill: none;
      stroke: transparent;
      stroke-width: 3;
      vector-effect: non-scaling-stroke;
    }
    .garden--selected .path--outline,
    .garden:focus-visible .path--outline {
      stroke: var(--sc-color-accent-strong);
    }
    .garden--warned .path--outline {
      stroke: var(--sc-color-danger);
      stroke-dasharray: 6 3;
    }
    .pool-surround {
      fill: none;
      stroke-linejoin: round;
    }
    .water {
      fill: #9ccfe0;
      stroke: #4f8fa6;
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .water--pond {
      fill: #8fbfb0;
    }
    .fence {
      fill: none;
      stroke-linejoin: round;
      vector-effect: non-scaling-stroke;
    }
    .fence-hit {
      fill: none;
      stroke: transparent;
      stroke-width: 16;
      vector-effect: non-scaling-stroke;
    }
    .garden--selected .fence-hit,
    .garden:focus-visible .fence-hit {
      stroke: color-mix(in srgb, var(--sc-color-accent) 35%, transparent);
    }
    .garden--warned .fence-hit {
      stroke: color-mix(in srgb, var(--sc-color-danger) 30%, transparent);
    }
    .gate {
      stroke: var(--sc-color-surface);
      stroke-width: 5;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .gate-mark {
      stroke: var(--sc-color-text);
      stroke-width: 1.5;
      stroke-dasharray: 3 2;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .height {
      cursor: pointer;
    }
    .height circle {
      fill: var(--sc-color-surface);
      stroke: #6b5a3f;
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
    }
    .height--selected circle {
      fill: var(--sc-color-accent-strong);
      stroke: var(--sc-color-accent-strong);
    }
    .height text {
      font-family: var(--sc-font-sans, sans-serif);
      fill: #4d4030;
      pointer-events: none;
    }
    .draw-layer {
      fill: transparent;
      cursor: crosshair;
    }
    .draft {
      fill: color-mix(in srgb, var(--sc-color-accent) 18%, transparent);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
      stroke-dasharray: 8 4;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .draft--line {
      fill: none;
    }
    .draft-length {
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 600;
      fill: var(--sc-color-text);
      stroke: var(--sc-color-surface);
      stroke-width: 4;
      vector-effect: non-scaling-stroke;
      paint-order: stroke;
      pointer-events: none;
    }
    .draft-point {
      fill: var(--sc-color-accent-strong);
      pointer-events: none;
    }
    .empty {
      font-family: var(--sc-font-sans, sans-serif);
      fill: var(--sc-color-text-muted);
    }
  `,
  template: `
    <svg
      #svg
      role="group"
      [attr.viewBox]="viewBox()"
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
            [class.grid--major]="line[4]"
            [attr.x1]="line[0]"
            [attr.y1]="line[1]"
            [attr.x2]="line[2]"
            [attr.y2]="line[3]"
          />
        }
      </g>

      @if (plot(); as pl) {
        <g aria-hidden="true" [class.plot--faded]="pl.faded">
          <polygon [class]="'plot cover--' + pl.cover" [attr.points]="pl.points" />
          @for (a of pl.areas; track a.id) {
            <polygon [class]="'plot cover--' + a.cover" [attr.points]="a.points" />
          }
        </g>
      }

      @if (backdropShown(); as b) {
        <image
          class="backdrop"
          data-testid="plan-backdrop"
          preserveAspectRatio="none"
          [attr.href]="b.href"
          [attr.width]="b.width"
          [attr.height]="b.height"
          [attr.transform]="b.transform"
        />
      }

      @for (g of surfaces(); track g.id) {
        <g
          class="garden"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.garden--selected]="g.selected"
          [class.garden--warned]="g.warned"
          [attr.aria-label]="g.label"
          [attr.aria-pressed]="g.selected"
          [attr.data-garden]="g.id"
          (pointerdown)="onGardenDown($event, 'surfaces', g.id)"
          (keydown.enter)="selectGarden('surfaces', g.id)"
          (keydown.space)="$event.preventDefault(); selectGarden('surfaces', g.id)"
        >
          <polygon [class]="'shape m-' + g.material" [attr.points]="g.points" />
        </g>
      }

      @for (g of pools(); track g.id) {
        <g
          class="garden"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.garden--selected]="g.selected"
          [class.garden--warned]="g.warned"
          [attr.aria-label]="g.label"
          [attr.aria-pressed]="g.selected"
          [attr.data-garden]="g.id"
          (pointerdown)="onGardenDown($event, 'pools', g.id)"
          (keydown.enter)="selectGarden('pools', g.id)"
          (keydown.space)="$event.preventDefault(); selectGarden('pools', g.id)"
        >
          @if (g.surroundMm > 0) {
            <polygon
              class="pool-surround"
              [attr.points]="g.points"
              [attr.stroke-width]="g.surroundMm * 2"
              [style.stroke]="g.surroundColour"
            />
          }
          <polygon class="shape water" [class.water--pond]="g.pond" [attr.points]="g.points" />
        </g>
      }

      @for (g of paths(); track g.id) {
        <g
          class="garden"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.garden--selected]="g.selected"
          [class.garden--warned]="g.warned"
          [attr.aria-label]="g.label"
          [attr.aria-pressed]="g.selected"
          [attr.data-garden]="g.id"
          (pointerdown)="onGardenDown($event, 'paths', g.id)"
          (keydown.enter)="selectGarden('paths', g.id)"
          (keydown.space)="$event.preventDefault(); selectGarden('paths', g.id)"
        >
          <polyline
            class="path"
            [attr.points]="g.points"
            [attr.stroke-width]="g.widthMm"
            [attr.stroke-dasharray]="g.stepping ? g.widthMm * 0.8 + ' ' + g.widthMm * 0.4 : null"
            [style.stroke]="g.colour"
          />
          <polyline class="path--outline" [attr.points]="g.points" />
        </g>
      }

      <g aria-hidden="true">
        @for (p of below(); track $index) {
          <polygon class="below" [attr.points]="p" />
        }
      </g>

      @for (r of rooms(); track r.room.id) {
        <polygon
          class="floor"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.floor--selected]="r.selected"
          [attr.points]="r.points"
          [attr.aria-label]="r.room.name + ', ' + r.area + (r.selected ? ', selected' : '')"
          [attr.aria-pressed]="r.selected"
          [attr.data-room]="r.room.id"
          (pointerdown)="onRoomDown($event, r.room)"
          (keydown.enter)="select({ kind: 'room', roomId: r.room.id })"
          (keydown.space)="$event.preventDefault(); select({ kind: 'room', roomId: r.room.id })"
        />
      }

      @for (s of stairs(); track s.id) {
        <g
          class="stair"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.stair--selected]="s.selected"
          [attr.aria-label]="'Stair up to ' + s.to + (s.selected ? ', selected' : '')"
          (pointerdown)="onStairDown($event, s.id)"
          (keydown.enter)="select({ kind: 'stair', stairId: s.id })"
        >
          @for (t of s.treads; track $index) {
            <polygon [attr.points]="t" />
          }
          <polyline class="stair-way" [attr.points]="s.way" />
          <polygon class="stair-way stair-way--head" [attr.points]="s.head" />
        </g>
      }
      <g aria-hidden="true">
        @for (h of holes(); track $index) {
          <polygon class="hole" [attr.points]="h.points" />
          @for (r of h.railings; track $index) {
            <line class="railing" [attr.x1]="r[0]" [attr.y1]="r[1]" [attr.x2]="r[2]" [attr.y2]="r[3]" />
          }
        }
      </g>

      @for (w of walls(); track w.key) {
        @if (!w.piece.open) {
          <polygon
            class="wall"
            [class.wall--shared]="w.piece.kind === 'shared'"
            [class.wall--selected]="w.selected"
            [attr.role]="interactive() ? 'button' : null"
            [attr.tabindex]="interactive() ? 0 : null"
            [attr.aria-label]="w.label"
            [attr.aria-pressed]="interactive() ? w.selected : null"
            [attr.points]="w.points"
            [attr.data-wall]="w.piece.roomId + '/' + w.piece.wallId"
            (pointerdown)="onWallDown($event, w.piece)"
            (keydown.enter)="selectWall(w.piece)"
            (keydown.space)="$event.preventDefault(); selectWall(w.piece)"
          />
        }
      }
      @for (w of insideWalls(); track w.key) {
        <g
          class="opening-target"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [attr.aria-label]="w.label"
          [attr.aria-pressed]="w.selected"
          [attr.data-inside-wall]="w.wallId"
          (pointerdown)="onInsideWallDown($event, w.roomId, w.wallId)"
          (keydown.enter)="selectInsideWall(w.roomId, w.wallId)"
          (keydown.space)="$event.preventDefault(); selectInsideWall(w.roomId, w.wallId)"
        >
          <polygon class="opening-hit" [attr.points]="w.points" />
          <polygon class="wall wall--inside" [class.wall--selected]="w.selected" [attr.points]="w.points" />
        </g>
      }
      <!-- After every wall, so no wall lies over a door's target. -->
      @for (w of walls(); track w.key) {
        @for (o of w.openings; track $index) {
          <g
            class="opening-target"
            [class.opening-target--selected]="o.selected"
            [attr.role]="interactive() ? 'button' : null"
            [attr.tabindex]="interactive() ? 0 : null"
            [attr.aria-label]="o.label"
            [attr.aria-pressed]="o.selected"
            [attr.data-opening]="o.openingId"
            (pointerdown)="onOpeningDown($event, o.roomId, o.openingId)"
            (keydown.enter)="select({ kind: 'opening', roomId: o.roomId, openingId: o.openingId })"
            (keydown.space)="
              $event.preventDefault(); select({ kind: 'opening', roomId: o.roomId, openingId: o.openingId })
            "
          >
            <polygon class="opening-hit" [attr.points]="o.points" />
            <polygon
              class="opening"
              [class.opening--window]="o.window"
              [class.opening--removed]="o.removed"
              [attr.points]="o.points"
            />
          </g>
        }
      }

      @for (r of rooms(); track r.room.id) {
        <text
          class="room-label"
          text-anchor="middle"
          [attr.x]="r.label.x"
          [attr.y]="-r.label.y"
          [attr.font-size]="fontSize()"
          aria-hidden="true"
        >
          {{ r.room.name }}
          <tspan class="room-label__area" [attr.x]="r.label.x" [attr.dy]="fontSize() * 1.2">
            {{ r.area }}
          </tspan>
        </text>
      }

      @for (v of items(); track v.key) {
        <g
          class="item"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.item--selected]="v.selected"
          [class.item--warned]="v.warned"
          [attr.transform]="v.transform"
          [attr.aria-label]="
            v.name +
            ' in ' +
            v.roomName +
            (v.item.locked ? ', locked' : '') +
            (v.warned ? ', needs attention' : '')
          "
          [attr.aria-pressed]="v.selected"
          (pointerdown)="onItemDown($event, v.roomId, v.item)"
          (keydown.enter)="select({ kind: 'item', roomId: v.roomId, itemId: v.item.id })"
          (keydown.space)="
            $event.preventDefault(); select({ kind: 'item', roomId: v.roomId, itemId: v.item.id })
          "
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
              text-anchor="middle"
              dominant-baseline="middle"
              [attr.font-size]="fontSize() * 0.8"
              [attr.transform]="v.textTurn"
            >
              {{ v.name }}
            </text>
          }
        </g>
      }

      @for (g of fences(); track g.id) {
        <g
          class="garden"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.garden--selected]="g.selected"
          [class.garden--warned]="g.warned"
          [attr.aria-label]="g.label"
          [attr.aria-pressed]="g.selected"
          [attr.data-garden]="g.id"
          (pointerdown)="onGardenDown($event, 'fences', g.id)"
          (keydown.enter)="selectGarden('fences', g.id)"
          (keydown.space)="$event.preventDefault(); selectGarden('fences', g.id)"
        >
          <polyline class="fence-hit" [attr.points]="g.points" />
          <polyline
            class="fence"
            [attr.points]="g.points"
            [attr.stroke-width]="g.width"
            [attr.stroke-dasharray]="g.dashes"
            [style.stroke]="g.colour"
          />
          @for (gate of g.gates; track gate.id) {
            <line
              class="gate"
              [attr.x1]="gate.x1"
              [attr.y1]="gate.y1"
              [attr.x2]="gate.x2"
              [attr.y2]="gate.y2"
            />
            <line
              class="gate-mark"
              [attr.x1]="gate.x1"
              [attr.y1]="gate.y1"
              [attr.x2]="gate.x2"
              [attr.y2]="gate.y2"
            />
          }
        </g>
      }

      @for (h of heights(); track h.id) {
        <g
          class="height"
          [attr.role]="interactive() ? 'button' : null"
          [attr.tabindex]="interactive() ? 0 : null"
          [class.height--selected]="h.selected"
          [attr.aria-label]="'Height point, ' + h.label + (h.selected ? ', selected' : '')"
          [attr.aria-pressed]="h.selected"
          [attr.data-height]="h.id"
          (pointerdown)="onHeightDown($event, h.id)"
          (keydown.enter)="select({ kind: 'height', id: h.id })"
          (keydown.space)="$event.preventDefault(); select({ kind: 'height', id: h.id })"
        >
          <circle [attr.cx]="h.x" [attr.cy]="-h.y" [attr.r]="handleR()" />
          <text
            [attr.x]="h.x + handleR() * 1.4"
            [attr.y]="-h.y"
            dominant-baseline="middle"
            [attr.font-size]="fontSize() * 0.8"
          >
            {{ h.label }}
          </text>
        </g>
      }

      @if (plot(); as pl) {
        @if (!pl.faded) {
          <polygon class="plot-edge" [class.plot-edge--selected]="pl.selected" [attr.points]="pl.points" />
          @for (side of pl.sides; track side.index) {
            <line
              class="plot-side"
              [class.plot-side--selected]="pl.selected"
              [attr.x1]="side.x1"
              [attr.y1]="side.y1"
              [attr.x2]="side.x2"
              [attr.y2]="side.y2"
              [attr.data-plot-side]="side.index"
              (pointerdown)="onPlotSideDown($event, side.index)"
            />
          }
          @if (pl.selected) {
            @for (side of pl.sides; track side.index) {
              <text
                class="side-length"
                text-anchor="middle"
                [attr.x]="side.label.x"
                [attr.y]="side.label.y"
                [attr.font-size]="fontSize() * 0.8"
              >
                {{ side.length }}
              </text>
              <circle
                class="handle handle--add"
                role="button"
                tabindex="0"
                [attr.cx]="side.mid.x"
                [attr.cy]="side.mid.y"
                [attr.r]="handleR() * 0.7"
                [attr.aria-label]="'Add a corner on side ' + (side.index + 1)"
                [attr.data-plot-add]="side.index"
                (pointerdown)="$event.stopPropagation(); addCorner.emit(side.index)"
                (keydown.enter)="addCorner.emit(side.index)"
              />
            }
            @for (c of pl.corners; track $index) {
              <circle
                class="handle"
                [attr.cx]="c.x"
                [attr.cy]="-c.y"
                [attr.r]="handleR()"
                [attr.data-plot-corner]="$index"
                (pointerdown)="onPlotCornerDown($event, $index)"
              />
            }
          }
        }
      }

      @if (drawing(); as d) {
        @if (draftPoints(); as dp) {
          @if (d.mode === 'outline') {
            <polygon class="draft" [attr.points]="dp" />
          } @else {
            <polyline class="draft draft--line" [attr.points]="dp" />
          }
        }
        @if (draftLength(); as l) {
          <text
            class="draft-length"
            text-anchor="middle"
            [attr.x]="l.x"
            [attr.y]="l.y"
            [attr.font-size]="fontSize()"
          >
            {{ l.text }}
          </text>
        }
        @for (p of draft(); track $index) {
          <circle class="draft-point" [attr.cx]="p.x" [attr.cy]="-p.y" [attr.r]="handleR() * 0.6" />
        }
        <rect
          class="draw-layer"
          data-testid="draw-layer"
          [attr.x]="drawArea().x"
          [attr.y]="drawArea().y"
          [attr.width]="drawArea().width"
          [attr.height]="drawArea().height"
          (pointerdown)="onDrawDown($event)"
          (pointermove)="onDrawMove($event)"
          (dblclick)="drawDone.emit()"
        />
      }

      @if (rooms().length === 0) {
        <text class="empty" text-anchor="middle" [attr.x]="0" [attr.y]="0" [attr.font-size]="fontSize()">
          No rooms on this floor yet. Build → Create room adds one.
        </text>
      }
    </svg>
  `,
})
export class HousePlanView {
  readonly house = input.required<HouseDocument>();
  readonly level = input(0);
  readonly catalogue = input.required<ReadonlyMap<string, CatalogueItemResponse>>();
  readonly selection = input<HouseEditorSelection | null>(null);
  readonly warned = input<ReadonlySet<string>>(new Set());
  readonly units = input<LengthUnits>('metric');
  /** False for a read-only plan (compare): nothing can be selected, moved or dropped. */
  readonly interactive = input(true);
  /** Overrides the plan's spoken label (compare names the version). */
  readonly description = input<string | null>(null);
  /** A drawing tool in use, and the points placed so far (PLAN section 21). */
  readonly drawing = input<PlanDrawing | null>(null);
  readonly draft = input<readonly Point[]>([]);
  /** A floor plan image to trace over. */
  readonly backdrop = input<PlanBackdrop | null>(null);

  readonly selected = output<HouseEditorSelection | null>();
  readonly gesture = output<HousePlanGesture>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();
  /** A drawing click, snapped. */
  readonly drawPoint = output<Point>();
  /** A double click finishes a line or outline. */
  readonly drawDone = output<void>();
  /** The + on a side of the selected plot. */
  readonly addCorner = output<number>();
  /** A new framing is on screen, or the view was resized: the editor re-lays the selection's ring. */
  readonly viewChanged = output<void>();

  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // The ring round the selection is placed from this view's framing: say when it changes or the view is resized,
    // or the ring keeps the old place (past the screen's edge after a phone turns or a window narrows).
    afterRenderEffect(() => {
      this.viewBox();
      this.viewChanged.emit();
    });
    if (typeof ResizeObserver !== 'undefined') {
      const resize = new ResizeObserver(() => this.viewChanged.emit());
      resize.observe(this.host.nativeElement);
      inject(DestroyRef).onDestroy(() => resize.disconnect());
    }
  }
  private readonly changes = inject(ChangeDetectorRef);
  /** Drawing for an export: no selection or warning marks. */
  private readonly picture = signal(false);
  private readonly shownSelection = computed(() => (this.picture() ? null : this.selection()));
  private readonly shownWarned = computed(() => (this.picture() ? new Set<string>() : this.warned()));
  private drag: Drag | null = null;
  /** The view box is held while dragging, so the plan doesn't slide under the pointer. */
  private readonly held = signal<{ minX: number; maxX: number; minY: number; maxY: number } | null>(null);

  private readonly onLevel = computed(() => this.house().rooms.filter((r) => r.floorLevel === this.level()));

  private readonly bounds = computed(() => {
    const held = this.held();
    if (held) return held;
    const points = [
      ...this.onLevel().flatMap(placedPolygon),
      ...this.house()
        .rooms.filter((r) => r.floorLevel === this.level() - 1)
        .flatMap(placedPolygon),
      ...(this.level() === 0 ? (this.house().layout.plot?.outline ?? []) : []),
      ...this.backdropCorners(),
    ];
    if (points.length === 0) return { minX: -4000, maxX: 4000, minY: -3000, maxY: 3000 };
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });

  protected readonly viewBox = computed(() => {
    const b = this.bounds();
    return `${b.minX - MARGIN_MM} ${-b.maxY - MARGIN_MM} ${b.maxX - b.minX + 2 * MARGIN_MM} ${b.maxY - b.minY + 2 * MARGIN_MM}`;
  });

  protected readonly fontSize = computed(() => {
    const b = this.bounds();
    return Math.max(140, Math.round(Math.max(b.maxX - b.minX, b.maxY - b.minY) / 40));
  });

  protected readonly label = computed(() => {
    const floor = this.house().layout.floors.find((f) => f.level === this.level());
    const n = this.onLevel().length;
    const own = this.description();
    if (own) return own;
    return `Plan of ${floor?.name ?? 'this floor'}: ${n} ${n === 1 ? 'room' : 'rooms'}. Select a room, wall, item or stair; drag to move it.`;
  });

  protected readonly grid = computed(() => {
    const b = this.bounds();
    const span = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const step = span <= 12_000 ? 500 : 1000;
    const reach = MARGIN_MM + span;
    const x0 = Math.floor((b.minX - reach) / 1000) * 1000;
    const x1 = Math.ceil((b.maxX + reach) / 1000) * 1000;
    const y0 = Math.floor((b.minY - reach) / 1000) * 1000;
    const y1 = Math.ceil((b.maxY + reach) / 1000) * 1000;
    const lines: [number, number, number, number, boolean][] = [];
    for (let x = x0; x <= x1; x += step) lines.push([x, -y1, x, -y0, x % 1000 === 0]);
    for (let y = y0; y <= y1; y += step) lines.push([x0, -y, x1, -y, y % 1000 === 0]);
    return lines;
  });

  protected readonly below = computed(() =>
    this.house()
      .rooms.filter((r) => r.floorLevel === this.level() - 1)
      .map((r) => pts(placedPolygon(r))),
  );

  protected readonly rooms = computed(() => {
    const s = this.shownSelection();
    return this.onLevel().map((room) => {
      const polygon = placedPolygon(room);
      return {
        room,
        points: pts(polygon),
        selected: s?.kind === 'room' && s.roomId === room.id,
        label: centroid(polygon),
        area: this.formatArea(polygonArea(polygon)),
      };
    });
  });

  protected readonly walls = computed(() => {
    const s = this.shownSelection();
    const rooms = new Map(this.onLevel().map((r) => [r.id, r]));
    return wallPieces(this.onLevel()).map((piece) => {
      const { a, b, n } = piece;
      const quad = [
        along(a, n, piece.inner),
        along(b, n, piece.inner),
        along(b, n, piece.outer),
        along(a, n, piece.outer),
      ];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      const nameOf = (roomId: string, wallId: string) => {
        const room = rooms.get(roomId);
        const index = room?.geometry.walls.findIndex((x) => x.id === wallId) ?? -1;
        return `wall ${index + 1} of ${room?.name ?? 'the room'}`;
      };
      const neighbour = piece.other ? rooms.get(piece.other.roomId)?.name : undefined;
      const label =
        `W${nameOf(piece.roomId, piece.wallId).slice(1)}` + (neighbour ? `, shared with ${neighbour}` : '');
      const removed = piece.open;
      const removedWall = removed
        ? rooms.get(removed.roomId)?.geometry.openings.find((x) => x.id === removed.openingId)?.wallId
        : undefined;
      const gone = removed
        ? [
            {
              ...removed,
              selected:
                s?.kind === 'opening' && s.roomId === removed.roomId && s.openingId === removed.openingId,
              label: `Removed ${nameOf(removed.roomId, removedWall ?? '')}`,
              window: false,
              removed: true,
              points: pts(quad),
            },
          ]
        : [];
      const openings = piece.openings.map((o) => {
        const s0 = { x: a.x + u.x * o.offsetMm, y: a.y + u.y * o.offsetMm };
        const s1 = { x: s0.x + u.x * o.widthMm, y: s0.y + u.y * o.widthMm };
        const room = rooms.get(o.roomId);
        const own = room?.geometry.openings.find((x) => x.id === o.openingId);
        const picked = s?.kind === 'opening' && s.roomId === o.roomId && s.openingId === o.openingId;
        return {
          roomId: o.roomId,
          openingId: o.openingId,
          selected: picked,
          label: `${own ? openingName(own) : 'Opening'} of ${room?.name ?? 'the room'}`,
          window: o.type === 'window',
          removed: false,
          points: pts([
            along(s0, n, piece.inner),
            along(s1, n, piece.inner),
            along(s1, n, piece.outer),
            along(s0, n, piece.outer),
          ]),
        };
      });
      const selected =
        s?.kind === 'wall' &&
        ((s.roomId === piece.roomId && s.wallId === piece.wallId) ||
          (!!piece.other && s.roomId === piece.other.roomId && s.wallId === piece.other.wallId));
      return {
        key: `${piece.roomId}:${piece.wallId}:${piece.from}`,
        piece,
        points: pts(quad),
        label,
        openings: [...gone, ...openings],
        selected,
      };
    });
  });

  /** The walls drawn inside the floor's rooms (ADR-158). */
  protected readonly insideWalls = computed(() => {
    const s = this.shownSelection();
    return this.onLevel().flatMap((room) =>
      (room.geometry.interiorWalls ?? []).map((w, i) => ({
        key: `${room.id}/${w.id}`,
        roomId: room.id,
        wallId: w.id,
        points: pts(interiorWallOutline(w).map((p) => toHouse(room, p))),
        selected: s?.kind === 'wall' && s.roomId === room.id && s.wallId === w.id,
        label: `Inside wall ${i + 1} of ${room.name}, ${formatLength(interiorWallLength(w), this.units())}`,
      })),
    );
  });

  protected readonly items = computed(() => {
    const doc = this.house();
    const s = this.shownSelection();
    const warned = this.shownWarned();
    const catalogue = this.catalogue();
    const garden =
      this.level() === 0
        ? doc.garden.items.map((item) => ({
            key: `${GARDEN}/${item.id}`,
            roomId: GARDEN,
            roomName: 'the garden',
            item,
            name: item.label ?? catalogue.get(item.catalogueItemId)?.name ?? 'Item',
            transform: `translate(${Math.round(item.position.x)},${Math.round(-item.position.y)}) rotate(${-item.rotationDeg})`,
            textTurn: `rotate(${item.rotationDeg})`,
            selected: s?.kind === 'item' && s.roomId === GARDEN && s.itemId === item.id,
            warned: warned.has(`${GARDEN}/${item.id}`),
          }))
        : [];
    return this.onLevel()
      .flatMap((room) =>
        (doc.scenes[room.id]?.items ?? []).map((item) => {
          const at = toHouse(room, item.position);
          const turn = item.rotationDeg + room.rotationDeg;
          return {
            key: `${room.id}/${item.id}`,
            roomId: room.id,
            roomName: room.name,
            item,
            name: item.label ?? catalogue.get(item.catalogueItemId)?.name ?? 'Item',
            transform: `translate(${Math.round(at.x)},${Math.round(-at.y)}) rotate(${-turn})`,
            textTurn: `rotate(${turn})`,
            selected: s?.kind === 'item' && s.roomId === room.id && s.itemId === item.id,
            warned: warned.has(`${room.id}/${item.id}`),
          };
        }),
      )
      .concat(garden);
  });

  protected readonly stairs = computed(() => {
    const doc = this.house();
    const s = this.shownSelection();
    const floors = doc.layout.floors;
    return doc.layout.stairs
      .filter((st) => st.level === this.level())
      .map((st) => {
        const height = floors.find((f) => f.level === st.level)?.heightMm ?? 2800;
        const plan = stairPlan(st, height);
        // Which way is up: without it, a stair turned right round looks the same.
        const arrow = stairArrow(plan, st.widthMm * 0.35);
        return {
          id: st.id,
          to: floors.find((f) => f.level === st.level + 1)?.name ?? 'the floor above',
          treads: plan.treads.map((t) => pts(t.outline)),
          way: pts(arrow.line),
          head: pts(arrow.head),
          selected: s?.kind === 'stair' && s.stairId === st.id,
        };
      });
  });

  /** Stairs arriving from the floor below: their hole and railings. */
  protected readonly holes = computed(() => {
    const doc = this.house();
    const floors = doc.layout.floors;
    return doc.layout.stairs
      .filter((st) => st.level === this.level() - 1)
      .map((st) => {
        const plan = stairPlan(st, floors.find((f) => f.level === st.level)?.heightMm ?? 2800);
        return {
          points: pts(plan.hole),
          railings: plan.railings.map(([p, q]) => [p.x, -p.y, q.x, -q.y]),
        };
      });
  });

  // ---- Outdoors (PLAN section 21): drawn on every floor, edited on the ground floor ----

  protected readonly handleR = computed(() => this.fontSize() * 0.45);

  protected readonly backdropShown = computed(() => {
    const b = this.backdrop();
    return b ? { href: b.href, width: b.widthPx, height: b.heightPx, transform: backdropTransform(b) } : null;
  });

  /** The image's corners in house millimetres (y up), for the plan's bounds. */
  private backdropCorners(): Point[] {
    const b = this.backdrop();
    if (!b) return [];
    const turned = b.rotation % 180 === 0;
    const w = (turned ? b.widthPx : b.heightPx) * b.mmPerPixel;
    const h = (turned ? b.heightPx : b.widthPx) * b.mmPerPixel;
    return [
      { x: 0, y: 0 },
      { x: w, y: -h },
    ];
  }

  private isGardenSelected(kind: GardenKind, id: string): boolean {
    const s = this.shownSelection();
    return s?.kind === 'garden' && s.gardenKind === kind && s.id === id;
  }

  protected readonly plot = computed(() => {
    const plot = this.house().layout.plot;
    if (!plot || plot.outline.length < 3) return null;
    const outline = plot.outline;
    const centre = centroid(outline);
    const sides = outline.map((a, index) => {
      const b = outline[(index + 1) % outline.length];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // The length is written just outside the side.
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      let nx = (b.y - a.y) / len;
      let ny = -(b.x - a.x) / len;
      if ((mid.x - centre.x) * nx + (mid.y - centre.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const out = this.fontSize() * 0.9;
      return {
        index,
        x1: a.x,
        y1: -a.y,
        x2: b.x,
        y2: -b.y,
        mid: { x: mid.x, y: -mid.y },
        label: { x: mid.x + nx * out, y: -(mid.y + ny * out) },
        length: formatLength(len, this.units()),
      };
    });
    return {
      points: pts(outline),
      cover: plot.ground.cover,
      areas: plot.ground.areas.map((a) => ({ id: a.id, cover: a.cover, points: pts(a.outline) })),
      sides,
      corners: outline,
      selected: this.shownSelection()?.kind === 'plot',
      faded: this.level() !== 0,
    };
  });

  protected readonly heights = computed(() => {
    const plot = this.house().layout.plot;
    if (this.level() !== 0 || plot?.ground.mode !== 'sloped' || this.picture()) return [];
    const s = this.shownSelection();
    return plot.ground.points.map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      label: `${p.heightMm > 0 ? '+' : p.heightMm < 0 ? '−' : ''}${formatLength(Math.abs(p.heightMm), this.units())}`,
      selected: s?.kind === 'height' && s.id === p.id,
    }));
  });

  private readonly garden = computed(() => (this.level() === 0 ? this.house().garden : null));

  protected readonly surfaces = computed(() => {
    const warned = this.shownWarned();
    return (this.garden()?.surfaces ?? []).map((g) => ({
      id: g.id,
      material: g.material,
      points: pts(g.outline),
      selected: this.isGardenSelected('surfaces', g.id),
      warned: warned.has(`${GARDEN}/${g.id}`),
      label: `${SURFACE_NAMES[g.material]}${g.raisedMm > 0 ? ', raised' : ''}`,
    }));
  });

  protected readonly paths = computed(() => {
    const warned = this.shownWarned();
    return (this.garden()?.paths ?? []).map((g) => ({
      id: g.id,
      points: pts(g.points),
      widthMm: g.widthMm,
      colour: MATERIAL_COLOURS[g.material] ?? '#c9c7c2',
      stepping: g.material === 'stepping-stones',
      selected: this.isGardenSelected('paths', g.id),
      warned: warned.has(`${GARDEN}/${g.id}`),
      label: `${PATH_NAMES[g.material]} path, ${formatLength(lineLength(g.points), this.units())} long`,
    }));
  });

  protected readonly pools = computed(() => {
    const warned = this.shownWarned();
    return (this.garden()?.pools ?? []).map((g) => ({
      id: g.id,
      points: pts(poolOutline(g)),
      pond: g.kind === 'pond',
      surroundMm: g.kind === 'pond' ? 0 : g.surroundMm,
      surroundColour: MATERIAL_COLOURS[g.surround] ?? '#c9c7c2',
      selected: this.isGardenSelected('pools', g.id),
      warned: warned.has(`${GARDEN}/${g.id}`),
      label: g.kind === 'pond' ? 'Pond' : 'Pool',
    }));
  });

  protected readonly fences = computed(() => {
    const warned = this.shownWarned();
    return (this.garden()?.fences ?? []).map((g) => {
      const look = FENCE_LOOK[g.style] ?? FENCE_LOOK['panel'];
      const total = lineLength(g.points);
      return {
        id: g.id,
        points: pts(g.points),
        width: look.width,
        dashes: look.dashes,
        colour: look.colour ?? g.colour,
        gates: g.gates.map((gate) => {
          const a = pointAlong(g.points, Math.max(0, gate.atMm - gate.widthMm / 2)).point;
          const b = pointAlong(g.points, Math.min(total, gate.atMm + gate.widthMm / 2)).point;
          return { id: gate.id, x1: a.x, y1: -a.y, x2: b.x, y2: -b.y };
        }),
        selected: this.isGardenSelected('fences', g.id),
        warned: warned.has(`${GARDEN}/${g.id}`),
        label: `${FENCE_NAMES[g.style]}, ${formatLength(total, this.units())} long${
          g.gates.length ? `, ${g.gates.length} ${g.gates.length === 1 ? 'gate' : 'gates'}` : ''
        }`,
      };
    });
  });

  /** The draft with a line on to the pointer. */
  private readonly hover = signal<Point | null>(null);
  protected readonly draftPoints = computed(() => {
    const draft = this.draft();
    const hover = this.hover();
    const all = hover && this.drawing()?.mode !== 'point' ? [...draft, hover] : [...draft];
    return all.length >= 2 ? pts(all) : null;
  });

  /** How long the wall being drawn is. */
  protected readonly draftLength = computed(() => {
    const from = this.draft().at(-1);
    const to = this.hover();
    if (this.drawing()?.mode !== 'wall' || !from || !to) return null;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return length < 50
      ? null
      : {
          x: (from.x + to.x) / 2,
          y: -(from.y + to.y) / 2 - this.fontSize() * 0.6,
          text: formatLength(Math.round(length), this.units()),
        };
  });

  /** Where a drawing click at `p` lands. */
  private snapped(p: Point, event: PointerEvent): Point {
    const from = this.draft().at(-1) ?? null;
    return this.drawing()?.mode === 'wall'
      ? snapWallPoint(this.onLevel(), from, p, this.fontSize() * 0.8, event.shiftKey)
      : snapDrawPoint(p, from);
  }

  /** The drawing layer covers the whole view box. */
  protected readonly drawArea = computed(() => {
    const [x, y, width, height] = this.viewBox().split(' ').map(Number);
    return { x: x - width, y: y - height, width: width * 3, height: height * 3 };
  });

  protected selectGarden(gardenKind: GardenKind, id: string): void {
    this.selected.emit({ kind: 'garden', gardenKind, id });
  }

  protected onGardenDown(event: PointerEvent, gardenKind: GardenKind, id: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    if (this.isGardenSelected(gardenKind, id)) {
      this.begin(event, 'garden', '', id, { gardenKind });
    } else {
      this.selectGarden(gardenKind, id);
    }
  }

  protected onHeightDown(event: PointerEvent, id: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.selected.emit({ kind: 'height', id });
    this.begin(event, 'height', '', id);
  }

  protected onPlotSideDown(event: PointerEvent, index: number): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const outline = this.house().layout.plot?.outline ?? [];
    if (this.selection()?.kind !== 'plot' || outline.length < 3) {
      this.selected.emit({ kind: 'plot' });
      return;
    }
    // Outwards from the plot's middle.
    const a = outline[index];
    const b = outline[(index + 1) % outline.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    let normal = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
    const centre = centroid(outline);
    if (((a.x + b.x) / 2 - centre.x) * normal.x + ((a.y + b.y) / 2 - centre.y) * normal.y < 0) {
      normal = { x: -normal.x, y: -normal.y };
    }
    this.begin(event, 'plot-side', '', String(index), { normal });
  }

  protected onPlotCornerDown(event: PointerEvent, index: number): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.begin(event, 'plot-corner', '', String(index));
  }

  protected onDrawDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const p = this.planPoint(event);
    if (!p) return;
    this.drawPoint.emit(this.snapped(p, event));
  }

  protected onDrawMove(event: PointerEvent): void {
    const p = this.planPoint(event);
    if (!p) return;
    this.hover.set(this.snapped(p, event));
  }

  protected select(selection: HouseEditorSelection | null): void {
    this.selected.emit(selection);
  }

  // ---- Pointer input ----

  protected onBackgroundDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    this.selected.emit(null);
  }

  protected onRoomDown(event: PointerEvent, room: HouseRoom): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const s = this.selection();
    if (s?.kind === 'room' && s.roomId === room.id) {
      this.begin(event, 'room', room.id, room.id);
    } else {
      this.selected.emit({ kind: 'room', roomId: room.id });
    }
  }

  protected onWallDown(event: PointerEvent, piece: WallPiece): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const s = this.selection();
    const p = this.planPoint(event);
    // A shared wall: the side clicked is the room whose wall it is.
    let roomId = piece.roomId;
    let wallId = piece.wallId;
    if (piece.other && p) {
      const depth = (p.x - piece.a.x) * piece.n.x + (p.y - piece.a.y) * piece.n.y;
      if (depth > (piece.inner + piece.outer) / 2) ({ roomId, wallId } = piece.other);
    }
    const isSelected = s?.kind === 'wall' && s.roomId === roomId && s.wallId === wallId;
    if (isSelected && piece.kind === 'outside') {
      this.begin(event, 'wall', roomId, wallId, { normal: piece.n });
    } else {
      this.selected.emit({ kind: 'wall', roomId, wallId, interior: piece.kind === 'shared' });
    }
  }

  /** Enter or Space on a wall: the side that draws it. */
  protected selectWall(piece: WallPiece): void {
    const { roomId, wallId } = piece;
    this.select({ kind: 'wall', roomId, wallId, interior: piece.kind === 'shared' });
  }

  protected onOpeningDown(event: PointerEvent, roomId: string, openingId: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.select({ kind: 'opening', roomId, openingId });
  }

  protected selectInsideWall(roomId: string, wallId: string): void {
    this.select({ kind: 'wall', roomId, wallId, interior: true });
  }

  /** The first press selects it; once selected, it drags. */
  protected onInsideWallDown(event: PointerEvent, roomId: string, wallId: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const s = this.selection();
    if (s?.kind === 'wall' && s.roomId === roomId && s.wallId === wallId) {
      this.begin(event, 'inside-wall', roomId, wallId);
    } else {
      this.selectInsideWall(roomId, wallId);
    }
  }

  protected onItemDown(event: PointerEvent, roomId: string, item: SceneItem): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.selected.emit({ kind: 'item', roomId, itemId: item.id });
    if (item.locked) return;
    // The garden's items stand in house coordinates; looking for their room left them unable to be dragged here.
    const room = this.house().rooms.find((r) => r.id === roomId);
    const p = this.planPoint(event);
    if (!p || (!room && roomId !== GARDEN)) return;
    const centre = room ? toHouse(room, item.position) : item.position;
    this.begin(event, 'item', roomId, item.id, { offset: { x: centre.x - p.x, y: centre.y - p.y } });
  }

  protected onStairDown(event: PointerEvent, stairId: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const s = this.selection();
    const stair = this.house().layout.stairs.find((x) => x.id === stairId);
    if (!stair) return;
    if (s?.kind !== 'stair' || s.stairId !== stairId) this.selected.emit({ kind: 'stair', stairId });
    this.begin(event, 'stair', '', stairId, { offset: { x: stair.x, y: stair.y } });
  }

  private begin(
    event: PointerEvent,
    kind: Drag['kind'],
    roomId: string,
    id: string,
    extra: { offset?: Point; normal?: Point; gardenKind?: GardenKind } = {},
  ): void {
    const start = this.planPoint(event);
    if (!start) return;
    // On the plan itself, not the shape pressed: an item crossing into another room is redrawn under the pointer, and a
    // capture on its old shape would be lost with it, leaving the drag (and the autosave waiting on it) unfinished.
    this.svg().nativeElement.setPointerCapture?.(event.pointerId);
    this.drag = {
      pointerId: event.pointerId,
      kind,
      startClient: { x: event.clientX, y: event.clientY },
      start,
      offset: extra.offset ?? { x: 0, y: 0 },
      normal: extra.normal ?? { x: 0, y: 0 },
      roomId,
      id,
      gardenKind: extra.gardenKind,
      moved: false,
      last: start,
    };
    this.held.set(this.bounds());
  }

  protected onPointerMove(event: PointerEvent): void {
    const d = this.drag;
    if (!d || d.pointerId !== event.pointerId) return;
    if (
      !d.moved &&
      Math.hypot(event.clientX - d.startClient.x, event.clientY - d.startClient.y) <=
        (event.pointerType === 'touch' ? TAP_SLOP_PX.touch : TAP_SLOP_PX.other)
    )
      return;
    d.moved = true;
    const p = this.planPoint(event);
    if (!p) return;
    d.last = p;
    this.emitStep(d, p, 'move');
  }

  protected onPointerUp(event: PointerEvent): void {
    const d = this.drag;
    if (!d || d.pointerId !== event.pointerId) return;
    this.drag = null;
    this.held.set(null);
    if (!d.moved) return;
    const p = event.type === 'pointercancel' ? d.start : (this.planPoint(event) ?? d.last);
    this.emitStep(d, p, 'end');
  }

  private emitStep(d: Drag, p: Point, phase: 'move' | 'end'): void {
    const round10 = (v: number) => Math.round(v / 10) * 10;
    switch (d.kind) {
      case 'item':
        this.gesture.emit({
          kind: 'item',
          roomId: d.roomId,
          itemId: d.id,
          centre: { x: Math.round(p.x + d.offset.x), y: Math.round(p.y + d.offset.y) },
          phase,
        });
        break;
      case 'room':
        this.gesture.emit({
          kind: 'room',
          roomId: d.roomId,
          dx: round10(p.x - d.start.x),
          dy: round10(p.y - d.start.y),
          phase,
        });
        break;
      case 'wall':
        this.gesture.emit({
          kind: 'wall',
          roomId: d.roomId,
          wallId: d.id,
          offsetMm: round10((p.x - d.start.x) * d.normal.x + (p.y - d.start.y) * d.normal.y),
          phase,
        });
        break;
      case 'inside-wall':
        this.gesture.emit({
          kind: 'inside-wall',
          roomId: d.roomId,
          wallId: d.id,
          dx: round10(p.x - d.start.x),
          dy: round10(p.y - d.start.y),
          phase,
        });
        break;
      case 'stair':
        this.gesture.emit({
          kind: 'stair',
          stairId: d.id,
          x: round10(d.offset.x + p.x - d.start.x),
          y: round10(d.offset.y + p.y - d.start.y),
          phase,
        });
        break;
      case 'plot-corner':
        this.gesture.emit({ kind: 'plot-corner', index: Number(d.id), at: p, phase });
        break;
      case 'plot-side':
        this.gesture.emit({
          kind: 'plot-side',
          index: Number(d.id),
          byMm: round10((p.x - d.start.x) * d.normal.x + (p.y - d.start.y) * d.normal.y),
          phase,
        });
        break;
      case 'height':
        this.gesture.emit({ kind: 'height', id: d.id, at: p, phase });
        break;
      case 'garden':
        if (d.gardenKind) {
          this.gesture.emit({
            kind: 'garden',
            gardenKind: d.gardenKind,
            id: d.id,
            dx: round10(p.x - d.start.x),
            dy: round10(p.y - d.start.y),
            phase,
          });
        }
        break;
    }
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
    this.dropped.emit({ catalogueItemId: id, at: this.planPoint(event) });
  }

  /** A screen position in house millimetres (y north), or null without layout (jsdom). */
  planPoint(event: { clientX: number; clientY: number }): Point | null {
    const matrix = this.svg().nativeElement.getScreenCTM?.();
    if (!matrix) return null;
    const m = matrix.inverse();
    const x = m.a * event.clientX + m.c * event.clientY + m.e;
    const y = m.b * event.clientX + m.d * event.clientY + m.f;
    return { x: Math.round(x), y: Math.round(-y) };
  }

  /** The floor as a PNG, without the selection or warning marks (see DesignPlanView.exportImage). */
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

  /** House points (mm) in CSS pixels from the plan's top-left, for the action ring. */
  project(
    points: readonly { x: number; y: number }[],
  ): { points: { x: number; y: number }[]; width: number; height: number } | null {
    const svg = this.svg().nativeElement;
    const matrix = svg.getScreenCTM?.();
    if (!matrix) return null;
    const rect = svg.getBoundingClientRect();
    return {
      points: points.map((p) => ({
        x: matrix.a * p.x + matrix.c * -p.y + matrix.e - rect.left,
        y: matrix.b * p.x + matrix.d * -p.y + matrix.f - rect.top,
      })),
      width: rect.width,
      height: rect.height,
    };
  }

  private formatArea(mm2: number): string {
    return this.units() === 'imperial'
      ? `${Math.round(mm2 / 92_903)} sq ft`
      : `${(mm2 / 1_000_000).toFixed(1)} m²`;
  }
}
