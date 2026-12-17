import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import {
  openingSymbol,
  svgArcPath,
  type OpeningStyle,
  type OpeningType,
  type WallFrame,
} from '@spacecraft/planner/engine';
import type { RoomGeometry } from '@spacecraft/shared/models';

export interface OpeningChoice {
  readonly type: OpeningType;
  readonly style?: OpeningStyle;
}

interface Tile extends OpeningChoice {
  readonly name: string;
  readonly gap: string;
  readonly lines: readonly (readonly [number, number, number, number])[];
  readonly arcs: readonly string[];
  readonly dashed: readonly (readonly [number, number, number, number])[];
}

/** A 1.8 m stretch of 100 mm wall running east, the room to the north, for drawing each tile's plan symbol. */
const WALL: WallFrame = {
  wall: { id: 'w', from: 'a', to: 'b', thicknessMm: 100 },
  index: 0,
  from: { id: 'a', x: 0, y: 0 },
  to: { id: 'b', x: 1800, y: 0 },
  length: 1800,
  ux: 1,
  uy: 0,
  nx: 0,
  ny: -1,
};

const CHOICES: readonly (OpeningChoice & { name: string; widthMm: number })[] = [
  { name: 'Door', type: 'door', style: 'single', widthMm: 820 },
  { name: 'Double door', type: 'door', style: 'double', widthMm: 1400 },
  { name: 'Sliding door', type: 'door', style: 'sliding', widthMm: 820 },
  { name: 'Entry door', type: 'door', style: 'entry', widthMm: 1000 },
  { name: 'Garage door', type: 'door', style: 'garage', widthMm: 1600 },
  { name: 'Doorway', type: 'passage', widthMm: 900 },
  { name: 'Arched doorway', type: 'passage', style: 'arch', widthMm: 900 },
  { name: 'Window', type: 'window', style: 'casement', widthMm: 1200 },
  { name: 'Sliding window', type: 'window', style: 'sliding', widthMm: 1500 },
  { name: 'Fixed window', type: 'window', style: 'fixed', widthMm: 1200 },
];

/** One opening's plan symbol on a stretch of wall, for gallery tiles and Build's group tiles (ADR-134). */
function openingTile(c: OpeningChoice & { name: string; widthMm: number }): Tile {
  const opening: RoomGeometry['openings'][number] = {
    id: 'o',
    wallId: 'w',
    type: c.type,
    offsetMm: (WALL.length - c.widthMm) / 2,
    widthMm: c.widthMm,
    heightMm: 2000,
    sillMm: 0,
    ...(c.type === 'door' ? { door: { hinge: 'left', swing: 'in' } } : {}),
    ...(c.style ? { style: c.style } : {}),
  };
  const symbol = openingSymbol(opening, WALL);
  return {
    type: c.type,
    ...(c.style ? { style: c.style } : {}),
    name: c.name,
    gap: symbol.gap.map((p) => `${p.x},${-p.y}`).join(' '),
    lines: symbol.lines.map(([a, b]) => [a.x, -a.y, b.x, -b.y] as const),
    arcs: symbol.arcs.map(svgArcPath),
    dashed: symbol.dashed.map(([a, b]) => [a.x, -a.y, b.x, -b.y] as const),
  };
}

const TILES: readonly Tile[] = CHOICES.map(openingTile);

/** The plan symbol of a door, window or doorway (a door, a casement window or an arch by default). */
@Component({
  selector: 'sc-opening-symbol',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
    }
    .wall {
      fill: var(--sc-color-text);
    }
    .gap {
      fill: var(--sc-color-surface);
    }
    .line,
    .arc {
      fill: none;
      stroke: var(--sc-color-text);
      stroke-width: 1.25;
      vector-effect: non-scaling-stroke;
    }
    .arc {
      stroke-dasharray: 3 2;
    }
  `,
  template: `
    @let tile = drawing();
    <svg viewBox="-100 -1050 2000 1250" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
      <rect class="wall" x="0" y="0" width="1800" height="100" />
      <polygon class="gap" [attr.points]="tile.gap" />
      @for (line of tile.lines; track $index) {
        <line class="line" [attr.x1]="line[0]" [attr.y1]="line[1]" [attr.x2]="line[2]" [attr.y2]="line[3]" />
      }
      @for (arc of tile.arcs; track $index) {
        <path class="arc" [attr.d]="arc" />
      }
      @for (line of tile.dashed; track $index) {
        <line class="arc" [attr.x1]="line[0]" [attr.y1]="line[1]" [attr.x2]="line[2]" [attr.y2]="line[3]" />
      }
    </svg>
  `,
})
export class OpeningSymbol {
  readonly choice = input.required<OpeningChoice>();
  protected readonly drawing = computed(() => {
    const c = this.choice();
    return (
      TILES.find((t) => t.type === c.type && (t.style ?? null) === (c.style ?? null)) ??
      TILES.find((t) => t.type === c.type) ??
      TILES[0]
    );
  });
}

/**
 * The kinds of door and window to add to a wall (ADR-123), each drawn with the symbol it has on the plan. Picking
 * one adds it at the middle of the wall's widest free stretch.
 */
@Component({
  selector: 'sc-opening-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }
    .gallery {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
      gap: var(--sc-space-2, 0.5rem);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    button {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.25rem;
      width: 100%;
      padding: 0.5rem 0.25rem;
      border: 1px solid var(--sc-color-border);
      border-radius: var(--sc-radius-md, 8px);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: 0.8125rem;
      cursor: pointer;
      transition: border-color 150ms ease-out;
    }
    button:hover {
      border-color: var(--sc-color-accent-strong);
    }
    button:focus-visible {
      outline: 2px solid var(--sc-color-accent-strong);
      outline-offset: 2px;
    }
    svg {
      width: 100%;
      height: 2.75rem;
    }
    .wall {
      fill: var(--sc-color-text);
    }
    .gap {
      fill: var(--sc-color-surface);
    }
    .line,
    .arc {
      fill: none;
      stroke: var(--sc-color-text);
      stroke-width: 1.25;
      vector-effect: non-scaling-stroke;
    }
    .arc {
      stroke-dasharray: 3 2;
    }
  `,
  template: `
    <ul class="gallery" [attr.aria-label]="label()">
      @for (tile of tiles(); track tile.name) {
        <li>
          <button type="button" (click)="chosen.emit(choice(tile))">
            <svg viewBox="-100 -1050 2000 1250" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
              <rect class="wall" x="0" y="0" width="1800" height="100" />
              <polygon class="gap" [attr.points]="tile.gap" />
              @for (line of tile.lines; track $index) {
                <line
                  class="line"
                  [attr.x1]="line[0]"
                  [attr.y1]="line[1]"
                  [attr.x2]="line[2]"
                  [attr.y2]="line[3]"
                />
              }
              @for (arc of tile.arcs; track $index) {
                <path class="arc" [attr.d]="arc" />
              }
              @for (line of tile.dashed; track $index) {
                <line
                  class="arc"
                  [attr.x1]="line[0]"
                  [attr.y1]="line[1]"
                  [attr.x2]="line[2]"
                  [attr.y2]="line[3]"
                />
              }
            </svg>
            {{ tile.name }}
          </button>
        </li>
      }
    </ul>
  `,
})
export class OpeningGallery {
  /** Only these kinds (Build shows doors, windows and archways apart, ADR-134); all of them by default. */
  readonly types = input<readonly OpeningType[] | null>(null);
  readonly label = input('Doors and windows to add');
  readonly chosen = output<OpeningChoice>();
  protected readonly tiles = computed(() => {
    const types = this.types();
    return types ? TILES.filter((t) => types.includes(t.type)) : TILES;
  });

  protected choice(tile: Tile): OpeningChoice {
    return tile.style ? { type: tile.type, style: tile.style } : { type: tile.type };
  }
}
