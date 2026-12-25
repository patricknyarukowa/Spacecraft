import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { type ComparePair, HouseCompare } from '@spacecraft/planner/feature';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/** `/app/projects/:id/house/compare?a=&b=`: two versions of a house (Phase 14). Shared with Android. */
@Component({
  selector: 'sc-house-compare-page',
  imports: [PathBar, HouseCompare],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="design-page">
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
  protected readonly path = computed<PathStep[]>(() => [
    PROJECTS_STEP,
    {
      kind: 'project',
      label: 'House',
      link: ['/app/projects', this.id(), 'house'],
      queryParams: { version: this.b() || null },
    },
    { kind: 'compare', label: 'Compare versions' },
  ]);

  protected show(pair: ComparePair): void {
    void this.router.navigate([], { queryParams: { a: pair.a, b: pair.b }, replaceUrl: true });
  }
}
