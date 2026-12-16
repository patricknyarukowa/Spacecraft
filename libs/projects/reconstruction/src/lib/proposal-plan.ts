import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { footprint, footprintCorners } from '@spacecraft/planner/engine';
import type { Proposal, RoomGeometry } from '@spacecraft/shared/models';
import { type ReviewChoices, itemTitle, openingTitle } from './reconstruction-model';

/** Something on the review's plan: a found item, or a door or window. */
export interface PlanPick {
  readonly kind: 'item' | 'opening';
  readonly id: string;
}

interface PlanShape {
  readonly viewBox: string;
  readonly outline: string;
  readonly walls: readonly { id: string; number: number; x: number; y: number; highlighted: boolean }[];
  readonly items: readonly {
    id: string;
    number: number;
    points: string;
    x: number;
    y: number;
    kept: boolean;
    name: string;
  }[];
  readonly openings: readonly {
    id: string;
    type: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    kept: boolean;
    name: string;
  }[];
  readonly fontSize: number;
}

/**
 * Top-down plan for the photo flow: walls numbered as in the wall choices and, in the review, the proposed furniture
 * (numbered as in the list; removed items are faded) and the doors and windows found. Plan y points north, so it is
 * flipped for SVG as in the floor-plan editor. Everything is drawn with attribute bindings, never HTML strings.
 */
@Component({
  selector: 'sc-proposal-plan',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.interactive]': 'interactive()' },
  template: `
    @if (shape(); as plan) {
      <svg
        [attr.viewBox]="plan.viewBox"
        preserveAspectRatio="xMidYMid meet"
        [attr.role]="interactive() ? 'group' : 'img'"
        [attr.aria-label]="label()"
      >
        <path class="room" [attr.d]="plan.outline" />
        @for (opening of plan.openings; track opening.id) {
          <g
            class="pick"
            [class.pick--on]="isPicked('opening', opening.id)"
            [attr.role]="interactive() ? 'button' : null"
            [attr.tabindex]="interactive() ? 0 : null"
            [attr.aria-label]="interactive() ? opening.name : null"
            [attr.aria-pressed]="interactive() ? isPicked('opening', opening.id) : null"
            (click)="pick('opening', opening.id)"
            (keydown.enter)="pick('opening', opening.id)"
            (keydown.space)="$event.preventDefault(); pick('opening', opening.id)"
          >
            <line
              [class]="opening.type === 'door' ? 'door' : 'window'"
              [class.faded]="!opening.kept"
              [attr.x1]="opening.x1"
              [attr.y1]="opening.y1"
              [attr.x2]="opening.x2"
              [attr.y2]="opening.y2"
            />
            @if (interactive()) {
              <line
                class="hit"
                [attr.x1]="opening.x1"
                [attr.y1]="opening.y1"
                [attr.x2]="opening.x2"
                [attr.y2]="opening.y2"
                [attr.stroke-width]="plan.fontSize * 1.6"
              />
            }
          </g>
        }
        @for (item of plan.items; track item.id) {
          <polygon
            class="item"
            [class.faded]="!item.kept"
            [class.pick--on]="isPicked('item', item.id)"
            [attr.points]="item.points"
            [attr.role]="interactive() ? 'button' : null"
            [attr.tabindex]="interactive() ? 0 : null"
            [attr.aria-label]="interactive() ? item.number + '. ' + item.name : null"
            [attr.aria-pressed]="interactive() ? isPicked('item', item.id) : null"
            (click)="pick('item', item.id)"
            (keydown.enter)="pick('item', item.id)"
            (keydown.space)="$event.preventDefault(); pick('item', item.id)"
          />
          <text
            class="number"
            [class.faded]="!item.kept"
            [attr.x]="item.x"
            [attr.y]="item.y"
            [attr.font-size]="plan.fontSize"
          >
            {{ item.number }}
          </text>
        }
        @for (wall of plan.walls; track wall.id) {
          <text
            class="wall"
            [class.wall--on]="wall.highlighted"
            [attr.x]="wall.x"
            [attr.y]="wall.y"
            [attr.font-size]="plan.fontSize"
          >
            {{ wall.number }}
          </text>
        }
      </svg>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    svg {
      display: block;
      width: 100%;
      max-height: 22rem;
      background: var(--sc-color-bg);
      border-radius: var(--sc-radius-md);
    }
    .room {
      fill: var(--sc-color-surface);
      stroke: var(--sc-color-text);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
    }
    .item {
      fill: var(--sc-color-accent-soft);
      stroke: var(--sc-color-accent-strong);
      stroke-width: 1.5;
      vector-effect: non-scaling-stroke;
    }
    .door,
    .window {
      stroke-width: 6;
      vector-effect: non-scaling-stroke;
    }
    .door {
      stroke: var(--sc-color-accent-strong);
    }
    .window {
      stroke: var(--sc-color-text-muted);
    }
    .faded {
      opacity: 0.3;
    }
    :host(.interactive) .item,
    :host(.interactive) .pick {
      cursor: pointer;
      outline: none;
    }
    .hit {
      stroke: transparent;
    }
    .item.pick--on,
    .item:focus-visible {
      fill: var(--sc-color-accent);
      stroke-width: 3;
    }
    .pick--on .door,
    .pick--on .window,
    .pick:focus-visible .door,
    .pick:focus-visible .window {
      stroke: var(--sc-color-accent);
      stroke-width: 10;
      opacity: 1;
    }
    .number {
      pointer-events: none;
    }
    .number {
      fill: var(--sc-color-text);
      text-anchor: middle;
      dominant-baseline: central;
      font-family: var(--sc-font-sans);
      font-weight: 600;
    }
    .wall {
      fill: var(--sc-color-text-muted);
      text-anchor: middle;
      dominant-baseline: central;
      font-family: var(--sc-font-sans);
    }
    .wall--on {
      fill: var(--sc-color-accent-strong);
      font-weight: 700;
    }
  `,
})
export class ProposalPlanComponent {
  readonly geometry = input.required<RoomGeometry>();
  readonly proposal = input<Proposal | null>(null);
  readonly choices = input<ReviewChoices | null>(null);
  readonly highlightWall = input<string | null>(null);
  readonly label = input('Floor plan with numbered walls');
  /** The review: items, doors and windows are buttons that pick their row (ADR-125). */
  readonly interactive = input(false);
  readonly picked = input<PlanPick | null>(null);
  readonly pickedChange = output<PlanPick>();

  protected isPicked(kind: PlanPick['kind'], id: string): boolean {
    const p = this.picked();
    return !!p && p.kind === kind && p.id === id;
  }

  protected pick(kind: PlanPick['kind'], id: string): void {
    if (this.interactive()) this.pickedChange.emit({ kind, id });
  }

  protected readonly shape = computed((): PlanShape | null => {
    const g = this.geometry();
    if (g.corners.length < 3) return null;
    const corners = new Map(g.corners.map((c) => [c.id, c]));
    const xs = g.corners.map((c) => c.x);
    const ys = g.corners.map((c) => c.y);
    const minX = Math.min(...xs);
    const maxY = Math.max(...ys);
    const width = Math.max(...xs) - minX;
    const depth = maxY - Math.min(...ys);
    const size = Math.max(width, depth);
    const margin = size * 0.1;
    const px = (x: number) => x - minX;
    const py = (y: number) => maxY - y;
    const outline = `${g.corners.map((c, i) => `${i === 0 ? 'M' : 'L'}${px(c.x)} ${py(c.y)}`).join(' ')} Z`;
    const inset = size * 0.06;
    const walls = g.walls.flatMap((w, i) => {
      const a = corners.get(w.from);
      const b = corners.get(w.to);
      if (!a || !b) return [];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      // Inward normal of a counter-clockwise plan: left of A to B.
      const nx = -(b.y - a.y) / length;
      const ny = (b.x - a.x) / length;
      const mx = (a.x + b.x) / 2 - nx * inset * 0.9;
      const my = (a.y + b.y) / 2 - ny * inset * 0.9;
      return [{ id: w.id, number: i + 1, x: px(mx), y: py(my), highlighted: w.id === this.highlightWall() }];
    });
    const proposal = this.proposal();
    const choices = this.choices();
    const items = (proposal?.items ?? []).map((item, i) => {
      const f = footprint(
        { x: item.position.x, y: item.position.y },
        item.rotationDeg,
        item.dimensionsMm.w,
        item.dimensionsMm.d,
      );
      return {
        id: item.id,
        number: i + 1,
        points: footprintCorners(f)
          .map((p) => `${px(p.x)},${py(p.y)}`)
          .join(' '),
        x: px(item.position.x),
        y: py(item.position.y),
        kept: choices ? choices.items.has(item.id) : true,
        name: itemTitle(item),
      };
    });
    const openings = (proposal?.openings ?? []).flatMap((o) => {
      const wall = g.walls.find((w) => w.id === o.wallId);
      const a = wall && corners.get(wall.from);
      const b = wall && corners.get(wall.to);
      if (!a || !b) return [];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / length;
      const uy = (b.y - a.y) / length;
      return [
        {
          id: o.id,
          type: o.type,
          x1: px(a.x + ux * o.offsetMm),
          y1: py(a.y + uy * o.offsetMm),
          x2: px(a.x + ux * (o.offsetMm + o.widthMm)),
          y2: py(a.y + uy * (o.offsetMm + o.widthMm)),
          kept: choices ? choices.openings.has(o.id) : true,
          name: openingTitle(o),
        },
      ];
    });
    return {
      viewBox: `${-margin} ${-margin} ${width + 2 * margin} ${depth + 2 * margin}`,
      outline,
      walls,
      items,
      openings,
      fontSize: size * 0.045,
    };
  });
}
