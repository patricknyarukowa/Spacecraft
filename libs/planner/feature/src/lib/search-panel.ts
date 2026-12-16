import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { CatalogueGrid } from './catalogue-grid';

/** Something Build can add, found by Search alongside the furniture (PLAN 18.1). */
export interface BuildEntry {
  readonly id: string;
  readonly label: string;
  /** Where it is in Build, shown under its name ("Doors", "Walls"). */
  readonly group: string;
  /** Other words it is found by. */
  readonly keywords?: string;
}

/** Every word must appear in the text. */
export function matchesWords(text: string, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = text.toLowerCase();
  return words.length > 0 && words.every((w) => haystack.includes(w));
}

/** Search (PLAN 18.1): the furniture catalogue and Build's entries at once, grouped by where they come from. */
@Component({
  selector: 'sc-search-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CatalogueGrid],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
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
    .entry:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    h3 {
      margin: var(--sc-space-2) 0 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .entries {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .entry {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      width: 100%;
      min-height: 2.75rem;
      padding: var(--sc-space-2);
      border: var(--sc-border-width) solid var(--sc-color-border);
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      text-align: start;
      cursor: pointer;
    }
    .entry small {
      color: var(--sc-color-text-muted);
    }
    .hint {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
  `,
  template: `
    <label class="sc-visually-hidden" for="sc-planner-search">Search furniture and building parts</label>
    <input
      id="sc-planner-search"
      class="search"
      type="search"
      placeholder="Search: sofa, door, column…"
      autocomplete="off"
      [value]="query()"
      (input)="query.set($any($event.target).value)"
    />
    @if (query().trim() === '') {
      <p class="hint sc-muted">Type a word to look through the furniture and Build at once.</p>
    } @else {
      <p class="hint sc-muted" aria-live="polite">{{ summary() }}</p>
      @if (entries().length > 0) {
        <h3>Build</h3>
        <ul class="entries" aria-label="Build">
          @for (e of entries(); track e.id) {
            <li>
              <button class="entry" type="button" (click)="build.emit(e.id)">
                {{ e.label }} <small>{{ e.group }}</small>
              </button>
            </li>
          }
        </ul>
      }
      @if (furniture().length > 0) {
        <h3>Furniture</h3>
        <sc-catalogue-grid
          [items]="furniture()"
          [units]="units()"
          [resolveUrl]="resolveUrl()"
          [favourites]="favourites()"
          label="Furniture"
          (added)="added.emit($event)"
          (favourite)="favourite.emit($event)"
        />
      }
    }
  `,
})
export class SearchPanel {
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly buildEntries = input<readonly BuildEntry[]>([]);
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());

  readonly added = output<string>();
  readonly favourite = output<string>();
  /** A Build entry was pressed. */
  readonly build = output<string>();

  protected readonly query = signal('');
  protected readonly entries = computed(() =>
    this.buildEntries().filter((e) =>
      matchesWords(`${e.label} ${e.group} ${e.keywords ?? ''}`, this.query()),
    ),
  );
  protected readonly furniture = computed(() =>
    this.items()
      .filter((i) => i.isActive && matchesWords(i.name, this.query()))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  protected readonly summary = computed(() => {
    const total = this.entries().length + this.furniture().length;
    return total === 0
      ? 'Nothing matches. Try another word.'
      : `${total} ${total === 1 ? 'result' : 'results'}.`;
  });
}
