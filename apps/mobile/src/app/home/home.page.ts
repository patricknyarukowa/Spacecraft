import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import {
  IonCard,
  IonCardContent,
  IonCardHeader,
  IonCardSubtitle,
  IonCardTitle,
  IonContent,
  IonHeader,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { HealthService, type ApiHealth } from '@spacecraft/shared/data-access';
import { StatusBadge, type StatusTone } from '@spacecraft/shared/ui';

const LABEL: Record<ApiHealth, string> = {
  unknown: 'Checking service…',
  online: 'All systems normal',
  degraded: 'Service degraded',
  offline: 'Service unreachable',
};

const TONE: Record<ApiHealth, StatusTone> = {
  unknown: 'neutral',
  online: 'success',
  degraded: 'warning',
  offline: 'danger',
};

/** Phase 1 home: brand, value proposition and live API status (health wired end to end on mobile). */
@Component({
  selector: 'sc-home',
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonCard,
    IonCardHeader,
    IonCardTitle,
    IonCardSubtitle,
    IonCardContent,
    StatusBadge,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-title>Spacecraft</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      <section class="intro">
        <p class="eyebrow">Room &amp; house planner</p>
        <h1>See a space before you change it.</h1>
        <p class="lede">Photograph a room, model it to the millimetre, then redesign it in 3D.</p>
      </section>

      <ion-card>
        <ion-card-header>
          <ion-card-subtitle>Service</ion-card-subtitle>
          <ion-card-title>Status</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <sc-status-badge [tone]="tone[health.status()]" role="status" aria-live="polite">
            {{ label[health.status()] }}
          </sc-status-badge>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `,
})
export class HomePage implements OnInit, OnDestroy {
  protected readonly health = inject(HealthService);
  protected readonly label = LABEL;
  protected readonly tone = TONE;

  ngOnInit(): void {
    this.health.start(60_000);
  }

  ngOnDestroy(): void {
    this.health.stop();
  }
}
