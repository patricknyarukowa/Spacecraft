import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucidePlus } from '@lucide/angular';
import { AdminApi, CATALOGUE_CATEGORIES, CatalogueAdminStore } from '@spacecraft/admin/state';
import type { CatalogueCategory, CatalogueItemResponse } from '@spacecraft/shared/models';
import { Alert, Button, FormField, Input, Pagination, StatusBadge } from '@spacecraft/shared/ui';

export const CATEGORY_LABEL: Record<CatalogueCategory, string> = {
  bedroom: 'Bedroom',
  living: 'Living',
  kitchen: 'Kitchen',
  bathroom: 'Bathroom',
  office: 'Office',
  decor: 'Decor',
  construction: 'Construction',
  outdoor: 'Outdoor',
};

/** 2000 × 900 × 800 mm as "200 × 90 × 80 cm". */
export function formatSize(item: Pick<CatalogueItemResponse, 'widthMm' | 'depthMm' | 'heightMm'>): string {
  const cm = (mm: number) => (mm / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
  return `${cm(item.widthMm)} × ${cm(item.depthMm)} × ${cm(item.heightMm)} cm`;
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Furniture catalogue management: every item, retired ones included so they can be restored. */
@Component({
  selector: 'sc-admin-catalogue-list',
  imports: [DatePipe, RouterLink, Alert, Button, FormField, Input, Pagination, StatusBadge, LucidePlus],
  providers: [CatalogueAdminStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './admin-page.scss',
  template: `
    <div class="page">
      <header class="page__header">
        <div>
          <h1>Catalogue</h1>
          <p class="sc-muted">Furniture people can place in their rooms. Open-licence models only.</p>
        </div>
        <a scButton routerLink="new"><svg lucidePlus aria-hidden="true"></svg> New item</a>
      </header>

      <form
        class="sc-toolbar"
        role="search"
        aria-label="Filter the catalogue"
        (submit)="$event.preventDefault()"
      >
        <sc-form-field class="sc-toolbar__grow" label="Search by name">
          <input
            scInput
            type="search"
            maxlength="100"
            autocomplete="off"
            (input)="search($any($event.target).value)"
          />
        </sc-form-field>
        <sc-form-field label="Category">
          <select scInput (change)="store.setQuery({ category: $any($event.target).value || null })">
            <option value="">All categories</option>
            @for (category of categories; track category) {
              <option [value]="category">{{ categoryLabel[category] }}</option>
            }
          </select>
        </sc-form-field>
        <label class="checkbox">
          <input
            type="checkbox"
            [checked]="store.query().includeRetired"
            (change)="store.setQuery({ includeRetired: $any($event.target).checked })"
          />
          Show retired items
        </label>
      </form>

      @if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load()">Try again</button>
        </sc-alert>
      }

      <div class="sc-table-wrap" tabindex="0" role="region" aria-labelledby="catalogue-caption">
        <table class="sc-table" [attr.aria-busy]="store.loading()">
          <caption id="catalogue-caption" class="sc-visually-hidden">
            Catalogue items
          </caption>
          <thead>
            <tr>
              <th scope="col"><span class="sc-visually-hidden">Thumbnail</span></th>
              <th scope="col">Name</th>
              <th scope="col">Category</th>
              <th scope="col">Size (W × D × H)</th>
              <th scope="col">Model</th>
              <th scope="col">Licence</th>
              <th scope="col">Status</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody>
            @for (item of store.items(); track item.id) {
              <tr>
                <td>
                  @if (api.mediaUrl(item.thumbnailUrl); as src) {
                    <img class="thumb" [src]="src" alt="" width="48" height="48" loading="lazy" />
                  } @else {
                    <span class="thumb" aria-hidden="true"></span>
                  }
                </td>
                <td>
                  <a [routerLink]="item.id">{{ item.name }}</a>
                </td>
                <td>{{ categoryLabel[item.category] }}</td>
                <td class="sc-table__nowrap">{{ size(item) }}</td>
                <td class="sc-table__nowrap">
                  @if (item.modelBytes) {
                    {{ bytes(item.modelBytes) }}
                  } @else {
                    <sc-status-badge tone="warning">Missing</sc-status-badge>
                  }
                </td>
                <td class="sc-table__nowrap">{{ item.licence }}</td>
                <td>
                  <sc-status-badge [tone]="item.isActive ? 'success' : 'neutral'">
                    {{ item.isActive ? 'Active' : 'Retired' }}
                  </sc-status-badge>
                </td>
                <td class="sc-table__nowrap">{{ item.updatedAt | date: 'd MMM y' }}</td>
              </tr>
            } @empty {
              <tr>
                <td class="sc-table__empty" colspan="8">
                  {{ store.loading() ? 'Loading the catalogue…' : 'No items match these filters.' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      <sc-pagination
        label="Catalogue pages"
        [page]="store.page()"
        [pageSize]="store.pageSize()"
        [total]="store.total()"
        (pageChange)="store.goToPage($event)"
      />
    </div>
  `,
})
export class AdminCatalogueList implements OnInit {
  protected readonly store = inject(CatalogueAdminStore);
  protected readonly api = inject(AdminApi);
  protected readonly categories = CATALOGUE_CATEGORIES;
  protected readonly categoryLabel = CATEGORY_LABEL;
  protected readonly size = formatSize;
  protected readonly bytes = formatBytes;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  ngOnInit(): void {
    void this.store.load();
  }

  protected search(value: string): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => void this.store.setQuery({ search: value.trim() || null }), 300);
  }
}
