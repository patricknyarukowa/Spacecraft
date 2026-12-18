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
  type HouseDocument,
  type HouseRoom,
  type LengthUnits,
  placedPolygon,
  type Point,
  stairPlan,
  toHouse,
  wallPieces,
  type WallPiece,
} from '@spacecraft/planner/engine';
import type { CatalogueItemResponse, SceneItem } from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE } from './design-view-3d';
import type { HouseEditorSelection } from './house-editor.store';
import type { HouseGesture3d } from './house-view-3d';
import { rasteriseSvg } from './image-export';

/** A drag step from the plan: the 3D view's gestures, plus moving a stair. */
export type HousePlanGesture =
  | HouseGesture3d
  | {
      readonly kind: 'stair';
      readonly stairId: string;
      readonly x: number;
      readonly y: number;
      readonly phase: 'move' | 'end';
    };

const MARGIN_MM = 1200;
const TAP_SLOP_PX = 5;

interface Drag {
  readonly pointerId: number;
  readonly kind: 'item' | 'room' | 'wall' | 'stair';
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
    .opening {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-text);
      stroke-width: 1;
      vector-effect: non-scaling-stroke;
      pointer-events: none;
    }
    .opening--window {
      fill: color-mix(in srgb, var(--sc-color-accent) 25%, var(--sc-color-surface));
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
        <polygon
          class="wall"
          [class.wall--shared]="w.piece.kind === 'shared'"
          [class.wall--selected]="w.selected"
          [attr.points]="w.points"
          [attr.data-wall]="w.piece.roomId + '/' + w.piece.wallId"
          (pointerdown)="onWallDown($event, w.piece)"
        />
        @for (o of w.openings; track $index) {
          <polygon class="opening" [class.opening--window]="o.window" [attr.points]="o.points" />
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

  readonly selected = output<HouseEditorSelection | null>();
  readonly gesture = output<HousePlanGesture>();
  readonly dropped = output<{ catalogueItemId: string; at: Point | null }>();

  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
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
      const openings = piece.openings.map((o) => {
        const s0 = { x: a.x + u.x * o.offsetMm, y: a.y + u.y * o.offsetMm };
        const s1 = { x: s0.x + u.x * o.widthMm, y: s0.y + u.y * o.widthMm };
        return {
          window: o.type === 'window',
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
        openings,
        selected,
      };
    });
  });

  protected readonly items = computed(() => {
    const doc = this.house();
    const s = this.shownSelection();
    const warned = this.shownWarned();
    const catalogue = this.catalogue();
    return this.onLevel().flatMap((room) =>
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
    );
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
        return {
          id: st.id,
          to: floors.find((f) => f.level === st.level + 1)?.name ?? 'the floor above',
          treads: plan.treads.map((t) => pts(t.outline)),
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

  protected onItemDown(event: PointerEvent, roomId: string, item: SceneItem): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    this.selected.emit({ kind: 'item', roomId, itemId: item.id });
    if (item.locked) return;
    const room = this.house().rooms.find((r) => r.id === roomId);
    const p = this.planPoint(event);
    if (!room || !p) return;
    const centre = toHouse(room, item.position);
    this.begin(event, 'item', roomId, item.id, { offset: { x: centre.x - p.x, y: centre.y - p.y } });
  }

  protected onStairDown(event: PointerEvent, stairId: string): void {
    if (event.button !== 0) return;
    event.stopPropagation();
    const s = this.selection();
    const stair = this.house().layout.stairs.find((x) => x.id === stairId);
    if (s?.kind === 'stair' && s.stairId === stairId && stair) {
      this.begin(event, 'stair', '', stairId, { offset: { x: stair.x, y: stair.y } });
    } else {
      this.selected.emit({ kind: 'stair', stairId });
    }
  }

  private begin(
    event: PointerEvent,
    kind: Drag['kind'],
    roomId: string,
    id: string,
    extra: { offset?: Point; normal?: Point } = {},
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
      Math.hypot(event.clientX - d.startClient.x, event.clientY - d.startClient.y) < TAP_SLOP_PX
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
      case 'stair':
        this.gesture.emit({
          kind: 'stair',
          stairId: d.id,
          x: round10(d.offset.x + p.x - d.start.x),
          y: round10(d.offset.y + p.y - d.start.y),
          phase,
        });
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
