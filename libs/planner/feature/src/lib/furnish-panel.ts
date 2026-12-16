import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { LucideArrowLeft } from '@lucide/angular';
import type { LengthUnits } from '@spacecraft/planner/engine';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { CatalogueGrid } from './catalogue-grid';
import { CataloguePanel } from './catalogue-panel';
import { FURNISH_ROOMS, type FurnishRoom } from './furnish-rooms.generated';

/** Where the planner's own assets are served (both apps copy them there). */
export const PLANNER_ASSET_BASE = '/planner/';

const CURATED = new Set(FURNISH_ROOMS.flatMap((r) => r.itemIds));

/**
 * A room's furniture: its curated list in order, then active items of its category that no room lists (added later
 * from the admin console), by name. Retired and unknown items are left out.
 */
export function roomItems(
  room: FurnishRoom,
  catalogue: readonly CatalogueItemResponse[],
): CatalogueItemResponse[] {
  const active = new Map(catalogue.filter((i) => i.isActive).map((i) => [i.id, i]));
  const curated = room.itemIds.flatMap((id) => active.get(id) ?? []);
  const extra = [...active.values()]
    .filter((i) => room.category !== null && i.category === room.category && !CURATED.has(i.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...curated, ...extra];
}

/**
 * Furnish (ADR-128): rooms as photo tiles, each opening that room's furniture, or the whole catalogue by category.
 */
@Component({
  selector: 'sc-furnish-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CatalogueGrid, CataloguePanel, LucideArrowLeft],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: var(--sc-space-3);
      min-height: 0;
    }
    .modes {
      display: flex;
    }
    .mode {
      flex: 1;
      min-height: 2.5rem;
      border: var(--sc-border-width) solid var(--sc-color-border);
      background: var(--sc-color-surface);
      color: var(--sc-color-text);
      font: inherit;
      font-size: var(--sc-text-sm, 0.875rem);
      cursor: pointer;
    }
    .mode:first-child {
      border-radius: var(--sc-radius-md) 0 0 var(--sc-radius-md);
    }
    .mode:last-child {
      border-inline-start: none;
      border-radius: 0 var(--sc-radius-md) var(--sc-radius-md) 0;
    }
    .mode[aria-pressed='true'] {
      background: var(--sc-color-text);
      color: var(--sc-color-text-inverse);
    }
    .mode:focus-visible,
    .room:focus-visible,
    .back:focus-visible {
      outline: none;
      box-shadow: var(--sc-focus-ring);
    }
    .rooms {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
      gap: var(--sc-space-2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .room {
      position: relative;
      display: block;
      width: 100%;
      aspect-ratio: 4 / 3;
      padding: 0;
      border: none;
      border-radius: var(--sc-radius-md);
      overflow: hidden;
      background: var(--sc-color-surface-sunken);
      color: #fff;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .room img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      transition: transform 200ms ease-out;
    }
    @media (hover: hover) {
      .room:hover img {
        transform: scale(1.04);
      }
    }
    .room span {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0;
      padding: var(--sc-space-4) var(--sc-space-2) var(--sc-space-2);
      background: linear-gradient(to top, rgb(0 0 0 / 0.7), transparent);
      font-size: var(--sc-text-sm, 0.875rem);
      font-weight: 600;
    }
    .head {
      display: flex;
      align-items: center;
      gap: var(--sc-space-2);
    }
    .head h3 {
      margin: 0;
      font-family: var(--sc-font-sans, sans-serif);
      font-size: 1rem;
      font-weight: 600;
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
    .count {
      margin: 0;
      font-size: var(--sc-text-sm, 0.875rem);
    }
    @media (prefers-reduced-motion: reduce) {
      .room img {
        transition: none;
      }
    }
  `,
  template: `
    <div class="modes" role="group" aria-label="Browse furniture by">
      <button class="mode" type="button" [attr.aria-pressed]="mode() === 'rooms'" (click)="showRooms()">
        Rooms
      </button>
      <button
        class="mode"
        type="button"
        [attr.aria-pressed]="mode() === 'categories'"
        (click)="mode.set('categories')"
      >
        Categories
      </button>
    </div>

    @if (mode() === 'categories') {
      <sc-catalogue-panel
        [items]="items()"
        [units]="units()"
        [resolveUrl]="resolveUrl()"
        [favourites]="favourites()"
        (added)="added.emit($event)"
        (favourite)="favourite.emit($event)"
      />
    } @else if (openRoom(); as room) {
      <div class="head">
        <button class="back" type="button" (click)="closeRoom()">
          <svg lucideArrowLeft aria-hidden="true"></svg> All rooms
        </button>
        <h3 id="sc-furnish-room" tabindex="-1">{{ room.name }}</h3>
      </div>
      <p class="count sc-muted">
        {{ openItems().length }} {{ openItems().length === 1 ? 'item' : 'items' }}. Drag one into the room, or
        press it to add it.
      </p>
      <sc-catalogue-grid
        [items]="openItems()"
        [units]="units()"
        [resolveUrl]="resolveUrl()"
        [favourites]="favourites()"
        [label]="room.name + ' furniture'"
        emptyText="No furniture for this room yet."
        (added)="added.emit($event)"
        (favourite)="favourite.emit($event)"
      />
    } @else {
      <ul class="rooms" aria-label="Rooms">
        @for (room of rooms; track room.id) {
          <li>
            <button class="room" type="button" [attr.data-room]="room.id" (click)="open(room.id)">
              <img [src]="assetBase + room.photo" alt="" loading="lazy" />
              <span>{{ room.name }}</span>
            </button>
          </li>
        }
      </ul>
    }
  `,
})
export class FurnishPanel {
  readonly items = input.required<readonly CatalogueItemResponse[]>();
  readonly units = input<LengthUnits>('metric');
  readonly resolveUrl = input<(path: string) => string | null>((path) => path);
  readonly favourites = input<ReadonlySet<string>>(new Set());

  readonly added = output<string>();
  readonly favourite = output<string>();

  protected readonly rooms = FURNISH_ROOMS;
  protected readonly assetBase = PLANNER_ASSET_BASE;
  private readonly injector = inject(Injector);
  protected readonly mode = signal<'rooms' | 'categories'>('rooms');
  private readonly openId = signal<string | null>(null);
  protected readonly openRoom = computed(() => FURNISH_ROOMS.find((r) => r.id === this.openId()) ?? null);
  protected readonly openItems = computed(() => {
    const room = this.openRoom();
    return room ? roomItems(room, this.items()) : [];
  });

  protected open(id: string): void {
    this.openId.set(id);
    // Focus follows into the room, so a keyboard or screen reader user lands on its name.
    afterNextRender(() => document.getElementById('sc-furnish-room')?.focus(), { injector: this.injector });
  }

  protected closeRoom(): void {
    const id = this.openId();
    this.openId.set(null);
    afterNextRender(() => document.querySelector<HTMLElement>(`.room[data-room="${id}"]`)?.focus(), {
      injector: this.injector,
    });
  }

  protected showRooms(): void {
    this.mode.set('rooms');
  }
}
