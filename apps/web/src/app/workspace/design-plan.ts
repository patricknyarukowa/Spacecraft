import { ChangeDetectionStrategy, Component, computed, inject, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DesignPlanner, DesignPlannerStore, type FlushesChanges } from '@spacecraft/planner/feature';
import { Button } from '@spacecraft/shared/ui';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/** `/app/designs/:id`: furnish and decorate a room (Phase 6). The planner itself is shared with the Android app. */
@Component({
  selector: 'sc-design-plan',
  imports: [PathBar, RouterLink, Button, DesignPlanner],
  providers: [DesignPlannerStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './design-plan.scss'],
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="design-page">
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
  protected readonly path = computed<PathStep[]>(() => {
    const room = this.store.room();
    if (!room) return [PROJECTS_STEP];
    return [
      PROJECTS_STEP,
      {
        kind: 'project',
        label: this.store.projectName() ?? 'Project',
        link: ['/app/projects', room.projectId],
      },
      { kind: 'room', label: room.name },
      { kind: 'version', label: this.store.design()?.name ?? 'Design' },
    ];
  });
  private readonly planner = viewChild(DesignPlanner);

  flush(): Promise<boolean> {
    return this.planner()?.flush() ?? Promise.resolve(true);
  }
}
