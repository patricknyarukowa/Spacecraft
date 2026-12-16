import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { formatLength, type LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueCategory, CatalogueItemResponse } from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE } from './design-view-3d';

export const CATEGORY_LABELS: Readonly<Record<CatalogueCategory, string>> = {
  bedroom: 'Bedroom',
  living: 'Living',
  kitchen: 'Kitchen',
  bathroom: 'Bathroom',
  office: 'Office',
  decor: 'Decor',
  construction: 'Construction',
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
 * The furniture catalogue (CLAUDE.md section 5): search by name, filter by category and size, then drag an item
 * onto the plan or 3D view, or press it to add it in the middle of the room. Each card is a button, so the
 * catalogue works with a keyboard and on touch screens where drag and drop does not.
 */
@Component({
  selector: 'sc-catalogue-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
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
    .card:focus-visible,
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
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .card {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-1);
      width: 100%;
      padding: var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      text-align: start;
      cursor: grab;
      transition: border-color 150ms ease-out;
    }
    .card:hover {
      border-color: var(--sc-color-text-muted);
    }
    .card img,
    .card .placeholder {
      width: 100%;
      aspect-ratio: 1;
      object-fit: contain;
      border-radius: var(--sc-radius-sm);
      background: var(--sc-color-surface-sunken);
    }
    .name {
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 500;
      line-height: 1.3;
    }
    .size {
      font-size: var(--sc-text-xs, 0.75rem);
      color: var(--sc-color-text-muted);
    }
    @media (prefers-reduced-motion: reduce) {
      .card {
        transition: none;
      }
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
          <option [value]="s.id">{{ s.label }}</option>
        }
      </select>
    </label>
    <p class="count sc-muted" aria-live="polite">
      {{ shown().length }} {{ shown().length === 1 ? 'item' : 'items' }}. Drag one into the room, or press it
      to add it.
    </p>
    <ul class="grid">
      @for (item of shown(); track item.id) {
        <li>
          <button
            class="card"
            type="button"
            draggable="true"
            (dragstart)="onDragStart($event, item)"
            (click)="added.emit(item.id)"
          >
            @if (item.thumbnailUrl && resolveUrl()(item.thumbnailUrl); as src) {
              <img [src]="src" alt="" loading="lazy" draggable="false" />
            } @else {
              <span class="placeholder"></span>
            }
            <span class="name"><span class="sc-visually-hidden">Add </span>{{ item.name }}</span>
            <span class="size">{{ dimensions(item) }}</span>
          </button>
        </li>
      } @empty {
        <li class="sc-muted">Nothing matches. Try another search or category.</li>
      }
    </ul>
  `,
})
export class CataloguePanel {
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);

  readonly added = output<string>();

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

  protected dimensions(item: CatalogueItemResponse): string {
    const u = this.units();
    return `${formatLength(item.widthMm, u)} × ${formatLength(item.depthMm, u)} × ${formatLength(item.heightMm, u)}`;
  }

  protected onDragStart(event: DragEvent, item: CatalogueItemResponse): void {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData(CATALOGUE_DRAG_TYPE, item.id);
    event.dataTransfer.effectAllowed = 'copy';
  }
}
