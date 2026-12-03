import { ChangeDetectionStrategy, Component, inject, input, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { RoomPlanStore, RoomPlanner, type HasUnsavedChanges } from '@spacecraft/planner/floorplan';
import { Button } from '@spacecraft/shared/ui';

/** `/app/rooms/:id/plan`: build the room's model (Phase 5). The planner itself is shared with the Android app. */
@Component({
  selector: 'sc-room-plan',
  imports: [RouterLink, Button, RoomPlanner],
  providers: [RoomPlanStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room-plan.scss'],
  template: `
    <div class="sc-container plan-page">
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
            <li aria-current="page">Model</li>
          }
        </ol>
      </nav>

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
  private readonly planner = viewChild(RoomPlanner);

  hasUnsavedChanges(): boolean {
    return this.planner()?.hasUnsavedChanges() ?? false;
  }
}
