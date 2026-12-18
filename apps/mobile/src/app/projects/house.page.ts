import { ChangeDetectionStrategy, Component, inject, input, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonTitle, IonToolbar } from '@ionic/angular';
import {
  type ComparePair,
  type FlushesChanges,
  HouseEditor,
  HouseEditorStore,
  IMAGE_SAVER,
} from '@spacecraft/planner/feature';
import { createImageShare } from './image-share';

/**
 * `projects/:id/house`: the shared house editor inside an Ionic page (Phase 14). On a phone it uses its compact
 * layout: a floors menu, panels and the side bar as bottom sheets. `?room=` starts on a room, `?version=` a version.
 */
@Component({
  selector: 'sc-house-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, HouseEditor],
  // Export image opens the share sheet on the device.
  providers: [HouseEditorStore, { provide: IMAGE_SAVER, useFactory: () => createImageShare() }],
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
          <ion-back-button [defaultHref]="'/projects/' + id()" />
        </ion-buttons>
        <ion-title>{{ store.projectName() ?? 'House' }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content class="ion-padding">
      @if (store.notFound()) {
        <div class="missing">
          <h1>House not found</h1>
          <p>It may have been deleted, or the link is wrong.</p>
        </div>
      } @else {
        <sc-house-editor
          [projectId]="id()"
          [versionId]="version() ?? null"
          [roomId]="room() ?? null"
          (compare)="openCompare($event)"
        />
      }
    </ion-content>
  `,
})
export class HousePage implements FlushesChanges {
  readonly id = input.required<string>();
  /** Query parameters. */
  readonly version = input<string | undefined>();
  readonly room = input<string | undefined>();
  protected readonly store = inject(HouseEditorStore);
  private readonly router = inject(Router);
  private readonly editor = viewChild(HouseEditor);

  flush(): Promise<boolean> {
    return this.editor()?.flush() ?? Promise.resolve(true);
  }

  protected openCompare(pair: ComparePair): void {
    void this.router.navigate(['/projects', this.id(), 'house', 'compare'], { queryParams: { ...pair } });
  }
}
