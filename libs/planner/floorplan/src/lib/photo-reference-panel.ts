import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { LucideImage, LucideMousePointer2, LucideTrash2 } from '@lucide/angular';
import { ProjectsApi } from '@spacecraft/projects/state';
import type { PhotoResponse, WallTextureResponse } from '@spacecraft/shared/models';
import { Button, FormField, Input } from '@spacecraft/shared/ui';

export interface WallOption {
  readonly id: string;
  readonly label: string;
}

/**
 * The room's photos beside the plan (CLAUDE.md section 4): pick one to see it larger, tag it with the wall it shows
 * (from the list, or by clicking the wall on the plan), and turn part of it into a wall texture. Tags and textures
 * point at saved walls, so they wait while the plan has unsaved changes.
 */
@Component({
  selector: 'sc-photo-reference-panel',
  imports: [Button, FormField, Input, LucideImage, LucideMousePointer2, LucideTrash2],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './photo-reference-panel.scss',
  template: `
    @if (photos().length === 0) {
      <p class="sc-muted">
        No photos of this room yet. Add some on the room page: they help you get the shape and openings right.
      </p>
    } @else {
      @if (current(); as photo) {
        <figure class="viewer">
          <img
            [src]="media(photo.url)"
            [alt]="'Photo ' + photo.originalFileName"
            [width]="photo.width"
            [height]="photo.height"
            (error)="expired.emit()"
          />
          <figcaption class="sc-muted small">{{ photo.originalFileName }}</figcaption>
        </figure>

        @if (dirty()) {
          <p class="sc-muted small" role="note">Save the plan to tag photos or make wall textures.</p>
        }
        <sc-form-field label="Wall shown in this photo">
          <select scInput [value]="photo.wallTag ?? ''" [disabled]="dirty()" (change)="onTag(photo, $event)">
            <option value="">Not tagged</option>
            @for (w of walls(); track w.id) {
              <option [value]="w.id" [selected]="w.id === photo.wallTag">{{ w.label }}</option>
            }
          </select>
        </sc-form-field>
        <div class="actions">
          <button
            scButton="secondary"
            size="sm"
            type="button"
            [disabled]="dirty()"
            [attr.aria-pressed]="taggingPhotoId() === photo.id"
            (click)="tagByClick.emit(taggingPhotoId() === photo.id ? null : photo.id)"
          >
            <svg lucideMousePointer2 aria-hidden="true"></svg>
            {{ taggingPhotoId() === photo.id ? 'Cancel' : 'Tag by clicking a wall' }}
          </button>
          <button
            scButton="secondary"
            size="sm"
            type="button"
            [disabled]="dirty()"
            (click)="texture.emit(photo)"
          >
            <svg lucideImage aria-hidden="true"></svg> Use as wall texture
          </button>
        </div>
        @if (textureFor(photo); as t) {
          <p class="texture-note small">
            Texture on {{ label(t.wallId) }}.
            <button
              class="link-button"
              type="button"
              [attr.aria-label]="'Remove the texture from ' + label(t.wallId)"
              (click)="removeTexture.emit(t.id)"
            >
              <svg lucideTrash2 aria-hidden="true"></svg> Remove
            </button>
          </p>
        }
      }

      <ul class="thumbs" aria-label="Photos of this room">
        @for (photo of photos(); track photo.id) {
          <li>
            <button
              type="button"
              class="thumb"
              [class.thumb--current]="photo.id === current()?.id"
              [attr.aria-pressed]="photo.id === current()?.id"
              [attr.aria-label]="
                'Show ' + photo.originalFileName + (photo.wallTag ? ', ' + label(photo.wallTag) : '')
              "
              (click)="currentId.set(photo.id)"
            >
              <img
                [src]="media(photo.thumbnailUrl)"
                alt=""
                loading="lazy"
                decoding="async"
                (error)="expired.emit()"
              />
              @if (photo.wallTag) {
                <span class="thumb__tag" aria-hidden="true">{{ label(photo.wallTag) }}</span>
              }
            </button>
          </li>
        }
      </ul>
    }
  `,
})
export class PhotoReferencePanel {
  readonly photos = input.required<readonly PhotoResponse[]>();
  /** Walls of the saved plan. */
  readonly walls = input.required<readonly WallOption[]>();
  readonly textures = input<readonly WallTextureResponse[]>([]);
  readonly dirty = input(false);
  readonly taggingPhotoId = input<string | null>(null);

  readonly tagged = output<{ photoId: string; wallId: string | null }>();
  readonly tagByClick = output<string | null>();
  readonly texture = output<PhotoResponse>();
  readonly removeTexture = output<string>();
  /** A signed image link expired: fetch fresh ones. */
  readonly expired = output<void>();

  private readonly api = inject(ProjectsApi);
  protected readonly currentId = signal<string | null>(null);
  protected readonly current = computed(
    () => this.photos().find((p) => p.id === this.currentId()) ?? this.photos()[0] ?? null,
  );

  protected media(path: string): string | null {
    return this.api.mediaUrl(path);
  }

  protected label(wallId: string): string {
    return this.walls().find((w) => w.id === wallId)?.label ?? 'a removed wall';
  }

  protected textureFor(photo: PhotoResponse): WallTextureResponse | null {
    return this.textures().find((t) => t.photoId === photo.id) ?? null;
  }

  protected onTag(photo: PhotoResponse, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.tagged.emit({ photoId: photo.id, wallId: value === '' ? null : value });
  }
}
