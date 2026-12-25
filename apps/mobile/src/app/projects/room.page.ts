import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { PhotoJobStatusComponent } from '@spacecraft/projects/reconstruction';
import { RoomPhotosStore, floorLabel } from '@spacecraft/projects/state';
import { Alert } from '@spacecraft/shared/ui';

/** `/rooms/:id`: after making a project's first room, how to start on it (ADR-159), as on the web. */
@Component({
  selector: 'sc-room-page',
  imports: [
    RouterLink,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonButton,
    IonTitle,
    IonContent,
    Alert,
    PhotoJobStatusComponent,
  ],
  providers: [RoomPhotosStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects.page.scss',
  template: `
    <ion-header class="ion-no-border">
      <ion-toolbar>
        <ion-buttons slot="start">
          <ion-back-button [defaultHref]="store.room() ? '/projects/' + store.room()!.projectId : '/'" />
        </ion-buttons>
        <ion-title>{{ store.room()?.name ?? 'Room' }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content class="ion-padding">
      @if (store.notFound()) {
        <div class="empty">
          <h1>Room not found</h1>
          <p>It may have been deleted, or the link is wrong.</p>
        </div>
      } @else if (store.room(); as room) {
        <header class="page-intro">
          <p class="eyebrow">{{ floor() }}</p>
          <h1>{{ room.name }}</h1>
          <p class="muted">
            Build the room from photos, draw its shape yourself, or go straight to furnishing it.
          </p>
          <ion-button expand="block" fill="outline" [routerLink]="['/rooms', room.id, 'from-photos']"
            >Create 3D room from photos</ion-button
          >
          <ion-button expand="block" fill="outline" [routerLink]="['/rooms', room.id, 'plan']"
            >Model the room</ion-button
          >
          @if (store.projectType() === 'house') {
            <ion-button
              expand="block"
              [routerLink]="['/projects', room.projectId, 'house']"
              [queryParams]="{ room: room.id }"
              >Furnish and decorate</ion-button
            >
          } @else if (room.currentDesignId) {
            <ion-button expand="block" [routerLink]="['/designs', room.currentDesignId]"
              >Furnish and decorate</ion-button
            >
          }
        </header>
        <sc-photo-job-status [roomId]="room.id" [link]="['/rooms', room.id, 'from-photos']" />
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">{{ error }}</sc-alert>
        <ion-button fill="outline" (click)="store.load(id())">Try again</ion-button>
      } @else {
        <p class="muted" role="status">Loading room…</p>
      }
    </ion-content>
  `,
})
export class RoomPage {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(RoomPhotosStore);
  protected readonly floor = computed(() => {
    const room = this.store.room();
    return room ? floorLabel(room.floorLevel) : '';
  });

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }
}
