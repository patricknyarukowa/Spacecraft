import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  AlertController,
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonModal,
  IonProgressBar,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import {
  PHOTO_RULES,
  ProjectsApi,
  RoomPhotosStore,
  floorLabel,
  formatBytes,
  hasPhotoConsent,
  type UploadItem,
} from '@spacecraft/projects/state';
import { ApiError, AuthService } from '@spacecraft/shared/data-access';
import type { PhotoResponse } from '@spacecraft/shared/models';
import { Alert } from '@spacecraft/shared/ui';
import { addIcons } from 'ionicons';
import { camera, close, images, refresh, trashOutline } from 'ionicons/icons';
import { PhotoJobStatusComponent } from '@spacecraft/projects/reconstruction';
import { PhotoCapture } from './photo-capture';
import { PhotoConsentSheet } from './photo-consent.sheet';
import { RoomDesignsSection } from './room-designs.section';

const REFRESH_COOLDOWN_MS = 30_000;

/** A room's photos: take one with the camera or pick from the gallery, tag walls, view and delete. */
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
    IonIcon,
    IonItem,
    IonLabel,
    IonList,
    IonModal,
    IonProgressBar,
    IonSelect,
    IonSelectOption,
    Alert,
    PhotoConsentSheet,
    PhotoJobStatusComponent,
    RoomDesignsSection,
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
            Photograph each wall and corner, model the room, then furnish it in designs.
            {{ store.photos().length }} of {{ maxPhotos }} photos.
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
        @if (store.projectType() === 'room') {
          <sc-room-designs [room]="room" />
        } @else if (store.projectType() === 'house') {
          <section class="house-versions" aria-labelledby="house-versions-title">
            <h2 id="house-versions-title">Designs</h2>
            <p class="muted">
              This room is part of a house, so its designs are the house's versions: “Current state” and the
              proposals cover every room together.
            </p>
            <ion-button
              expand="block"
              fill="outline"
              [routerLink]="['/projects', room.projectId, 'house']"
              [queryParams]="{ room: room.id }"
              >Open the house's versions</ion-button
            >
          </section>
        }

        @if (store.error() || problem(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }
        @if (store.consentRequired()) {
          <sc-alert tone="info">
            Please read and accept the photo privacy notice to upload.
            <ion-button size="small" fill="outline" (click)="consentAndRetry()">Read notice</ion-button>
          </sc-alert>
        }

        <div class="capture">
          @if (capture.native) {
            <ion-button (click)="takePhoto()" [disabled]="store.remainingSlots() <= 0">
              <ion-icon slot="start" name="camera" aria-hidden="true" /> Take photo
            </ion-button>
            <ion-button fill="outline" (click)="chooseFromGallery()" [disabled]="store.remainingSlots() <= 0">
              <ion-icon slot="start" name="images" aria-hidden="true" /> Gallery
            </ion-button>
          } @else {
            <ion-button (click)="picker.click()" [disabled]="store.remainingSlots() <= 0">
              <ion-icon slot="start" name="images" aria-hidden="true" /> Choose photos
            </ion-button>
          }
          <input
            #picker
            class="visually-hidden"
            type="file"
            multiple
            [accept]="accept"
            tabindex="-1"
            aria-hidden="true"
            (change)="onPicked(picker)"
          />
        </div>

        @if (store.uploads().length > 0) {
          <ion-list lines="full" aria-label="Uploads">
            @for (upload of store.uploads(); track upload.id) {
              <ion-item>
                <ion-label>
                  <h3>{{ upload.name }}</h3>
                  <p [class.danger]="upload.status === 'failed'">{{ status(upload) }}</p>
                  @if (upload.status === 'uploading' || upload.status === 'queued') {
                    <ion-progress-bar
                      [value]="upload.progress"
                      [attr.aria-label]="'Uploading ' + upload.name"
                    />
                  }
                </ion-label>
                @if (upload.status === 'failed' && store.canRetry(upload.id) && !upload.code) {
                  <ion-button
                    slot="end"
                    fill="clear"
                    [attr.aria-label]="'Retry ' + upload.name"
                    (click)="store.retry(upload.id)"
                  >
                    <ion-icon slot="icon-only" name="refresh" aria-hidden="true" />
                  </ion-button>
                }
                <ion-button
                  slot="end"
                  fill="clear"
                  [attr.aria-label]="
                    (upload.status === 'uploading' || upload.status === 'queued' ? 'Cancel ' : 'Dismiss ') +
                    upload.name
                  "
                  (click)="
                    upload.status === 'uploading' || upload.status === 'queued'
                      ? store.cancel(upload.id)
                      : store.dismiss(upload.id)
                  "
                >
                  <ion-icon slot="icon-only" name="close" aria-hidden="true" />
                </ion-button>
              </ion-item>
            }
          </ion-list>
        }

        @if (store.photos().length === 0) {
          <p class="muted">No photos yet.</p>
        } @else {
          <ul class="gallery" aria-label="Room photos">
            @for (photo of store.photos(); track photo.id) {
              <li class="photo">
                <button
                  class="photo__open"
                  type="button"
                  [attr.aria-label]="'View ' + photo.originalFileName"
                  (click)="viewing.set(photo)"
                >
                  <img
                    [src]="media(photo.thumbnailUrl)"
                    [alt]="'Photo ' + photo.originalFileName"
                    loading="lazy"
                    (error)="imageFailed()"
                  />
                </button>
                <div class="photo__body">
                  <ion-select
                    [label]="'Wall shown in ' + photo.originalFileName"
                    labelPlacement="floating"
                    interface="action-sheet"
                    placeholder="Which wall?"
                    [value]="photo.wallTag ?? ''"
                    [disabled]="tagging() === photo.id"
                    (ionChange)="tag(photo, $event.detail.value)"
                  >
                    <ion-select-option value="">No wall</ion-select-option>
                    @for (wall of store.walls(); track wall.id) {
                      <ion-select-option [value]="wall.id">{{ wall.label }}</ion-select-option>
                    }
                  </ion-select>
                  <ion-button
                    fill="clear"
                    [attr.aria-label]="'Delete ' + photo.originalFileName"
                    (click)="remove(photo)"
                  >
                    <ion-icon slot="icon-only" name="trash-outline" aria-hidden="true" />
                  </ion-button>
                </div>
              </li>
            }
          </ul>
        }
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">{{ error }}</sc-alert>
        <ion-button fill="outline" (click)="store.load(id())">Try again</ion-button>
      } @else {
        <p class="muted" role="status">Loading room…</p>
      }

      <ion-modal [isOpen]="!!viewing()" (didDismiss)="viewing.set(null)">
        <ng-template>
          <ion-header>
            <ion-toolbar>
              <ion-title>{{ viewing()?.originalFileName }}</ion-title>
              <ion-buttons slot="end"><ion-button (click)="viewing.set(null)">Close</ion-button></ion-buttons>
            </ion-toolbar>
          </ion-header>
          <ion-content class="viewer">
            @if (viewing(); as photo) {
              <img
                [src]="media(photo.url)"
                [alt]="'Photo ' + photo.originalFileName"
                (error)="imageFailed()"
              />
              <p class="muted ion-padding">
                {{ photo.width }} × {{ photo.height }} px · {{ size(photo.sizeBytes) }}
              </p>
            }
          </ion-content>
        </ng-template>
      </ion-modal>

      <sc-photo-consent-sheet />
    </ion-content>
  `,
})
export class RoomPage {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(RoomPhotosStore);
  protected readonly capture = inject(PhotoCapture);
  private readonly api = inject(ProjectsApi);
  private readonly auth = inject(AuthService);
  private readonly alerts = inject(AlertController);

  protected readonly accept = PHOTO_RULES.accept;
  protected readonly maxPhotos = PHOTO_RULES.maxPhotosPerRoom;
  protected readonly viewing = signal<PhotoResponse | null>(null);
  protected readonly tagging = signal<string | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly floor = computed(() => {
    const room = this.store.room();
    return room ? floorLabel(room.floorLevel) : '';
  });
  private readonly consentSheet = viewChild.required(PhotoConsentSheet);
  private readonly designs = viewChild(RoomDesignsSection);
  private lastRefresh = 0;

  constructor() {
    addIcons({ camera, close, images, refresh, trashOutline });
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }

  /** Back from the planner: design names, item counts and renders may have changed. */
  ionViewWillEnter(): void {
    this.designs()?.reload();
  }

  protected media(path: string): string | null {
    return this.api.mediaUrl(path);
  }

  protected size(bytes: number): string {
    return formatBytes(bytes);
  }

  protected status(upload: UploadItem): string {
    switch (upload.status) {
      case 'queued':
        return `Waiting · ${formatBytes(upload.size)}`;
      case 'uploading':
        return upload.progress >= 1 ? 'Processing…' : `Uploading ${Math.round(upload.progress * 100)}%`;
      case 'done':
        return 'Uploaded';
      default:
        return upload.error ?? 'Upload failed';
    }
  }

  protected async takePhoto(): Promise<void> {
    if (!(await this.ensureConsent())) return;
    try {
      const file = await this.capture.takePhoto();
      if (file) this.store.enqueue([file]);
    } catch {
      this.problem.set("The camera couldn't be opened. Check that Spacecraft may use it, then try again.");
    }
  }

  protected async chooseFromGallery(): Promise<void> {
    if (!(await this.ensureConsent())) return;
    try {
      const files = await this.capture.chooseFromGallery(this.store.remainingSlots());
      if (files.length) this.store.enqueue(files);
    } catch {
      this.problem.set("Your photos couldn't be opened. Please try again.");
    }
  }

  protected async onPicked(picker: HTMLInputElement): Promise<void> {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    if (files.length && (await this.ensureConsent())) this.store.enqueue(files);
  }

  protected async consentAndRetry(): Promise<void> {
    if (await this.consentSheet().ask()) this.store.retry();
  }

  /** Nothing is captured or sent until the person has agreed to the current photo notice. */
  private async ensureConsent(): Promise<boolean> {
    this.problem.set(null);
    return hasPhotoConsent(this.auth.user()) || (await this.consentSheet().ask());
  }

  protected async tag(photo: PhotoResponse, value: string): Promise<void> {
    if ((photo.wallTag ?? '') === value) return;
    this.tagging.set(photo.id);
    this.problem.set(null);
    try {
      await this.store.tag(photo.id, value || null);
    } catch (e) {
      this.problem.set(`Couldn't tag the photo: ${ApiError.from(e).userMessage}`);
    } finally {
      this.tagging.set(null);
    }
  }

  protected async remove(photo: PhotoResponse): Promise<void> {
    const alert = await this.alerts.create({
      header: 'Delete this photo?',
      message: 'The photo is deleted permanently.',
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Delete', role: 'destructive' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role === 'destructive') await this.store.remove(photo.id);
  }

  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.lastRefresh < REFRESH_COOLDOWN_MS) return;
    this.lastRefresh = now;
    void this.store.refreshPhotos().then(() => {
      const viewing = this.viewing();
      if (viewing) this.viewing.set(this.store.photos().find((p) => p.id === viewing.id) ?? null);
    });
  }
}
