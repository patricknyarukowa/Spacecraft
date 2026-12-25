import { ChangeDetectionStrategy, Component, inject, input, viewChild } from '@angular/core';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import {
  DesignPlanner,
  DesignPlannerStore,
  IMAGE_SAVER,
  type FlushesChanges,
} from '@spacecraft/planner/feature';
import { createImageShare } from './image-share';

/** `designs/:id`: the shared planner inside an Ionic page. */
@Component({
  selector: 'sc-design-plan-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, DesignPlanner],
  // Export image opens the share sheet on the device.
  providers: [DesignPlannerStore, { provide: IMAGE_SAVER, useFactory: () => createImageShare() }],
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
          <ion-back-button [defaultHref]="store.room() ? '/projects/' + store.room()?.projectId : '/'" />
        </ion-buttons>
        <ion-title>{{ store.room()?.name ?? 'Planner' }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (store.notFound()) {
        <div class="missing">
          <h1>Design not found</h1>
          <p>It may have been deleted, or the link is wrong.</p>
        </div>
      } @else {
        <sc-design-planner [designId]="id()" />
      }
    </ion-content>
  `,
})
export class DesignPlanPage implements FlushesChanges {
  readonly id = input.required<string>();
  protected readonly store = inject(DesignPlannerStore);
  private readonly planner = viewChild(DesignPlanner);

  flush(): Promise<boolean> {
    return this.planner()?.flush() ?? Promise.resolve(true);
  }
}
