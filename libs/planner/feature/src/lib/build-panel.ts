import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import {
  LucideArrowLeft,
  LucideBrickWall,
  LucideChevronDown,
  LucidePencilRuler,
  LucideScaling,
  LucideWandSparkles,
} from '@lucide/angular';
import type { LengthUnits, OpeningType, RoomShape } from '@spacecraft/planner/engine';
import { OpeningGallery, OpeningSymbol, type OpeningChoice } from '@spacecraft/planner/floorplan';
import type { CatalogueItemResponse, RoomGeometry } from '@spacecraft/shared/models';
import { CatalogueGrid } from './catalogue-grid';
import { RoomPanel } from './room-panel';
import type { BuildEntry } from './search-panel';

/** What Search finds in Build (PLAN 18.1); ids are what {@link BuildPanel} and the planner act on. */
export const BUILD_ENTRIES: readonly BuildEntry[] = [
  { id: 'draw-walls', label: 'Draw walls', group: 'Walls', keywords: 'interior partition' },
  { id: 'add-wall', label: 'Add a wall', group: 'Walls', keywords: 'interior partition' },
  { id: 'room-wizard', label: 'Room wizard', group: 'Room shapes', keywords: 'furnish layout automatic' },
  { id: 'door:single', label: 'Door', group: 'Doors', keywords: 'room' },
  { id: 'door:double', label: 'Double door', group: 'Doors', keywords: 'french' },
  { id: 'door:sliding', label: 'Sliding door', group: 'Doors', keywords: 'patio' },
  { id: 'door:entry', label: 'Entry door', group: 'Doors', keywords: 'front main' },
  { id: 'door:garage', label: 'Garage door', group: 'Doors', keywords: 'roller sectional' },
  { id: 'passage', label: 'Doorway', group: 'Archways', keywords: 'opening passage' },
  { id: 'passage:arch', label: 'Arched doorway', group: 'Archways', keywords: 'arch opening passage' },
  { id: 'window:casement', label: 'Window', group: 'Windows', keywords: 'casement' },
  { id: 'window:sliding', label: 'Sliding window', group: 'Windows' },
  { id: 'window:fixed', label: 'Fixed window', group: 'Windows', keywords: 'picture' },
  { id: 'shape:rectangle', label: 'Rectangle room', group: 'Room shapes' },
  { id: 'shape:l', label: 'L-shaped room', group: 'Room shapes' },
  { id: 'shape:t', label: 'T-shaped room', group: 'Room shapes' },
  { id: 'shape:u', label: 'U-shaped room', group: 'Room shapes' },
  { id: 'shape:cut-corner', label: 'Room with a cut corner', group: 'Room shapes', keywords: 'chamfer' },
  { id: 'shape:angled', label: 'Angled room', group: 'Room shapes', keywords: 'slanted' },
];

/** A Build page behind a tile (ADR-134). */
export type BuildPage =
  'room' | 'walls' | 'doors' | 'windows' | 'archways' | 'columns' | 'fireplaces' | 'partitions' | 'forms';

type ConstructionGroup = 'columns' | 'fireplaces' | 'partitions' | 'forms';

const OPENING_PAGES: Record<'doors' | 'windows' | 'archways', { type: OpeningType; choice: OpeningChoice }> =
  {
    doors: { type: 'door', choice: { type: 'door', style: 'single' } },
    windows: { type: 'window', choice: { type: 'window', style: 'casement' } },
    archways: { type: 'passage', choice: { type: 'passage', style: 'arch' } },
  };

const TITLES: Record<BuildPage, string> = {
  room: 'Size and shape',
  walls: 'Walls inside',
  doors: 'Doors',
  windows: 'Windows',
  archways: 'Archways',
  columns: 'Columns',
  fireplaces: 'Fireplaces and stoves',
  partitions: 'Partitions',
  forms: 'Forms',
};

/** Which construction group an item belongs to, from its name; anything else is a form. */
export function constructionGroup(item: Pick<CatalogueItemResponse, 'name'>): ConstructionGroup {
  const name = item.name.toLowerCase();
  if (/column|pillar/.test(name)) return 'columns';
  if (/fireplace|stove/.test(name)) return 'fireplaces';
  if (/screen|partition|divider/.test(name)) return 'partitions';
  return 'forms';
}

/**
 * Build (PLAN 18.4, ADR-134): two groups that fold open and shut, like Planner 5D's, each a grid of tiles two
 * across. Create room has the room's size and shape, drawing walls inside it and adding one; Construction has doors,
 * windows, archways, columns, fireplaces, partitions and forms. A tile either acts at once (Draw walls, Add a wall)
 * or opens its page, with a way back.
 */
@Component({
  selector: 'sc-build-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CatalogueGrid,
    OpeningGallery,
    OpeningSymbol,
    RoomPanel,
    LucideArrowLeft,
    LucideBrickWall,
    LucideChevronDown,
    LucidePencilRuler,
    LucideScaling,
    LucideWandSparkles,
  ],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    section {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-2);
    }
    h3 {
      margin: 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-base, 1rem);
      font-weight: 600;
    }
    .group {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      min-height: 2.75rem;
      padding: 0 var(--sc-space-1);
      border: none;
      border-radius: var(--sc-radius-md);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .group svg {
      width: 1.125rem;
      height: 1.125rem;
      transition: transform 180ms ease-out;
    }
    .group[aria-expanded='false'] svg {
      transform: rotate(-90deg);
    }
    .tiles {
      display: grid;
      /* Two across in the side panel, three on a phone's wider sheet. */
      grid-template-columns: repeat(auto-fill, minmax(6.75rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tile {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-1);
      width: 100%;
      height: 100%;
      padding: var(--sc-space-1);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 500;
      text-align: start;
      cursor: pointer;
      transition: border-color 150ms ease-out;
    }
    @media (hover: hover) {
      .tile:hover,
      .group:hover {
        border-color: var(--sc-color-text-muted);
        background-color: var(--sc-color-surface-sunken);
      }
      .tile:hover {
        background-color: var(--sc-color-surface);
      }
    }
    .tile[aria-pressed='true'] {
      border-color: var(--sc-color-accent-strong);
      box-shadow: inset 0 0 0 1px var(--sc-color-accent-strong);
    }
    .tile:focus-visible,
    .group:focus-visible,
    .back:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .picture {
      display: grid;
      place-items: center;
      aspect-ratio: 4 / 3;
      padding: var(--sc-space-2);
      border-radius: var(--sc-radius-sm);
      background: var(--sc-color-surface-sunken);
      overflow: hidden;
    }
    .picture svg {
      width: 2.25rem;
      height: 2.25rem;
      stroke-width: 1.5;
    }
    .picture img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .picture sc-opening-symbol {
      width: 100%;
      height: 100%;
    }
    .label {
      padding: 0 var(--sc-space-1) var(--sc-space-1);
      line-height: 1.3;
    }
    .head {
      display: flex;
      align-items: center;
      gap: var(--sc-space-2);
    }
    .back {
      display: inline-flex;
      align-items: center;
      gap: var(--sc-space-1);
      min-height: 2.25rem;
      padding: 0 var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .back svg {
      width: 1rem;
      height: 1rem;
    }
    .small {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .drawing {
      margin: 0;
      padding: var(--sc-space-2) var(--sc-space-3);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface-sunken);
      font-size: var(--sc-text-sm, 0.875rem);
    }
    @media (prefers-reduced-motion: reduce) {
      .group svg,
      .tile {
        transition: none;
      }
    }
  `,
  template: `
    @if (page(); as p) {
      <div class="head">
        <button class="back" type="button" (click)="closePage()">
          <svg lucideArrowLeft aria-hidden="true"></svg> Build
        </button>
        <h3 id="sc-build-page" tabindex="-1">{{ titles[p] }}</h3>
      </div>
      @switch (p) {
        @case ('room') {
          <sc-room-panel
            [geometry]="geometry()"
            [units]="units()"
            [outsideCount]="outsideCount()"
            [duplicateCount]="duplicateCount()"
            (resized)="resized.emit($event)"
            (shaped)="shaped.emit($event)"
            (ceiling)="ceiling.emit($event)"
            (moveInside)="moveInside.emit()"
            (tidy)="tidy.emit()"
          />
        }
        @case ('walls') {
          <p class="sc-muted small">
            Draw walls inside the room on the plan: click where a wall starts and where it ends, and keep
            clicking for the next one. Esc or a double-click stops. Ends snap to corners and other walls;
            Shift draws at any angle.
          </p>
          <p class="sc-muted small">{{ interiorText() }}</p>
        }
        @case ('doors') {
          <p class="sc-muted small">{{ openingHint() }}</p>
          <sc-opening-gallery [types]="['door']" label="Doors to add" (chosen)="opening.emit($event)" />
        }
        @case ('windows') {
          <p class="sc-muted small">{{ openingHint() }}</p>
          <sc-opening-gallery [types]="['window']" label="Windows to add" (chosen)="opening.emit($event)" />
        }
        @case ('archways') {
          <p class="sc-muted small">{{ openingHint() }}</p>
          <sc-opening-gallery [types]="['passage']" label="Archways to add" (chosen)="opening.emit($event)" />
        }
        @default {
          <p class="sc-muted small">
            They move and resize like furniture. Drag one into the room, or press it.
          </p>
          <sc-catalogue-grid
            [items]="groupItems(p)"
            [units]="units()"
            [resolveUrl]="resolveUrl()"
            [favourites]="favourites()"
            [label]="titles[p]"
            emptyText="Nothing here yet."
            (added)="added.emit($event)"
            (favourite)="favourite.emit($event)"
          />
        }
      }
    } @else {
      @if (drawing()) {
        <p class="drawing" role="status">
          Drawing walls: click where each wall starts and ends on the plan. Esc or a double-click stops.
        </p>
      }
      <section aria-labelledby="sc-build-create">
        <h3>
          <button
            id="sc-build-create"
            class="group"
            type="button"
            aria-controls="sc-build-create-tiles"
            [attr.aria-expanded]="createOpen()"
            (click)="createOpen.set(!createOpen())"
          >
            Create room <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (createOpen()) {
          <ul id="sc-build-create-tiles" class="tiles">
            <li>
              <button class="tile" type="button" data-page="room" (click)="openPage('room')">
                <span class="picture"><svg lucideScaling aria-hidden="true"></svg></span>
                <span class="label">Size and shape</span>
              </button>
            </li>
            <li>
              <button
                class="tile"
                type="button"
                [attr.aria-pressed]="drawing()"
                (click)="drawingChange.emit(!drawing())"
              >
                <span class="picture"><svg lucidePencilRuler aria-hidden="true"></svg></span>
                <span class="label">{{ drawing() ? 'Stop drawing' : 'Draw walls' }}</span>
              </button>
            </li>
            <li>
              <button class="tile" type="button" data-tile="wizard" (click)="wizard.emit()">
                <span class="picture"><svg lucideWandSparkles aria-hidden="true"></svg></span>
                <span class="label">Room wizard</span>
              </button>
            </li>
            <li>
              <button class="tile" type="button" (click)="addWall.emit()">
                <span class="picture"><svg lucideBrickWall aria-hidden="true"></svg></span>
                <span class="label">Add a wall</span>
              </button>
            </li>
            @if (interiorCount() > 0) {
              <li>
                <button class="tile" type="button" data-page="walls" (click)="openPage('walls')">
                  <span class="picture"><svg lucideBrickWall aria-hidden="true"></svg></span>
                  <span class="label">Walls inside ({{ interiorCount() }})</span>
                </button>
              </li>
            }
          </ul>
        }
      </section>

      <section aria-labelledby="sc-build-construction">
        <h3>
          <button
            id="sc-build-construction"
            class="group"
            type="button"
            aria-controls="sc-build-construction-tiles"
            [attr.aria-expanded]="constructionOpen()"
            (click)="constructionOpen.set(!constructionOpen())"
          >
            Construction <svg lucideChevronDown aria-hidden="true"></svg>
          </button>
        </h3>
        @if (constructionOpen()) {
          <ul id="sc-build-construction-tiles" class="tiles">
            @for (o of openingPages; track o.page) {
              <li>
                <button class="tile" type="button" [attr.data-page]="o.page" (click)="openPage(o.page)">
                  <span class="picture"><sc-opening-symbol [choice]="o.choice" /></span>
                  <span class="label">{{ titles[o.page] }}</span>
                </button>
              </li>
            }
            @for (g of groups(); track g.page) {
              <li>
                <button class="tile" type="button" [attr.data-page]="g.page" (click)="openPage(g.page)">
                  <span class="picture">
                    @if (g.picture; as src) {
                      <img [src]="src" alt="" loading="lazy" />
                    }
                  </span>
                  <span class="label">{{ titles[g.page] }}</span>
                </button>
              </li>
            }
          </ul>
        }
      </section>
    }
  `,
})
export class BuildPanel {
  readonly geometry = input.required<RoomGeometry>();
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());
  readonly outsideCount = input(0);
  readonly duplicateCount = input(0);
  /** Drawing interior walls on the plan. */
  readonly drawing = input(false);
  /** The selected wall's name, where a new door or window goes. */
  readonly selectedWall = input<string | null>(null);
  /** The page open behind a tile; null shows the groups. The planner opens Size and shape from the room's ring. */
  readonly page = model<BuildPage | null>(null);

  readonly resized = output<{ axis: 'width' | 'length'; sizeMm: number }>();
  readonly shaped = output<RoomShape>();
  readonly ceiling = output<number>();
  readonly moveInside = output<void>();
  readonly tidy = output<void>();
  readonly drawingChange = output<boolean>();
  readonly addWall = output<void>();
  /** Rebuild and furnish the room with the room wizard (PLAN 19.2). */
  readonly wizard = output<void>();
  readonly opening = output<OpeningChoice>();
  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly titles = TITLES;
  protected readonly createOpen = signal(true);
  protected readonly constructionOpen = signal(true);
  protected readonly openingPages = (['doors', 'windows', 'archways'] as const).map((page) => ({
    page,
    choice: OPENING_PAGES[page].choice,
  }));
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly interiorCount = computed(() => this.geometry().interiorWalls?.length ?? 0);
  protected readonly interiorText = computed(() => {
    const n = this.interiorCount();
    return n === 0
      ? 'No walls inside the room yet.'
      : `${n} ${n === 1 ? 'wall' : 'walls'} inside the room. Select one in the plan or in 3D to size, move, hide or delete it.`;
  });
  private readonly construction = computed(() =>
    this.items()
      .filter((i) => i.isActive && i.category === 'construction')
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  /** The construction groups that have items, each pictured by its first item's thumbnail. */
  protected readonly groups = computed(() =>
    (['columns', 'fireplaces', 'partitions', 'forms'] as const)
      .map((page) => {
        const first = this.construction().find((i) => constructionGroup(i) === page);
        return first
          ? { page, picture: first.thumbnailUrl ? this.resolveUrl()(first.thumbnailUrl) : null }
          : null;
      })
      .filter((g) => g !== null),
  );
  protected readonly openingHint = computed(() => {
    const wall = this.selectedWall();
    return wall
      ? `Press one to add it to ${wall}. Drag it along the wall in the plan, and select it to change its size and style.`
      : 'Press one to add it to the wall with the most space, or select a wall first. Drag it along the wall in the plan, and select it to change its size and style.';
  });

  protected groupItems(page: BuildPage): CatalogueItemResponse[] {
    return this.construction().filter((i) => constructionGroup(i) === page);
  }

  protected openPage(page: BuildPage): void {
    this.page.set(page);
    // Focus follows into the page, so a keyboard or screen reader user lands on its name.
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>('#sc-build-page')?.focus(), {
      injector: this.injector,
    });
  }

  protected closePage(): void {
    const page = this.page();
    this.page.set(null);
    // Back to the tile that opened the page; its group may have been folded meanwhile, then to the first group.
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const tile = host.querySelector<HTMLElement>(`.tile[data-page="${page}"]`);
        (tile ?? host.querySelector<HTMLElement>('#sc-build-create'))?.focus();
      },
      { injector: this.injector },
    );
  }
}
