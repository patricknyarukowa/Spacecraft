import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  type LengthUnits,
  type PlanFrame,
  type Point,
  TRACE_LIMITS,
  closesOutline,
  distance,
  formatLength,
  pixelToPlan,
  planToPixel,
  pointInPolygon,
  projectOntoSegment,
  snapTracePoint,
  tracedCorners,
  turnedSize,
} from '@spacecraft/planner/engine';
import { PlanTraceStore } from './plan-trace.store';

const MAX_ZOOM = 12;
/** A press that moves less than this (screen pixels) is a click, not a drag. */
const TAP_SLOP_PX = 6;
const HANDLE_PX = 10;
const WALL_PICK_PX = 14;
/** The magnifier on touch screens: how far above the finger, its radius and how much it enlarges. */
const MAGNIFIER = { offsetPx: 90, radiusPx: 56, zoom: 2.5 };

type Gesture =
  | { kind: 'tap'; start: Point; moved: boolean; centre: Point }
  | { kind: 'place'; start: Point }
  | { kind: 'pinch'; distance: number; zoom: number; mid: Point; centre: Point }
  | { kind: 'scale-end'; end: 'a' | 'b' }
  | { kind: 'opening-end'; roomId: string; index: number; end: 'from' | 'to' };

let nextId = 0;

/**
 * The floor-plan image to trace on (PLAN 19.3): turned in quarter turns, zoomed with the wheel or a pinch, moved by
 * dragging (two fingers on a phone). What a click does depends on the store's mode: drag the scale line's ends, place
 * a room's corners (snapped to right angles, 15° steps and corners already traced; clicking the first corner closes
 * the room), put a door or window on a wall, or select a room. On a touch screen a magnifier shows what is under the
 * finger, and the corner goes where the finger lifts. From the keyboard, arrow keys move a crosshair and Enter acts.
 */
@Component({
  selector: 'sc-plan-tracer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      position: relative;
      display: block;
      overflow: hidden;
      background: var(--sc-color-surface-sunken);
      border-radius: var(--sc-radius-lg);
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
      touch-action: none;
      user-select: none;
      cursor: crosshair;
    }
    svg[data-mode='select'] {
      cursor: grab;
    }
    svg:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 3px var(--sc-color-accent-strong);
    }
    .room {
      fill: color-mix(in srgb, var(--sc-color-accent) 22%, transparent);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
    }
    .room.selected {
      fill: color-mix(in srgb, var(--sc-color-accent) 38%, transparent);
      stroke-width: 3;
    }
    /* A room Find rooms suggested and nobody has checked yet (PLAN 22.1). */
    .room.suggested {
      stroke-dasharray: 8 6;
    }
    .room.invalid {
      stroke: var(--sc-color-danger, #b3261e);
      stroke-dasharray: 6 4;
    }
    .outline {
      fill: none;
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2.5;
    }
    .rubber {
      fill: none;
      stroke: var(--sc-color-accent-strong);
      stroke-width: 1.5;
      stroke-dasharray: 5 4;
    }
    .corner {
      fill: var(--sc-color-bg, #fff);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 2;
    }
    .corner.first {
      fill: var(--sc-color-accent-strong);
    }
    .scale-line {
      stroke: #c46f4e;
      stroke-width: 3;
    }
    .handle {
      fill: #fff;
      stroke: #c46f4e;
      stroke-width: 2.5;
      cursor: grab;
    }
    .opening {
      stroke-width: 7;
      stroke-linecap: butt;
    }
    .opening.door {
      stroke: #8a5a2b;
    }
    .opening.window {
      stroke: #3b7fb5;
    }
    .opening.passage {
      stroke: #6b6b6b;
    }
    .opening-handle {
      fill: #fff;
      stroke: var(--sc-color-text, #1e1e1e);
      stroke-width: 2;
      cursor: ew-resize;
    }
    .label {
      paint-order: stroke;
      stroke: rgba(255, 255, 255, 0.9);
      stroke-width: 4px;
      fill: var(--sc-color-text, #1e1e1e);
      font-family: var(--sc-font-sans, sans-serif);
      font-weight: 600;
    }
    .crosshair {
      stroke: var(--sc-color-text, #1e1e1e);
      stroke-width: 1.5;
    }
    .magnifier-ring {
      fill: none;
      stroke: var(--sc-color-text, #1e1e1e);
      stroke-width: 2;
    }
    .zoom {
      position: absolute;
      right: var(--sc-space-2);
      bottom: var(--sc-space-2);
      display: flex;
      gap: var(--sc-space-1);
    }
    .zoom button {
      min-width: 2.75rem;
      min-height: 2.75rem;
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: 1.25rem;
      cursor: pointer;
    }
    .zoom button:focus-visible {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    .note {
      position: absolute;
      inset: auto var(--sc-space-2) var(--sc-space-2) var(--sc-space-2);
      margin: 0;
      padding: var(--sc-space-2);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
    }
  `,
  template: `
    @if (store.plan(); as plan) {
      <svg
        #svg
        [attr.viewBox]="viewBox()"
        preserveAspectRatio="xMidYMid meet"
        tabindex="0"
        role="application"
        [attr.aria-label]="label()"
        [attr.data-mode]="store.mode()"
        (pointerdown)="down($event)"
        (pointermove)="move($event)"
        (pointerup)="up($event)"
        (pointercancel)="cancel($event)"
        (pointerleave)="hover.set(null)"
        (wheel)="wheel($event)"
        (keydown)="key($event)"
        (focus)="focused.set(true)"
        (blur)="focused.set(false)"
      >
        <defs>
          <clipPath [attr.id]="clipId">
            <circle
              [attr.cx]="magnifier()?.at?.x ?? 0"
              [attr.cy]="magnifier()?.at?.y ?? 0"
              [attr.r]="px(magnifierSpec.radiusPx)"
            />
          </clipPath>
        </defs>
        <g [attr.id]="contentId">
          <g [attr.transform]="imageTransform()">
            <image
              [attr.href]="imageUrl()"
              x="0"
              y="0"
              [attr.width]="plan.width"
              [attr.height]="plan.height"
              (error)="imageFailed()"
            />
          </g>

          @for (r of roomShapes(); track r.id) {
            <polygon
              class="room"
              [class.selected]="r.id === store.selectedRoomId()"
              [class.invalid]="r.invalid"
              [class.suggested]="r.suggested"
              [attr.points]="r.points"
              vector-effect="non-scaling-stroke"
            />
            @for (o of r.openings; track $index) {
              <line
                class="opening"
                [class]="'opening ' + o.type"
                [attr.x1]="o.a.x"
                [attr.y1]="o.a.y"
                [attr.x2]="o.b.x"
                [attr.y2]="o.b.y"
                vector-effect="non-scaling-stroke"
              />
            }
          }

          @if (selectedShape(); as sel) {
            @for (w of sel.walls; track $index) {
              <text
                class="label"
                [attr.x]="w.mid.x"
                [attr.y]="w.mid.y"
                [attr.font-size]="px(13)"
                text-anchor="middle"
              >
                {{ w.text }}
              </text>
            }
            @for (o of sel.openings; track $index; let i = $index) {
              <circle
                class="opening-handle"
                data-handle="opening"
                [attr.data-index]="i"
                data-end="from"
                [attr.cx]="o.a.x"
                [attr.cy]="o.a.y"
                [attr.r]="px(8)"
                vector-effect="non-scaling-stroke"
              />
              <circle
                class="opening-handle"
                data-handle="opening"
                [attr.data-index]="i"
                data-end="to"
                [attr.cx]="o.b.x"
                [attr.cy]="o.b.y"
                [attr.r]="px(8)"
                vector-effect="non-scaling-stroke"
              />
            }
          }

          @if (outlineShape(); as o) {
            <polyline class="outline" [attr.points]="o.points" vector-effect="non-scaling-stroke" />
            @if (o.rubber; as rb) {
              <line
                class="rubber"
                [attr.x1]="rb.from.x"
                [attr.y1]="rb.from.y"
                [attr.x2]="rb.to.x"
                [attr.y2]="rb.to.y"
                vector-effect="non-scaling-stroke"
              />
              @if (rb.text) {
                <text
                  class="label"
                  [attr.x]="rb.mid.x"
                  [attr.y]="rb.mid.y"
                  [attr.font-size]="px(13)"
                  text-anchor="middle"
                >
                  {{ rb.text }}
                </text>
              }
            }
            @for (c of o.corners; track $index; let first = $first) {
              <circle
                class="corner"
                [class.first]="first"
                [attr.cx]="c.x"
                [attr.cy]="c.y"
                [attr.r]="px(first && o.corners.length >= 3 ? 8 : 5)"
                vector-effect="non-scaling-stroke"
              />
            }
          }

          @if (scaleShape(); as s) {
            <line
              class="scale-line"
              [attr.x1]="s.a.x"
              [attr.y1]="s.a.y"
              [attr.x2]="s.b.x"
              [attr.y2]="s.b.y"
              vector-effect="non-scaling-stroke"
            />
            @if (s.text) {
              <text
                class="label"
                [attr.x]="s.mid.x"
                [attr.y]="s.mid.y - px(10)"
                [attr.font-size]="px(14)"
                text-anchor="middle"
              >
                {{ s.text }}
              </text>
            }
            @if (store.mode() === 'scale') {
              <circle
                class="handle"
                data-handle="scale"
                data-end="a"
                [attr.cx]="s.a.x"
                [attr.cy]="s.a.y"
                [attr.r]="px(handlePx)"
                vector-effect="non-scaling-stroke"
              />
              <circle
                class="handle"
                data-handle="scale"
                data-end="b"
                [attr.cx]="s.b.x"
                [attr.cy]="s.b.y"
                [attr.r]="px(handlePx)"
                vector-effect="non-scaling-stroke"
              />
            }
          }

          @if (crosshair(); as c) {
            <line
              class="crosshair"
              [attr.x1]="c.x - px(14)"
              [attr.y1]="c.y"
              [attr.x2]="c.x + px(14)"
              [attr.y2]="c.y"
              vector-effect="non-scaling-stroke"
            />
            <line
              class="crosshair"
              [attr.x1]="c.x"
              [attr.y1]="c.y - px(14)"
              [attr.x2]="c.x"
              [attr.y2]="c.y + px(14)"
              vector-effect="non-scaling-stroke"
            />
          }
        </g>

        @if (magnifier(); as m) {
          <g [attr.clip-path]="'url(#' + clipId + ')'">
            <rect
              [attr.x]="m.at.x - px(magnifierSpec.radiusPx)"
              [attr.y]="m.at.y - px(magnifierSpec.radiusPx)"
              [attr.width]="px(2 * magnifierSpec.radiusPx)"
              [attr.height]="px(2 * magnifierSpec.radiusPx)"
              fill="#fff"
            />
            <use [attr.href]="'#' + contentId" [attr.transform]="m.transform" />
          </g>
          <circle
            class="magnifier-ring"
            [attr.cx]="m.at.x"
            [attr.cy]="m.at.y"
            [attr.r]="px(magnifierSpec.radiusPx)"
            vector-effect="non-scaling-stroke"
          />
          <line
            class="crosshair"
            [attr.x1]="m.at.x - px(8)"
            [attr.y1]="m.at.y"
            [attr.x2]="m.at.x + px(8)"
            [attr.y2]="m.at.y"
            vector-effect="non-scaling-stroke"
          />
          <line
            class="crosshair"
            [attr.x1]="m.at.x"
            [attr.y1]="m.at.y - px(8)"
            [attr.x2]="m.at.x"
            [attr.y2]="m.at.y + px(8)"
            vector-effect="non-scaling-stroke"
          />
        }
      </svg>
      <div class="zoom">
        <button type="button" aria-label="Zoom out" (click)="zoomBy(1 / 1.5)">−</button>
        <button type="button" aria-label="Fit the plan" (click)="fit()">⤢</button>
        <button type="button" aria-label="Zoom in" (click)="zoomBy(1.5)">+</button>
      </div>
      <p class="sc-visually-hidden" role="status">{{ announcement() }}</p>
    } @else if (store.loading()) {
      <p class="note sc-muted" role="status">Loading the plan…</p>
    }
  `,
})
export class PlanTracer {
  protected readonly store = inject(PlanTraceStore);
  private readonly svg = viewChild<ElementRef<SVGSVGElement>>('svg');

  readonly units = input<LengthUnits>('metric');

  protected readonly handlePx = HANDLE_PX;
  protected readonly magnifierSpec = MAGNIFIER;
  protected readonly clipId = `sc-trace-clip-${++nextId}`;
  protected readonly contentId = `sc-trace-content-${nextId}`;

  /** Zoom (1 shows the whole plan) and the point at the centre of the view, in turned image pixels. */
  private readonly zoom = signal(1);
  private readonly centre = signal<Point | null>(null);
  /** The element's size in screen pixels. */
  private readonly box = signal({ w: 800, h: 600 });
  protected readonly hover = signal<Point | null>(null);
  protected readonly focused = signal(false);
  private readonly keyCursor = signal<Point | null>(null);
  private readonly magnifierAt = signal<Point | null>(null);
  protected readonly announcement = signal('');
  private readonly urlFailedAt = signal(0);

  private readonly pointers = new Map<number, Point>();
  private gesture: Gesture | null = null;

  /** The image turned, at one unit per image pixel: the space everything is drawn in. */
  private readonly turnFrame = computed<PlanFrame | null>(() => {
    const plan = this.store.plan();
    return plan
      ? { widthPx: plan.width, heightPx: plan.height, rotation: this.store.rotation(), mmPerPixel: 1 }
      : null;
  });
  private readonly turned = computed(() => {
    const f = this.turnFrame();
    return f ? turnedSize(f) : { w: 1, h: 1 };
  });

  protected readonly imageUrl = computed(() => this.store.plan()?.url ?? '');

  protected readonly viewBox = computed(() => {
    const { w, h } = this.turned();
    const k = this.zoom();
    const c = this.centre() ?? { x: w / 2, y: h / 2 };
    const vw = w / k;
    const vh = h / k;
    return `${c.x - vw / 2} ${c.y - vh / 2} ${vw} ${vh}`;
  });

  /** Screen pixels per turned image pixel. */
  private readonly screenScale = computed(() => {
    const { w, h } = this.turned();
    const k = this.zoom();
    const { w: bw, h: bh } = this.box();
    return Math.max(1e-6, Math.min(bw / (w / k), bh / (h / k)));
  });

  /** Maps image pixels onto the turned image (the same turn as pixelToPlan). */
  protected readonly imageTransform = computed(() => {
    const plan = this.store.plan();
    if (!plan) return null;
    const { width: w, height: h } = plan;
    switch (this.store.rotation()) {
      case 90:
        return `matrix(0 1 -1 0 ${h} 0)`;
      case 180:
        return `matrix(-1 0 0 -1 ${w} ${h})`;
      case 270:
        return `matrix(0 -1 1 0 0 ${w})`;
      default:
        return null;
    }
  });

  protected readonly label = computed(() => {
    const mode = this.store.mode();
    const what =
      mode === 'scale'
        ? 'Drag the ends of the scale line onto a length you know.'
        : mode === 'trace'
          ? 'Click each inside corner of a room; click the first corner again to finish it.'
          : mode === 'opening'
            ? 'Click a wall of a traced room where the plan shows a door or window.'
            : 'Click a traced room to select it.';
    return `Floor plan. ${what} Arrow keys move a crosshair and Enter acts there; Escape stops.`;
  });

  protected readonly roomShapes = computed(() => {
    const frame = this.turnFrame();
    if (!frame) return [];
    return this.store.rooms().map((view) => {
      const pts = view.room.points.map((p) => pixelToPlan(p, frame));
      return {
        id: view.room.id,
        invalid: view.problems.length > 0,
        suggested: view.room.suggested === true,
        turned: pts,
        points: pts.map((p) => `${p.x},${p.y}`).join(' '),
        openings: view.room.openings.map((o) => {
          const a = pts[o.wallIndex];
          const b = pts[(o.wallIndex + 1) % pts.length];
          return { type: o.type, a: lerp(a, b, o.from), b: lerp(a, b, o.to) };
        }),
      };
    });
  });

  protected readonly selectedShape = computed(() => {
    const id = this.store.selectedRoomId();
    const shape = this.roomShapes().find((r) => r.id === id);
    const view = this.store.rooms().find((r) => r.room.id === id);
    if (!shape || !view) return null;
    const n = shape.turned.length;
    return {
      walls: shape.turned.map((p, i) => ({
        mid: lerp(p, shape.turned[(i + 1) % n], 0.5),
        text: view.wallLengths[i] !== undefined ? formatLength(view.wallLengths[i], this.units()) : '',
      })),
      openings: shape.openings,
    };
  });

  protected readonly outlineShape = computed(() => {
    const frame = this.turnFrame();
    const outline = this.store.outline();
    if (!frame || this.store.mode() !== 'trace' || outline.length === 0) return null;
    const corners = outline.map((p) => pixelToPlan(p, frame));
    const last = corners[corners.length - 1];
    const target = this.cursorTarget();
    const mm = this.store.mmPerPixel();
    const rubber =
      target && last
        ? {
            from: last,
            to: target.turned,
            mid: lerp(last, target.turned, 0.5),
            text: mm ? formatLength(distance(last, target.turned) * mm, this.units()) : '',
          }
        : null;
    return { corners, points: corners.map((p) => `${p.x},${p.y}`).join(' '), rubber };
  });

  protected readonly scaleShape = computed(() => {
    const frame = this.turnFrame();
    const ends = this.store.scaleEnds();
    if (!frame || !ends) return null;
    if (this.store.mode() !== 'scale' && !this.store.scale()) return null;
    if (this.store.mode() !== 'scale' && this.store.mode() !== 'select') return null;
    const a = pixelToPlan(ends.a, frame);
    const b = pixelToPlan(ends.b, frame);
    const s = this.store.scale();
    return { a, b, mid: lerp(a, b, 0.5), text: s ? formatLength(s.lengthMm, this.units()) : '' };
  });

  protected readonly crosshair = computed(() => (this.focused() ? this.keyCursor() : null));

  protected readonly magnifier = computed(() => {
    const at = this.magnifierAt();
    if (!at) return null;
    const lens = { x: at.x, y: at.y - this.px(MAGNIFIER.offsetPx) };
    const z = MAGNIFIER.zoom;
    return {
      at: lens,
      transform: `translate(${lens.x} ${lens.y}) scale(${z}) translate(${-at.x} ${-at.y})`,
    };
  });

  /** Where a click would land now (snapped while tracing), from the pointer or the keyboard crosshair. */
  private readonly cursorTarget = computed(() => {
    const raw = this.magnifierAt() ?? this.hover() ?? this.crosshair();
    return raw ? this.snapped(raw) : null;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Observe the host, which always exists: the SVG only appears once the plan has loaded, usually after the
    // first render, and a missed observer left the default box, so fixed-size text, handles and the snap radius
    // shrank on small screens.
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) this.box.set({ w: width, h: height });
      });
      observer.observe(host);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  /** A length in screen pixels as turned image pixels, so handles and text keep their size at any zoom. */
  protected px(screen: number): number {
    return screen / this.screenScale();
  }

  protected fit(): void {
    this.zoom.set(1);
    this.centre.set(null);
  }

  protected zoomBy(factor: number, around?: Point): void {
    const { w, h } = this.turned();
    const k = this.zoom();
    const next = Math.min(MAX_ZOOM, Math.max(1, k * factor));
    const c = this.centre() ?? { x: w / 2, y: h / 2 };
    const p = around ?? c;
    // Keep `around` where it is on screen.
    const ratio = k / next;
    this.zoom.set(next);
    this.centre.set(next === 1 ? null : { x: p.x + (c.x - p.x) * ratio, y: p.y + (c.y - p.y) * ratio });
  }

  protected wheel(event: WheelEvent): void {
    event.preventDefault();
    this.zoomBy(event.deltaY < 0 ? 1.2 : 1 / 1.2, this.toTurned(event));
  }

  protected down(event: PointerEvent): void {
    const svg = this.svg()?.nativeElement;
    try {
      svg?.setPointerCapture?.(event.pointerId);
    } catch {
      // Not every browser (or test DOM) supports capture; dragging still works while over the plan.
    }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 2) {
      const [p, q] = [...this.pointers.values()];
      this.magnifierAt.set(null);
      this.gesture = {
        kind: 'pinch',
        distance: Math.max(1, distance(p, q)),
        zoom: this.zoom(),
        mid: lerp(p, q, 0.5),
        centre: this.currentCentre(),
      };
      return;
    }
    if (this.pointers.size > 2) return;

    const target = event.target as Element | null;
    const handle = target?.getAttribute?.('data-handle');
    if (handle === 'scale') {
      this.gesture = { kind: 'scale-end', end: target?.getAttribute('data-end') === 'b' ? 'b' : 'a' };
      return;
    }
    if (handle === 'opening') {
      const roomId = this.store.selectedRoomId();
      if (roomId) {
        this.gesture = {
          kind: 'opening-end',
          roomId,
          index: Number(target?.getAttribute('data-index') ?? 0),
          end: target?.getAttribute('data-end') === 'to' ? 'to' : 'from',
        };
        return;
      }
    }
    const placing = this.store.mode() === 'trace' || this.store.mode() === 'opening';
    if (event.pointerType === 'touch' && placing) {
      this.gesture = { kind: 'place', start: { x: event.clientX, y: event.clientY } };
      this.magnifierAt.set(this.toTurned(event));
      return;
    }
    this.gesture = {
      kind: 'tap',
      start: { x: event.clientX, y: event.clientY },
      moved: false,
      centre: this.currentCentre(),
    };
  }

  protected move(event: PointerEvent): void {
    if (event.pointerType === 'mouse') this.hover.set(this.toTurned(event));
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = this.gesture;
    if (!g) return;
    switch (g.kind) {
      case 'pinch': {
        const [p, q] = [...this.pointers.values()];
        if (!p || !q) return;
        const k = Math.min(MAX_ZOOM, Math.max(1, (g.zoom * distance(p, q)) / g.distance));
        this.zoom.set(k);
        const mid = lerp(p, q, 0.5);
        const s = this.screenScale();
        this.centre.set(
          k === 1 ? null : { x: g.centre.x - (mid.x - g.mid.x) / s, y: g.centre.y - (mid.y - g.mid.y) / s },
        );
        return;
      }
      case 'tap': {
        const dx = event.clientX - g.start.x;
        const dy = event.clientY - g.start.y;
        if (!g.moved && Math.hypot(dx, dy) < TAP_SLOP_PX) return;
        g.moved = true;
        if (this.zoom() > 1) {
          const s = this.screenScale();
          this.centre.set({ x: g.centre.x - dx / s, y: g.centre.y - dy / s });
        }
        return;
      }
      case 'place':
        this.magnifierAt.set(this.toTurned(event));
        return;
      case 'scale-end': {
        const ends = this.store.scaleEnds();
        const p = this.toImage(this.toTurned(event));
        if (ends && p) this.store.moveScaleEnds(g.end === 'a' ? p : ends.a, g.end === 'b' ? p : ends.b);
        return;
      }
      case 'opening-end': {
        const shape = this.roomShapes().find((r) => r.id === g.roomId);
        const opening = this.store.draft().rooms.find((r) => r.id === g.roomId)?.openings[g.index];
        if (!shape || !opening) return;
        const a = shape.turned[opening.wallIndex];
        const b = shape.turned[(opening.wallIndex + 1) % shape.turned.length];
        const length = distance(a, b);
        const along = length > 0 ? projectOntoSegment(a, b, this.toTurned(event)).along / length : 0;
        this.store.updateOpening(g.roomId, g.index, { [g.end]: along });
        return;
      }
    }
  }

  protected up(event: PointerEvent): void {
    const g = this.gesture;
    this.pointers.delete(event.pointerId);
    if (g?.kind === 'pinch') {
      // Lifting one finger of a pinch must not place anything.
      if (this.pointers.size === 0) this.gesture = null;
      return;
    }
    this.gesture = null;
    if (g?.kind === 'tap' && !g.moved) {
      this.act(this.toTurned(event));
    } else if (g?.kind === 'place') {
      const at = this.magnifierAt();
      this.magnifierAt.set(null);
      if (at) this.act(at);
    }
  }

  protected cancel(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    this.gesture = null;
    this.magnifierAt.set(null);
  }

  protected key(event: KeyboardEvent): void {
    const { w, h } = this.turned();
    const step = this.px(event.shiftKey ? 1 : 10);
    const c = this.keyCursor() ?? this.currentCentre();
    const moveBy = (dx: number, dy: number) => {
      event.preventDefault();
      this.keyCursor.set({ x: clamp(c.x + dx, 0, w), y: clamp(c.y + dy, 0, h) });
    };
    switch (event.key) {
      case 'ArrowLeft':
        return moveBy(-step, 0);
      case 'ArrowRight':
        return moveBy(step, 0);
      case 'ArrowUp':
        return moveBy(0, -step);
      case 'ArrowDown':
        return moveBy(0, step);
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.keyCursor.set(c);
        this.act(c);
        return;
      case 'Escape':
        if (this.store.outline().length > 0) {
          this.store.cancelOutline();
          this.announcement.set('Outline dropped.');
        } else if (this.store.mode() !== 'select') {
          this.store.mode.set('select');
        }
        return;
      case 'Backspace':
        if (this.store.mode() === 'trace' && this.store.outline().length > 0) {
          event.preventDefault();
          this.store.removeLastOutlinePoint();
          this.announcement.set('Last corner removed.');
        }
        return;
      case '+':
      case '=':
        return this.zoomBy(1.5, c);
      case '-':
        return this.zoomBy(1 / 1.5, c);
    }
  }

  /** Signed image links expire; fetch fresh ones, at most once a minute. */
  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.urlFailedAt() < 60_000) return;
    this.urlFailedAt.set(now);
    void this.store.refreshUrls();
  }

  /** What a click (or Enter) at `turned` does in the current mode. */
  act(turned: Point): void {
    switch (this.store.mode()) {
      case 'trace':
        return this.placeCorner(turned);
      case 'opening':
        return this.placeOpening(turned);
      case 'select': {
        const hit = [...this.roomShapes()].reverse().find((r) => pointInPolygon(turned, r.turned));
        this.store.selectedRoomId.set(hit?.id ?? null);
        return;
      }
      default:
        return;
    }
  }

  private placeCorner(turned: Point): void {
    const target = this.snapped(turned);
    if (!target) return;
    const frame = this.store.frame();
    const outline = this.store.outline();
    if (!frame) return;
    const planOutline = outline.map((p) => pixelToPlan(p, frame));
    const closeMm = this.px(TRACE_LIMITS.snapScreenPx) * frame.mmPerPixel;
    if (closesOutline(planOutline, target.plan, closeMm)) {
      const id = this.store.closeOutline();
      const view = this.store.rooms().find((r) => r.room.id === id);
      this.announcement.set(
        view
          ? `${view.room.name} traced: ${formatLength(view.widthMm, this.units())} by ${formatLength(view.depthMm, this.units())}.`
          : 'Room traced.',
      );
      return;
    }
    const image = planToPixel(target.plan, frame);
    const plan = this.store.plan();
    if (!plan || image.x < 0 || image.y < 0 || image.x > plan.width || image.y > plan.height) return;
    this.store.addOutlinePoint(image);
    const previous = planOutline[planOutline.length - 1];
    this.announcement.set(
      previous
        ? `Corner ${outline.length + 1}. Wall ${formatLength(distance(previous, target.plan), this.units())}.`
        : 'First corner placed.',
    );
  }

  private placeOpening(turned: Point): void {
    let best: { roomId: string; wallIndex: number; at: number; distance: number } | null = null;
    for (const shape of this.roomShapes()) {
      const n = shape.turned.length;
      shape.turned.forEach((a, i) => {
        const b = shape.turned[(i + 1) % n];
        const hit = projectOntoSegment(a, b, turned);
        const length = distance(a, b);
        if (length > 0 && hit.distance <= this.px(WALL_PICK_PX) && (!best || hit.distance < best.distance)) {
          best = { roomId: shape.id, wallIndex: i, at: hit.along / length, distance: hit.distance };
        }
      });
    }
    const found = best as { roomId: string; wallIndex: number; at: number } | null;
    if (!found) {
      this.announcement.set('That is not on a wall of a traced room.');
      return;
    }
    this.store.addOpening(found.roomId, found.wallIndex, this.store.openingType(), found.at);
    this.store.selectedRoomId.set(found.roomId);
    this.announcement.set(`${this.store.openingType()} added to wall ${found.wallIndex + 1}.`);
  }

  /** The point a click would use, snapped while tracing: in turned pixels and plan millimetres. */
  private snapped(turned: Point): { turned: Point; plan: Point } | null {
    const frame = this.store.frame();
    if (!frame) return null;
    const mm = frame.mmPerPixel;
    const raw = { x: turned.x * mm, y: turned.y * mm };
    if (this.store.mode() !== 'trace') return { turned, plan: raw };
    const outline = this.store.outline().map((p) => pixelToPlan(p, frame));
    const corners = [...tracedCorners(this.store.draft().rooms, frame), ...outline];
    const snap = snapTracePoint(
      raw,
      outline[outline.length - 1] ?? null,
      corners,
      this.px(TRACE_LIMITS.snapScreenPx) * mm,
    );
    return { turned: { x: snap.point.x / mm, y: snap.point.y / mm }, plan: snap.point };
  }

  private currentCentre(): Point {
    const { w, h } = this.turned();
    return this.centre() ?? { x: w / 2, y: h / 2 };
  }

  /** A pointer position in turned image pixels (the viewBox is fitted "meet", centred). */
  private toTurned(event: { clientX: number; clientY: number }): Point {
    const svg = this.svg()?.nativeElement;
    const rect = svg?.getBoundingClientRect();
    const [x, y, vw, vh] = this.viewBox().split(' ').map(Number);
    if (!rect || rect.width === 0 || rect.height === 0) {
      return { x: x + vw / 2, y: y + vh / 2 };
    }
    const s = Math.min(rect.width / vw, rect.height / vh);
    const offX = (rect.width - vw * s) / 2;
    const offY = (rect.height - vh * s) / 2;
    return { x: x + (event.clientX - rect.left - offX) / s, y: y + (event.clientY - rect.top - offY) / s };
  }

  private toImage(turned: Point): Point | null {
    const frame = this.turnFrame();
    const plan = this.store.plan();
    if (!frame || !plan) return null;
    const p = planToPixel(turned, frame);
    return { x: clamp(p.x, 0, plan.width), y: clamp(p.y, 0, plan.height) };
  }
}

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
