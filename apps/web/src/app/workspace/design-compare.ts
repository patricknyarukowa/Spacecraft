import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { DesignCompare, type ComparePair } from '@spacecraft/planner/feature';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/** `/app/compare?a=&b=`: two designs of a room side by side (Phase 7). The comparison itself is shared with Android. */
@Component({
  selector: 'sc-design-compare-page',
  imports: [PathBar, DesignCompare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <sc-path-bar [steps]="path" />
    <div class="design-page">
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
  protected readonly path: PathStep[] = [PROJECTS_STEP, { kind: 'compare', label: 'Compare designs' }];

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
