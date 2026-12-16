import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { CatalogueGrid } from './catalogue-grid';

/** My items (ADR-129): what the user added to designs lately, and the items they marked with a heart. */
@Component({
  selector: 'sc-my-items-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CatalogueGrid],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
    }
    h3 {
      margin: var(--sc-space-2) 0 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
  `,
  template: `
    <h3 id="sc-my-recent">Recent</h3>
    <sc-catalogue-grid
      [items]="recentItems()"
      [units]="units()"
      [resolveUrl]="resolveUrl()"
      [favourites]="favourites()"
      label="Recent"
      emptyText="Items you add to a design show here, on every device you use."
      (added)="added.emit($event)"
      (favourite)="favourite.emit($event)"
    />
    <h3 id="sc-my-favourites">Favourites</h3>
    <sc-catalogue-grid
      [items]="favouriteItems()"
      [units]="units()"
      [resolveUrl]="resolveUrl()"
      [favourites]="favourites()"
      label="Favourites"
      emptyText="Press the heart on any item to keep it here."
      (added)="added.emit($event)"
      (favourite)="favourite.emit($event)"
    />
  `,
})
export class MyItemsPanel {
  /** The active catalogue: listed items that were retired since are left out. */
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly recent = input<readonly string[]>([]);
  readonly favourites = input<ReadonlySet<string>>(new Set());
  /** Favourite ids newest first; `favourites` is the same as a set. */
  readonly favouriteOrder = input<readonly string[]>([]);
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);

  readonly added = output<string>();
  readonly favourite = output<string>();

  private readonly byId = computed(
    () =>
      new Map(
        this.items()
          .filter((i) => i.isActive)
          .map((i) => [i.id, i]),
      ),
  );
  protected readonly recentItems = computed(() => this.recent().flatMap((id) => this.byId().get(id) ?? []));
  protected readonly favouriteItems = computed(() =>
    this.favouriteOrder().flatMap((id) => this.byId().get(id) ?? []),
  );
}
