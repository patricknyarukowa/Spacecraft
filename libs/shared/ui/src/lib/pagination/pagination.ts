import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { Button } from '../button/button';

/**
 * Previous / next paging for server-paged tables. The range summary is a polite live region, so screen-reader
 * users hear the new range after paging without focus moving.
 */
@Component({
  selector: 'sc-pagination',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="pagination" [attr.aria-label]="label()">
      <p class="pagination__summary" aria-live="polite">{{ summary() }}</p>
      @if (pages() > 1) {
        <div class="pagination__controls">
          <button
            scButton="secondary"
            size="sm"
            type="button"
            [disabled]="page() <= 1"
            (click)="go(page() - 1)"
          >
            Previous
          </button>
          <span class="pagination__page">Page {{ page() }} of {{ pages() }}</span>
          <button
            scButton="secondary"
            size="sm"
            type="button"
            [disabled]="page() >= pages()"
            (click)="go(page() + 1)"
          >
            Next
          </button>
        </div>
      }
    </nav>
  `,
  styles: `
    .pagination {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--sc-space-3);
    }
    .pagination__summary {
      margin: 0;
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-sm);
    }
    .pagination__controls {
      display: flex;
      align-items: center;
      gap: var(--sc-space-3);
    }
    .pagination__page {
      font-size: var(--sc-text-sm);
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class Pagination {
  readonly page = input.required<number>();
  readonly pageSize = input.required<number>();
  readonly total = input.required<number>();
  readonly label = input('Pagination');
  readonly pageChange = output<number>();

  readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / Math.max(1, this.pageSize()))));
  readonly summary = computed(() => {
    const total = this.total();
    if (total === 0) {
      return 'No results';
    }
    const first = Math.min(total, (this.page() - 1) * this.pageSize() + 1);
    const last = Math.min(total, this.page() * this.pageSize());
    return `Showing ${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()}`;
  });

  protected go(page: number): void {
    this.pageChange.emit(Math.min(Math.max(1, page), this.pages()));
  }
}
