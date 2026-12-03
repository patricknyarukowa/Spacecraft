import { ChangeDetectionStrategy, Component, inject, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DesignPlanner, DesignPlannerStore, type FlushesChanges } from '@spacecraft/planner/feature';
import { Button } from '@spacecraft/shared/ui';

/** `/app/designs/:id`: furnish and decorate a room (Phase 6). The planner itself is shared with the Android app. */
@Component({
  selector: 'sc-design-plan',
  imports: [RouterLink, Button, DesignPlanner],
  providers: [DesignPlannerStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <div class="design-page">
      <nav aria-label="Breadcrumb">
        <ol class="crumbs">
          <li><a routerLink="/app/projects">Projects</a></li>
          @if (store.room(); as room) {
            <li>
              <a [routerLink]="['/app/projects', room.projectId]">{{ store.projectName() ?? 'Project' }}</a>
            </li>
            <li>
              <a [routerLink]="['/app/rooms', room.id]">{{ room.name }}</a>
            </li>
            <li aria-current="page">{{ store.design()?.name ?? 'Design' }}</li>
          }
        </ol>
      </nav>

      @if (store.notFound()) {
        <section class="empty" aria-labelledby="missing-title">
          <h1 id="missing-title">Design not found</h1>
          <p class="sc-muted">It may have been deleted, or the link is wrong.</p>
          <a scButton="secondary" routerLink="/app/projects">Back to your projects</a>
        </section>
      } @else {
        <h1 class="sc-visually-hidden">{{ store.room()?.name ?? 'Room' }}: planner</h1>
        <sc-design-planner [designId]="id()" />
      }
    </div>
  `,
})
export class DesignPlan implements FlushesChanges {
  readonly id = input.required<string>();
  protected readonly store = inject(DesignPlannerStore);
  private readonly planner = viewChild(DesignPlanner);

  flush(): Promise<boolean> {
    return this.planner()?.flush() ?? Promise.resolve(true);
  }
}
