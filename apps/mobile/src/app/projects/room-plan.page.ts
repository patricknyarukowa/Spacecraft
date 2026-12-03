import { ChangeDetectionStrategy, Component, inject, input, viewChild } from '@angular/core';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import { RoomPlanStore, RoomPlanner, type HasUnsavedChanges } from '@spacecraft/planner/floorplan';

/** `rooms/:id/plan`: the shared floor-plan workspace inside an Ionic page. */
@Component({
  selector: 'sc-room-plan-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, RoomPlanner],
  providers: [RoomPlanStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .missing {
      text-align: center;
      padding-block: var(--sc-space-8);
    }
  `,
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="'/rooms/' + id()" />
        </ion-buttons>
        <ion-title>{{ store.room()?.name ?? 'Room' }}: plan</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (store.notFound()) {
        <div class="missing">
          <h1>Room not found</h1>
          <p>It may have been deleted, or the link is wrong.</p>
        </div>
      } @else {
        <sc-room-planner [roomId]="id()" />
      }
    </ion-content>
  `,
})
export class RoomPlanPage implements HasUnsavedChanges {
  readonly id = input.required<string>();
  protected readonly store = inject(RoomPlanStore);
  private readonly planner = viewChild(RoomPlanner);

  hasUnsavedChanges(): boolean {
    return this.planner()?.hasUnsavedChanges() ?? false;
  }
}
