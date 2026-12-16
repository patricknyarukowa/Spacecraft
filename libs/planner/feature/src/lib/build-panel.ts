import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LucideBrickWall, LucidePencilRuler } from '@lucide/angular';
import type { LengthUnits, RoomShape } from '@spacecraft/planner/engine';
import { OpeningGallery, type OpeningChoice } from '@spacecraft/planner/floorplan';
import type { CatalogueItemResponse, RoomGeometry } from '@spacecraft/shared/models';
import { Button } from '@spacecraft/shared/ui';
import { CatalogueGrid } from './catalogue-grid';
import { RoomPanel } from './room-panel';
import type { BuildEntry } from './search-panel';

/** What Search finds in Build (PLAN 18.1); ids are what {@link BuildPanel} and the planner act on. */
export const BUILD_ENTRIES: readonly BuildEntry[] = [
  { id: 'draw-walls', label: 'Draw walls', group: 'Walls', keywords: 'interior partition' },
  { id: 'add-wall', label: 'Add a wall', group: 'Walls', keywords: 'interior partition' },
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

/**
 * Build (PLAN 18.4): the room's shape, size and ceiling, interior walls (draw them in the plan, or add one to size and
 * move), doors, windows and archways for the selected wall or the one with most space, and construction items.
 */
@Component({
  selector: 'sc-build-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Button, CatalogueGrid, OpeningGallery, RoomPanel, LucideBrickWall, LucidePencilRuler],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    section {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
      padding-block-end: var(--sc-space-4);
      border-block-end: var(--sc-border-width) solid var(--sc-color-border);
    }
    section:last-child {
      border-block-end: none;
    }
    h3 {
      margin: var(--sc-space-1) 0 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-base, 1rem);
      font-weight: 600;
    }
    .small {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-2);
    }
    .actions svg {
      width: 1rem;
      height: 1rem;
    }
  `,
  template: `
    <section aria-labelledby="sc-build-room">
      <h3 id="sc-build-room">Room</h3>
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
    </section>

    <section aria-labelledby="sc-build-walls">
      <h3 id="sc-build-walls">Walls</h3>
      <p class="sc-muted small">
        Draw walls inside the room on the plan: click where a wall starts and where it ends, and keep clicking
        for the next one. Esc or a double-click stops. Ends snap to corners and other walls; Shift draws at
        any angle.
      </p>
      <div class="actions">
        <button
          scButton="secondary"
          size="sm"
          type="button"
          [attr.aria-pressed]="drawing()"
          (click)="drawingChange.emit(!drawing())"
        >
          <svg lucidePencilRuler aria-hidden="true"></svg> {{ drawing() ? 'Stop drawing' : 'Draw walls' }}
        </button>
        <button scButton="secondary" size="sm" type="button" (click)="addWall.emit()">
          <svg lucideBrickWall aria-hidden="true"></svg> Add a wall
        </button>
      </div>
      @if (interiorCount() > 0) {
        <p class="sc-muted small">
          {{ interiorCount() }} {{ interiorCount() === 1 ? 'wall' : 'walls' }} inside the room. Select one to
          size, move, hide or delete it.
        </p>
      }
    </section>

    <section aria-labelledby="sc-build-openings">
      <h3 id="sc-build-openings">Doors, windows and archways</h3>
      <p class="sc-muted small">{{ openingHint() }}</p>
      <sc-opening-gallery (chosen)="opening.emit($event)" />
    </section>

    <section aria-labelledby="sc-build-construction">
      <h3 id="sc-build-construction">Construction</h3>
      <p class="sc-muted small">
        Columns, fireplaces, a screen and simple forms. They move and resize like furniture.
      </p>
      <sc-catalogue-grid
        [items]="construction()"
        [units]="units()"
        [resolveUrl]="resolveUrl()"
        [favourites]="favourites()"
        label="Construction"
        emptyText="No construction items in the catalogue."
        (added)="added.emit($event)"
        (favourite)="favourite.emit($event)"
      />
    </section>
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

  readonly resized = output<{ axis: 'width' | 'length'; sizeMm: number }>();
  readonly shaped = output<RoomShape>();
  readonly ceiling = output<number>();
  readonly moveInside = output<void>();
  readonly tidy = output<void>();
  readonly drawingChange = output<boolean>();
  readonly addWall = output<void>();
  readonly opening = output<OpeningChoice>();
  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly interiorCount = computed(() => this.geometry().interiorWalls?.length ?? 0);
  protected readonly construction = computed(() =>
    this.items()
      .filter((i) => i.isActive && i.category === 'construction')
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly openingHint = computed(() => {
    const wall = this.selectedWall();
    return wall
      ? `Press one to add it to ${wall}. Drag it along the wall in the plan, and select it to change its size and style.`
      : 'Press one to add it to the wall with the most space, or select a wall first. Drag it along the wall in the plan, and select it to change its size and style.';
  });
}
