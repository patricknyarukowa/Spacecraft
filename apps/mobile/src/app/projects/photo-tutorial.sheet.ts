import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import {
  IonButton,
  IonButtons,
  IonCheckbox,
  IonContent,
  IonFooter,
  IonHeader,
  IonModal,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import {
  TUTORIAL_STEPS,
  TutorialArtComponent,
  rememberTutorialSeen,
  shouldShowTutorial,
} from '@spacecraft/projects/reconstruction';

/**
 * "How to take photos" for the Android app (PLAN section 15.5): the camera version of the shared tutorial, one step
 * at a time in a sheet. Opens by itself until the person builds a room from photos or ticks "Don't show this again";
 * that preference lives in the app's own WebView storage (ADR-115, privacy notice storage section).
 */
@Component({
  selector: 'sc-photo-tutorial-sheet',
  imports: [
    IonModal,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonContent,
    IonFooter,
    IonCheckbox,
    TutorialArtComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ion-modal [isOpen]="open()" (didDismiss)="closed()">
      <ng-template>
        <ion-header>
          <ion-toolbar>
            <ion-title>How to take photos</ion-title>
            <ion-buttons slot="end"><ion-button (click)="open.set(false)">Close</ion-button></ion-buttons>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
          @if (step(); as current) {
            <p class="eyebrow">Step {{ index() + 1 }} of {{ steps.length }}</p>
            <sc-tutorial-art [art]="current.art" [label]="current.alt" />
            <h2>{{ current.title }}</h2>
            <p>{{ current.text }}</p>
          }
          <ion-checkbox
            labelPlacement="end"
            [checked]="dontShow()"
            (ionChange)="dontShow.set($event.detail.checked)"
          >
            Don't show this again
          </ion-checkbox>
        </ion-content>
        <ion-footer class="ion-padding">
          <div class="actions">
            <ion-button fill="outline" [disabled]="index() === 0" (click)="move(-1)">Back</ion-button>
            @if (index() < steps.length - 1) {
              <ion-button (click)="move(1)">Next</ion-button>
            } @else {
              <ion-button (click)="open.set(false)">Done</ion-button>
            }
          </div>
        </ion-footer>
      </ng-template>
    </ion-modal>
  `,
  styles: `
    sc-tutorial-art {
      display: block;
      max-width: 22rem;
      margin: 0 auto var(--sc-space-4);
    }
    h2 {
      font-family: var(--sc-font-display);
      margin: 0 0 var(--sc-space-2);
    }
    .eyebrow {
      margin: 0 0 var(--sc-space-2);
      color: var(--sc-color-text-muted);
      font-size: var(--sc-text-sm);
    }
    .actions {
      display: flex;
      justify-content: space-between;
      gap: var(--sc-space-3);
    }
    ion-checkbox {
      margin-top: var(--sc-space-4);
    }
  `,
})
export class PhotoTutorialSheet {
  protected readonly steps = TUTORIAL_STEPS.android;
  protected readonly open = signal(false);
  protected readonly index = signal(0);
  protected readonly step = computed(() => this.steps[this.index()] ?? null);
  protected readonly dontShow = signal(false);

  /** Opens it, or does nothing when the person has asked not to see it again and `force` is false. */
  show(force = true): void {
    if (!force && !shouldShowTutorial()) return;
    this.index.set(0);
    this.dontShow.set(!shouldShowTutorial());
    this.open.set(true);
  }

  protected move(by: number): void {
    this.index.update((i) => Math.min(this.steps.length - 1, Math.max(0, i + by)));
  }

  protected closed(): void {
    this.open.set(false);
    rememberTutorialSeen(this.dontShow());
  }
}
