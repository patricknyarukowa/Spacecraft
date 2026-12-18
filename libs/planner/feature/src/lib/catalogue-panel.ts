import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueCategory, CatalogueItemResponse } from '@spacecraft/shared/models';
import { CatalogueGrid } from './catalogue-grid';

export const CATEGORY_LABELS: Readonly<Record<CatalogueCategory, string>> = {
  bedroom: 'Bedroom',
  living: 'Living',
  kitchen: 'Kitchen',
  bathroom: 'Bathroom',
  office: 'Office',
  decor: 'Decor',
  construction: 'Construction',
  outdoor: 'Outdoor',
};

const CATEGORIES = Object.keys(CATEGORY_LABELS) as CatalogueCategory[];

/** Size filter: the longer side of the footprint. */
const SIZES = [
  { id: 'any', label: 'Any size', max: Number.POSITIVE_INFINITY },
  { id: 'small', label: 'Up to 60 cm', max: 600 },
  { id: 'medium', label: 'Up to 1.2 m', max: 1200 },
  { id: 'large', label: 'Up to 2 m', max: 2000 },
] as const;

type SizeId = (typeof SIZES)[number]['id'];

/**
 * The furniture catalogue by category (CLAUDE.md section 5, Furnish → Categories): search by name, filter by
 * category and size, then drag an item onto the plan or 3D view, or press it to add it.
 */
@Component({
  selector: 'sc-catalogue-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CatalogueGrid],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
      min-height: 0;
    }
    .search {
      width: 100%;
      min-height: 2.75rem;
      padding: 0 var(--sc-space-3);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
    }
    .search:focus-visible,
    .chip:focus-visible,
    select:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: var(--sc-space-1);
    }
    .chip {
      min-height: 2.25rem;
      padding: 0 var(--sc-space-3);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: 999px;
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .chip[aria-pressed='true'] {
      background: var(--sc-color-text);
      color: var(--sc-color-text-inverse);
      border-color: var(--sc-color-text);
    }
    select {
      min-height: 2.25rem;
      padding: 0 var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    .count {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
  `,
  template: `
    <label class="sc-visually-hidden" for="sc-catalogue-search">Search furniture</label>
    <input
      id="sc-catalogue-search"
      class="search"
      type="search"
      placeholder="Search furniture"
      autocomplete="off"
      [value]="search()"
      (input)="search.set($any($event.target).value)"
    />
    <div class="filters" role="group" aria-label="Category">
      <button
        class="chip"
        type="button"
        [attr.aria-pressed]="category() === null"
        (click)="category.set(null)"
      >
        All
      </button>
      @for (c of categories; track c) {
        <button class="chip" type="button" [attr.aria-pressed]="category() === c" (click)="category.set(c)">
          {{ labels[c] }}
        </button>
      }
    </div>
    <label class="filters">
      <span class="sc-visually-hidden">Size</span>
      <select [value]="size()" (change)="size.set($any($event.target).value)">
        @for (s of sizes; track s.id) {
          <option [value]="s.id" [selected]="s.id === size()">{{ s.label }}</option>
        }
      </select>
    </label>
    <p class="count sc-muted" aria-live="polite">
      {{ shown().length }} {{ shown().length === 1 ? 'item' : 'items' }}. Drag one into the room, or press it
      to add it.
    </p>
    <sc-catalogue-grid
      [items]="shown()"
      [units]="units()"
      [resolveUrl]="resolveUrl()"
      [favourites]="favourites()"
      emptyText="Nothing matches. Try another search or category."
      (added)="added.emit($event)"
      (favourite)="favourite.emit($event)"
    />
  `,
})
export class CataloguePanel {
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());

  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly categories = CATEGORIES;
  protected readonly labels = CATEGORY_LABELS;
  protected readonly sizes = SIZES;
  protected readonly search = signal('');
  protected readonly category = signal<CatalogueCategory | null>(null);
  protected readonly size = signal<SizeId>('any');

  protected readonly shown = computed(() => {
    const words = this.search().trim().toLowerCase().split(/\s+/).filter(Boolean);
    const category = this.category();
    const max = SIZES.find((s) => s.id === this.size())?.max ?? Number.POSITIVE_INFINITY;
    return this.items()
      .filter(
        (item) =>
          item.isActive &&
          (category === null || item.category === category) &&
          Math.max(item.widthMm, item.depthMm) <= max &&
          words.every((w) => item.name.toLowerCase().includes(w)),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}
