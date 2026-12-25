import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideHeart } from '@lucide/angular';
import { formatLength, type LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { CATALOGUE_DRAG_TYPE } from './design-view-3d';

/**
 * Catalogue cards (CLAUDE.md section 5): drag one onto the plan or 3D view, or press it to add it in the middle of
 * the room. Each card is a button, so it works with a keyboard and on touch screens where drag and drop does not.
 * The heart beside it (ADR-129) is a separate toggle button, never nested in the card.
 */
@Component({
  selector: 'sc-catalogue-grid',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideHeart],
  styles: `
    :host {
      display: block;
    }
    .grid {
      display: grid;
      /* Two across in the side panel, three on a phone (more when widened), at least two rows in view (ADR-134). */
      grid-template-columns: repeat(auto-fill, minmax(6.75rem, 1fr));
      gap: var(--sc-space-3) var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tile {
      position: relative;
    }
    .card {
      display: flex;
      flex-direction: column;
      gap: 0.125rem;
      width: 100%;
      height: 100%;
      padding: 0 0 var(--sc-space-1);
      border: none;
      border-radius: var(--sc-radius-md);
      background: none;
      color: var(--sc-color-text);
      font: inherit;
      text-align: start;
      cursor: grab;
    }
    @media (hover: hover) {
      .card:hover img,
      .card:hover .placeholder {
        background: var(--sc-color-accent-soft);
      }
    }
    .card:focus-visible,
    .heart:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .card img,
    .card .placeholder {
      width: 100%;
      aspect-ratio: 1;
      padding: var(--sc-space-2);
      object-fit: contain;
      border-radius: var(--sc-radius-md);
      background: var(--sc-color-surface-sunken);
      transition: background-color 150ms ease-out;
    }
    .name {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      padding-inline: 0.125rem;
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 500;
      line-height: 1.25;
    }
    .size {
      overflow: hidden;
      padding-inline: 0.125rem;
      font-size: var(--sc-text-xs, 0.75rem);
      line-height: 1.3;
      color: var(--sc-color-text-muted);
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .heart {
      position: absolute;
      inset-block-start: var(--sc-space-1);
      inset-inline-end: var(--sc-space-1);
      display: grid;
      place-items: center;
      width: 2rem;
      height: 2rem;
      padding: 0;
      border: none;
      border-radius: 999px;
      background: color-mix(in srgb, var(--sc-color-surface) 85%, transparent);
      color: var(--sc-color-text-muted);
      cursor: pointer;
    }
    .heart svg {
      width: 1.125rem;
      height: 1.125rem;
    }
    .heart[aria-pressed='true'] {
      color: var(--sc-color-accent-strong);
    }
    .heart[aria-pressed='true'] svg {
      fill: currentColor;
    }
    .empty {
      grid-column: 1 / -1;
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    @media (prefers-reduced-motion: reduce) {
      .card img,
      .card .placeholder {
        transition: none;
      }
    }
  `,
  template: `
    <ul class="grid" [attr.aria-label]="label() || null">
      @for (item of items(); track item.id) {
        <li class="tile">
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
            <span class="size" [title]="dimensions(item)">{{ dimensions(item) }}</span>
          </button>
          <button
            class="heart"
            type="button"
            [attr.aria-pressed]="favourites().has(item.id)"
            [attr.aria-label]="'Favourite ' + item.name"
            [title]="favourites().has(item.id) ? 'Remove from favourites' : 'Add to favourites'"
            (click)="favourite.emit(item.id)"
          >
            <svg lucideHeart aria-hidden="true"></svg>
          </button>
        </li>
      } @empty {
        <li class="empty sc-muted">{{ emptyText() }}</li>
      }
    </ul>
  `,
})
export class CatalogueGrid {
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());
  readonly emptyText = input('Nothing here yet.');
  /** Names the list for screen readers when a page shows several. */
  readonly label = input('');

  readonly added = output<string>();
  /** The heart was pressed: toggle this item. */
  readonly favourite = output<string>();

  protected dimensions(item: CatalogueItemResponse): string {
    const u = this.units();
    // One unit at the end in metres: with three, the card cut the height off.
    if (u === 'metric') {
      return `${[item.widthMm, item.depthMm, item.heightMm].map((mm) => (mm / 1000).toFixed(2)).join(' × ')} m`;
    }
    return `${formatLength(item.widthMm, u)} × ${formatLength(item.depthMm, u)} × ${formatLength(item.heightMm, u)}`;
  }

  protected onDragStart(event: DragEvent, item: CatalogueItemResponse): void {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData(CATALOGUE_DRAG_TYPE, item.id);
    event.dataTransfer.effectAllowed = 'copy';
  }
}
