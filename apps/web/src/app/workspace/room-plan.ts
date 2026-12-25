import { ChangeDetectionStrategy, Component, computed, inject, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RoomPlanStore, RoomPlanner, type HasUnsavedChanges } from '@spacecraft/planner/floorplan';
import { Button } from '@spacecraft/shared/ui';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/** `/app/rooms/:id/plan`: build the room's model (Phase 5). The planner itself is shared with the Android app. */
@Component({
  selector: 'sc-room-plan',
  imports: [PathBar, RouterLink, Button, RoomPlanner],
  providers: [RoomPlanStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room-plan.scss'],
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="sc-container plan-page">
      @if (store.notFound()) {
        <section class="empty" aria-labelledby="missing-title">
          <h1 id="missing-title">Room not found</h1>
          <p class="sc-muted">It may have been deleted, or the link is wrong.</p>
          <a scButton="secondary" routerLink="/app/projects">Back to your projects</a>
        </section>
      } @else {
        <h1 class="plan-page__title">{{ store.room()?.name ?? 'Room' }}: floor plan</h1>
        <sc-room-planner [roomId]="id()" />
      }
    </div>
  `,
})
export class RoomPlan implements HasUnsavedChanges {
  readonly id = input.required<string>();
  protected readonly store = inject(RoomPlanStore);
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
      { kind: 'model', label: 'Model' },
    ];
  });
  private readonly planner = viewChild(RoomPlanner);

  hasUnsavedChanges(): boolean {
    return this.planner()?.hasUnsavedChanges() ?? false;
  }
}
