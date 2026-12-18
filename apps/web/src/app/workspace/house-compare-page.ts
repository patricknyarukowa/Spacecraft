import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { type ComparePair, HouseCompare } from '@spacecraft/planner/feature';

/** `/app/projects/:id/house/compare?a=&b=`: two versions of a house (Phase 14). Shared with Android. */
@Component({
  selector: 'sc-house-compare-page',
  imports: [RouterLink, HouseCompare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <div class="design-page">
      <nav aria-label="Breadcrumb">
        <ol class="crumbs">
          <li><a routerLink="/app/projects">Projects</a></li>
          <li>
            <a [routerLink]="['/app/projects', id(), 'house']" [queryParams]="{ version: b() || null }"
              >House</a
            >
          </li>
          <li aria-current="page">Compare versions</li>
        </ol>
      </nav>
      <h1 class="compare-title">Compare versions of the house</h1>
      @if (a() && b()) {
        <sc-house-compare [projectId]="id()" [a]="a()" [b]="b()" (picked)="show($event)" />
      } @else {
        <p class="sc-muted">Choose two versions to compare in the house editor.</p>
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
export class HouseComparePage {
  readonly id = input.required<string>();
  /** Query parameters (component input binding). */
  readonly a = input('');
  readonly b = input('');
  private readonly router = inject(Router);

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
