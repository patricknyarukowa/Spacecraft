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
import { PhotoJobStatusComponent } from '@spacecraft/projects/reconstruction';
import { RoomPhotosStore, floorLabel } from '@spacecraft/projects/state';
import { Alert, Button } from '@spacecraft/shared/ui';
import { PROJECTS_STEP, PathBar, type PathStep } from './path-bar';

/**
 * `/app/rooms/:id`: the step after making a project's first room, to choose how to start on it (ADR-159). An existing
 * room opens straight in its editor from the project page; its photos have a page of their own.
 */
@Component({
  selector: 'sc-room',
  imports: [PathBar, RouterLink, Alert, Button, PhotoJobStatusComponent],
  providers: [RoomPhotosStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './projects-page.scss',
  styles: `
    .page__header {
      flex-direction: column;
      align-items: flex-start;
      justify-content: flex-start;
    }
  `,
  template: `
    <sc-path-bar [steps]="path()" />
    <div class="sc-container page">
      @if (store.notFound()) {
        <section class="empty" aria-labelledby="missing-title">
          <h1 id="missing-title">Room not found</h1>
          <p class="sc-muted">It may have been deleted, or the link is wrong.</p>
          <a scButton="secondary" routerLink="/app/projects">Back to your projects</a>
        </section>
      } @else if (store.room(); as room) {
        <header class="page__header">
          <div class="page__title">
            <p class="sc-eyebrow">{{ floor() }}</p>
            <h1>{{ room.name }}</h1>
            <p class="sc-muted">
              Build the room from photos, draw its shape yourself, or go straight to furnishing it.
            </p>
          </div>
          <div class="page__actions">
            <a scButton="secondary" [routerLink]="['/app/rooms', room.id, 'from-photos']"
              >Create 3D room from photos</a
            >
            <a scButton="secondary" [routerLink]="['/app/rooms', room.id, 'plan']">Model the room</a>
            @if (store.projectType() === 'house') {
              <a
                scButton
                [routerLink]="['/app/projects', room.projectId, 'house']"
                [queryParams]="{ room: room.id }"
                >Furnish and decorate</a
              >
            } @else if (room.currentDesignId) {
              <a scButton [routerLink]="['/app/designs', room.currentDesignId]">Furnish and decorate</a>
            }
          </div>
        </header>
        <sc-photo-job-status [roomId]="room.id" [link]="['/app/rooms', room.id, 'from-photos']" />
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load(id())">Try again</button>
        </sc-alert>
      } @else {
        <p class="sc-muted" role="status">Loading room…</p>
      }
    </div>
  `,
})
export class Room {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(RoomPhotosStore);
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
    ];
  });
  protected readonly floor = computed(() => {
    const room = this.store.room();
    return room ? floorLabel(room.floorLevel) : '';
  });

  constructor() {
    // Only the route id is a dependency: load() reads store signals, which must not re-trigger it.
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }
}
