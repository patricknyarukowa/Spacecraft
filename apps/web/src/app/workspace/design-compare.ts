import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { DesignCompare, type ComparePair } from '@spacecraft/planner/feature';

/** `/app/compare?a=&b=`: two designs of a room side by side (Phase 7). The comparison itself is shared with Android. */
@Component({
  selector: 'sc-design-compare-page',
  imports: [RouterLink, DesignCompare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <div class="design-page">
      <nav aria-label="Breadcrumb">
        <ol class="crumbs">
          <li><a routerLink="/app/projects">Projects</a></li>
          <li aria-current="page">Compare designs</li>
        </ol>
      </nav>
      <h1 class="compare-title">Compare designs</h1>
      @if (a() && b()) {
        <sc-design-compare [a]="a()" [b]="b()" (picked)="show($event)" />
      } @else {
        <p class="sc-muted">Choose two designs to compare from a room's page.</p>
      }
    </div>
  `,
  styles: `
    .compare-title {
      margin: 0 0 var(--sc-space-3);
      font-size: var(--sc-text-h3);
    }
  `,
})
export class DesignComparePage {
  /** Query parameters (component input binding). */
  readonly a = input('');
  readonly b = input('');
  private readonly router = inject(Router);

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
