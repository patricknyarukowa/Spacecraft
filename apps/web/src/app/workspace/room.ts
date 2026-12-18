import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideMaximize2, LucideRotateCcw, LucideTrash2, LucideUpload, LucideX } from '@lucide/angular';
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
import { Alert, Button, ConfirmDialog, Input } from '@spacecraft/shared/ui';
import { PhotoJobStatusComponent } from '@spacecraft/projects/reconstruction';
import { PhotoConsent } from './photo-consent';
import { RoomDesigns } from './room-designs';

/** Signed links last five minutes; after a refresh, wait this long before trying again for a failing image. */
const REFRESH_COOLDOWN_MS = 30_000;

/** A room's photos: drag-and-drop or pick files to upload, tag each with the wall it shows, view and delete. */
@Component({
  selector: 'sc-room',
  imports: [
    DatePipe,
    RouterLink,
    Alert,
    Button,
    ConfirmDialog,
    Input,
    PhotoConsent,
    PhotoJobStatusComponent,
    RoomDesigns,
    LucideMaximize2,
    LucideRotateCcw,
    LucideTrash2,
    LucideUpload,
    LucideX,
  ],
  providers: [RoomPhotosStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./projects-page.scss', './room.scss'],
  template: `
    <div class="sc-container page">
      <nav aria-label="Breadcrumb">
        <ol class="crumbs">
          <li><a routerLink="/app/projects">Projects</a></li>
          @if (store.room(); as room) {
            <li>
              <a [routerLink]="['/app/projects', room.projectId]">{{ store.projectName() ?? 'Project' }}</a>
            </li>
            <li aria-current="page">{{ room.name }}</li>
          }
        </ol>
      </nav>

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
              Photograph each wall and corner, model the room from the photos, then furnish and decorate it in
              designs.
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

        @if (store.error() || problem(); as error) {
          <sc-alert tone="danger">{{ error }}</sc-alert>
        }
        @if (store.consentRequired()) {
          <sc-alert tone="info">
            Please read and accept the photo privacy notice to upload.
            <button scButton="secondary" size="sm" type="button" (click)="consentAndRetry()">
              Read notice
            </button>
          </sc-alert>
        }

        <sc-photo-job-status [roomId]="room.id" [link]="['/app/rooms', room.id, 'from-photos']" />
        @if (store.projectType() === 'room') {
          <sc-room-designs [room]="room" />
        } @else if (store.projectType() === 'house') {
          <section class="house-versions" aria-labelledby="house-versions-title">
            <h2 id="house-versions-title">Designs</h2>
            <p class="sc-muted">
              This room is part of a house, so its designs are the house's versions: “Current state” and the
              proposals cover every room together.
            </p>
            <a
              scButton="secondary"
              [routerLink]="['/app/projects', room.projectId, 'house']"
              [queryParams]="{ room: room.id }"
              >Open the house's versions</a
            >
          </section>
        }

        <section class="uploader" aria-labelledby="upload-title">
          <h2 id="upload-title" class="visually-hidden">Add photos</h2>
          <div
            class="dropzone"
            [class.dropzone--active]="dragging()"
            (dragenter)="onDrag($event, true)"
            (dragover)="onDrag($event, true)"
            (dragleave)="onDragLeave($event)"
            (drop)="onDrop($event)"
          >
            <svg lucideUpload aria-hidden="true"></svg>
            <p><strong>Drag photos here</strong> or</p>
            <button scButton type="button" (click)="picker.click()" [disabled]="store.remainingSlots() <= 0">
              Choose photos
            </button>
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
            <p class="sc-muted small">
              JPEG, PNG, WebP or HEIC, up to 15 MB each. {{ store.photos().length }} of
              {{ maxPhotos }} photos.
            </p>
          </div>

          @if (store.uploads().length > 0) {
            <ul class="uploads" aria-label="Uploads">
              @for (upload of store.uploads(); track upload.id) {
                <li class="upload" [class.upload--failed]="upload.status === 'failed'">
                  <div class="upload__text">
                    <span class="upload__name">{{ upload.name }}</span>
                    <span class="sc-muted small">{{ status(upload) }}</span>
                  </div>
                  @if (upload.status === 'uploading' || upload.status === 'queued') {
                    <progress
                      max="1"
                      [value]="upload.progress"
                      [attr.aria-label]="'Uploading ' + upload.name"
                    ></progress>
                    <button
                      class="icon-button"
                      type="button"
                      [attr.aria-label]="'Cancel ' + upload.name"
                      (click)="store.cancel(upload.id)"
                    >
                      <svg lucideX aria-hidden="true"></svg>
                    </button>
                  } @else {
                    @if (upload.status === 'failed' && store.canRetry(upload.id) && !upload.code) {
                      <button
                        class="icon-button"
                        type="button"
                        [attr.aria-label]="'Retry ' + upload.name"
                        (click)="store.retry(upload.id)"
                      >
                        <svg lucideRotateCcw aria-hidden="true"></svg>
                      </button>
                    }
                    <button
                      class="icon-button"
                      type="button"
                      [attr.aria-label]="'Dismiss ' + upload.name"
                      (click)="store.dismiss(upload.id)"
                    >
                      <svg lucideX aria-hidden="true"></svg>
                    </button>
                  }
                </li>
              }
            </ul>
          }
          <p class="visually-hidden" role="status" aria-live="polite">{{ uploadSummary() }}</p>
        </section>

        <section class="floor" aria-labelledby="photos-title">
          <h2 id="photos-title">Photos</h2>
          @if (store.photos().length === 0) {
            <p class="sc-muted">No photos yet.</p>
          } @else {
            <ul class="gallery" aria-label="Room photos">
              @for (photo of store.photos(); track photo.id) {
                <li class="photo">
                  <button
                    class="photo__open"
                    type="button"
                    [attr.aria-label]="'View ' + photo.originalFileName"
                    (click)="open(photo)"
                  >
                    <img
                      [src]="media(photo.thumbnailUrl)"
                      [alt]="'Photo ' + photo.originalFileName"
                      loading="lazy"
                      decoding="async"
                      [width]="thumbWidth(photo)"
                      [height]="thumbHeight(photo)"
                      (error)="imageFailed()"
                    />
                    <svg lucideMaximize2 class="photo__zoom" aria-hidden="true"></svg>
                  </button>
                  <div class="photo__body">
                    <span class="photo__name" [title]="photo.originalFileName">{{
                      photo.originalFileName
                    }}</span>
                    <label class="photo__tag">
                      <span class="visually-hidden">Wall shown in {{ photo.originalFileName }}</span>
                      <select
                        scInput
                        [value]="photo.wallTag ?? ''"
                        (change)="tag(photo, $any($event.target).value)"
                        [disabled]="tagging() === photo.id"
                      >
                        <option value="">Which wall?</option>
                        @for (wall of store.walls(); track wall.id) {
                          <option [value]="wall.id" [selected]="wall.id === photo.wallTag">
                            {{ wall.label }}
                          </option>
                        }
                      </select>
                    </label>
                    <button
                      class="icon-button"
                      type="button"
                      [attr.aria-label]="'Delete ' + photo.originalFileName"
                      (click)="remove(photo)"
                    >
                      <svg lucideTrash2 aria-hidden="true"></svg>
                    </button>
                  </div>
                </li>
              }
            </ul>
          }
        </section>
      } @else if (store.error(); as error) {
        <sc-alert tone="danger">
          {{ error }}
          <button scButton="secondary" size="sm" type="button" (click)="store.load(id())">Try again</button>
        </sc-alert>
      } @else {
        <p class="sc-muted" role="status">Loading room…</p>
      }
    </div>

    <dialog #viewer class="viewer" aria-labelledby="viewer-title" (close)="viewing.set(null)">
      @if (viewing(); as photo) {
        <div class="viewer__body">
          <div class="viewer__header">
            <h2 id="viewer-title">{{ photo.originalFileName }}</h2>
            <button class="icon-button" type="button" aria-label="Close" autofocus (click)="viewer.close()">
              <svg lucideX aria-hidden="true"></svg>
            </button>
          </div>
          <img [src]="media(photo.url)" [alt]="'Photo ' + photo.originalFileName" (error)="imageFailed()" />
          <p class="sc-muted small">
            {{ photo.width }} × {{ photo.height }} px · {{ size(photo.sizeBytes) }} · added
            {{ photo.uploadedAt | date: 'medium' }}
          </p>
        </div>
      }
    </dialog>

    <sc-photo-consent #consent />
    <sc-confirm-dialog #confirmDelete heading="Delete this photo?" confirmLabel="Delete photo" tone="danger">
      <p>The photo is deleted permanently.</p>
    </sc-confirm-dialog>
  `,
})
export class Room {
  /** Route parameter (component input binding). */
  readonly id = input.required<string>();

  protected readonly store = inject(RoomPhotosStore);
  private readonly api = inject(ProjectsApi);
  private readonly auth = inject(AuthService);
  private readonly consent = viewChild.required<PhotoConsent>('consent');
  private readonly confirmDelete = viewChild.required<ConfirmDialog>('confirmDelete');
  private readonly viewer = viewChild.required<ElementRef<HTMLDialogElement>>('viewer');

  protected readonly accept = PHOTO_RULES.accept;
  protected readonly maxPhotos = PHOTO_RULES.maxPhotosPerRoom;
  protected readonly dragging = signal(false);
  protected readonly viewing = signal<PhotoResponse | null>(null);
  protected readonly tagging = signal<string | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly floor = computed(() => {
    const room = this.store.room();
    return room ? floorLabel(room.floorLevel) : '';
  });
  protected readonly uploadSummary = computed(() => {
    const uploads = this.store.uploads();
    const pending = uploads.filter((u) => u.status === 'queued' || u.status === 'uploading').length;
    const done = uploads.filter((u) => u.status === 'done').length;
    const failed = uploads.filter((u) => u.status === 'failed').length;
    if (uploads.length === 0) return '';
    return pending > 0
      ? `Uploading ${pending} ${pending === 1 ? 'photo' : 'photos'}.`
      : `${done} uploaded${failed ? `, ${failed} failed` : ''}.`;
  });
  private lastRefresh = 0;

  constructor() {
    // Only the route id is a dependency: load() reads store signals, which must not re-trigger it.
    effect(() => {
      const id = this.id();
      untracked(() => void this.store.load(id));
    });
  }

  protected media(path: string): string | null {
    return this.api.mediaUrl(path);
  }

  protected size(bytes: number): string {
    return formatBytes(bytes);
  }

  protected thumbWidth(photo: PhotoResponse): number {
    return photo.width >= photo.height ? 480 : Math.round((480 * photo.width) / photo.height);
  }

  protected thumbHeight(photo: PhotoResponse): number {
    return photo.height > photo.width ? 480 : Math.round((480 * photo.height) / photo.width);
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

  protected onDrag(event: DragEvent, over: boolean): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    this.dragging.set(over);
  }

  protected onDragLeave(event: DragEvent): void {
    const target = event.currentTarget as HTMLElement;
    if (!target.contains(event.relatedTarget as Node | null)) {
      this.dragging.set(false);
    }
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    void this.add([...(event.dataTransfer?.files ?? [])]);
  }

  protected onPicked(picker: HTMLInputElement): void {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    void this.add(files);
  }

  /** Consent comes first: nothing is sent until the person has agreed to the current photo notice. */
  private async add(files: File[]): Promise<void> {
    if (files.length === 0) return;
    if (!hasPhotoConsent(this.auth.user()) && !(await this.consent().ask())) return;
    this.store.enqueue(files);
  }

  protected async consentAndRetry(): Promise<void> {
    if (await this.consent().ask()) {
      this.store.retry();
    }
  }

  protected async tag(photo: PhotoResponse, wallTag: string): Promise<void> {
    this.tagging.set(photo.id);
    this.problem.set(null);
    try {
      await this.store.tag(photo.id, wallTag || null);
    } catch (e) {
      this.problem.set(`Couldn't tag “${photo.originalFileName}”: ${ApiError.from(e).userMessage}`);
    } finally {
      this.tagging.set(null);
    }
  }

  protected open(photo: PhotoResponse): void {
    this.viewing.set(photo);
    this.viewer().nativeElement.showModal();
  }

  protected async remove(photo: PhotoResponse): Promise<void> {
    if (await this.confirmDelete().ask()) {
      await this.store.remove(photo.id);
    }
  }

  /** An image that fails to load most likely has an expired link: fetch fresh ones (at most every 30 s). */
  protected imageFailed(): void {
    const now = Date.now();
    if (now - this.lastRefresh < REFRESH_COOLDOWN_MS) return;
    this.lastRefresh = now;
    void this.store.refreshPhotos().then(() => {
      const viewing = this.viewing();
      if (viewing) {
        this.viewing.set(this.store.photos().find((p) => p.id === viewing.id) ?? null);
      }
    });
  }
}
