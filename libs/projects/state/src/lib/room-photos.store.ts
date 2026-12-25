import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';
import { ApiError, UploadsInProgress } from '@spacecraft/shared/data-access';
import type { PhotoResponse, ProjectType, RoomResponse } from '@spacecraft/shared/models';
import type { Subscription } from 'rxjs';
import { PHOTO_RULES, photoProblem } from './photo-rules';
import { ProjectsApi } from './projects-api';

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'failed';

export interface UploadItem {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly status: UploadStatus;
  /** 0..1 while uploading. */
  readonly progress: number;
  readonly error: string | null;
  /** The server's error code, e.g. `photo_consent_required`, so the page can react to it. */
  readonly code: string | null;
}

interface RoomPhotosState {
  readonly room: RoomResponse | null;
  /** For the breadcrumb; loaded after the room and optional. */
  readonly projectName: string | null;
  /** A house room is furnished in the house editor (PLAN section 20.1); loaded with the project's name. */
  readonly projectType: ProjectType | null;
  readonly photos: readonly PhotoResponse[];
  readonly uploads: readonly UploadItem[];
  readonly loading: boolean;
  readonly notFound: boolean;
  readonly error: string | null;
}

export const CONSENT_REQUIRED = 'photo_consent_required';

/**
 * A room and its photos, plus the upload queue: files are pre-checked, then sent at most
 * {@link PHOTO_RULES.maxParallelUploads} at a time with progress. Files stay out of the state (only their names and
 * sizes are kept) and are released once uploaded.
 */
export const RoomPhotosStore = signalStore(
  withState<RoomPhotosState>({
    room: null,
    projectName: null,
    projectType: null,
    photos: [],
    uploads: [],
    loading: false,
    notFound: false,
    error: null,
  }),
  withComputed((store) => ({
    pending: computed(() => store.uploads().filter((u) => u.status === 'queued' || u.status === 'uploading')),
    consentRequired: computed(() => store.uploads().some((u) => u.code === CONSENT_REQUIRED)),
    walls: computed(
      () => store.room()?.geometry.walls.map((w, i) => ({ id: w.id, label: `Wall ${i + 1}` })) ?? [],
    ),
  })),
  withComputed((store) => ({
    remainingSlots: computed(
      () => PHOTO_RULES.maxPhotosPerRoom - store.photos().length - store.pending().length,
    ),
  })),
  withMethods((store, api = inject(ProjectsApi), uploading = inject(UploadsInProgress)) => {
    const files = new Map<number, File>();
    // The queue counts as one upload from its first file to its last, so the idle sign-out waits for all of it.
    let endUpload: (() => void) | null = null;
    const noteQueue = (): void => {
      if (store.pending().length > 0) {
        endUpload ??= uploading.begin();
      } else {
        endUpload?.();
        endUpload = null;
      }
    };
    const running = new Map<number, Subscription>();
    let nextId = 1;

    const update = (id: number, changes: Partial<UploadItem>): void =>
      patchState(store, { uploads: store.uploads().map((u) => (u.id === id ? { ...u, ...changes } : u)) });

    const pump = (): void => {
      noteQueue();
      const roomId = store.room()?.id;
      if (!roomId) return;
      for (const item of store.uploads()) {
        if (running.size >= PHOTO_RULES.maxParallelUploads) return;
        const file = files.get(item.id);
        if (item.status !== 'queued' || !file) continue;
        update(item.id, { status: 'uploading', progress: 0, error: null, code: null });
        const subscription = api.uploadPhoto(roomId, file, file.name).subscribe({
          next: (event) => {
            if (event.kind === 'progress') {
              update(item.id, { progress: event.progress });
            } else {
              files.delete(item.id);
              patchState(store, { photos: [event.photo, ...store.photos()] });
              update(item.id, { status: 'done', progress: 1 });
            }
          },
          error: (error: unknown) => {
            const apiError = ApiError.from(error);
            running.delete(item.id);
            update(item.id, {
              status: 'failed',
              error: apiError.fieldError('file') ?? apiError.userMessage,
              code: apiError.code,
            });
            pump();
          },
          complete: () => {
            running.delete(item.id);
            pump();
          },
        });
        if (!subscription.closed) {
          running.set(item.id, subscription);
        }
      }
    };

    const stopAll = (): void => {
      running.forEach((s) => s.unsubscribe());
      running.clear();
      files.clear();
      endUpload?.();
      endUpload = null;
    };

    return {
      async load(roomId: string): Promise<void> {
        if (store.room()?.id !== roomId) {
          stopAll();
          patchState(store, { room: null, projectName: null, projectType: null, photos: [], uploads: [] });
        }
        patchState(store, { loading: true, error: null, notFound: false });
        try {
          const [room, photos] = await Promise.all([api.getRoom(roomId), api.listPhotos(roomId)]);
          patchState(store, { room, photos, loading: false });
          void api.getProject(room.projectId).then(
            (project) =>
              store.room()?.id === room.id &&
              patchState(store, { projectName: project.name, projectType: project.type }),
            () => undefined, // The breadcrumb falls back to "Project".
          );
        } catch (error) {
          const apiError = ApiError.from(error);
          patchState(store, {
            loading: false,
            notFound: apiError.status === 404,
            error: apiError.status === 404 ? null : apiError.userMessage,
          });
        }
      },
      /** Fetches fresh signed URLs (they last five minutes), e.g. after an image fails to load. */
      async refreshPhotos(): Promise<void> {
        const roomId = store.room()?.id;
        if (!roomId) return;
        try {
          patchState(store, { photos: await api.listPhotos(roomId) });
        } catch (error) {
          patchState(store, { error: ApiError.from(error).userMessage });
        }
      },
      /** Queues files; ones that fail the pre-checks, or exceed the room's photo limit, are shown as failed. */
      enqueue(selected: readonly File[]): void {
        let slots = store.remainingSlots();
        const added: UploadItem[] = selected.map((file) => {
          const id = nextId++;
          const base = { id, name: file.name || 'photo', size: file.size, progress: 0, code: null };
          const problem =
            photoProblem(file) ??
            (slots <= 0 ? `A room can have up to ${PHOTO_RULES.maxPhotosPerRoom} photos.` : null);
          if (problem) {
            return { ...base, status: 'failed', error: problem };
          }
          slots--;
          files.set(id, file);
          return { ...base, status: 'queued', error: null };
        });
        patchState(store, { uploads: [...store.uploads(), ...added] });
        pump();
      },
      cancel(id: number): void {
        running.get(id)?.unsubscribe();
        running.delete(id);
        files.delete(id);
        patchState(store, { uploads: store.uploads().filter((u) => u.id !== id) });
        pump();
      },
      /** Retries failed uploads whose file is still held (pre-check failures can't be retried). */
      retry(id?: number): void {
        for (const item of store.uploads()) {
          if (item.status === 'failed' && files.has(item.id) && (id === undefined || item.id === id)) {
            update(item.id, { status: 'queued', error: null, code: null, progress: 0 });
          }
        }
        pump();
      },
      canRetry(id: number): boolean {
        return files.has(id);
      },
      dismiss(id: number): void {
        files.delete(id);
        patchState(store, { uploads: store.uploads().filter((u) => u.id !== id) });
      },
      clearFinished(): void {
        const finished = store.uploads().filter((u) => u.status === 'done' || u.status === 'failed');
        finished.forEach((u) => files.delete(u.id));
        patchState(store, { uploads: store.uploads().filter((u) => !finished.includes(u)) });
      },
      /** Throws {@link ApiError}. */
      async tag(photoId: string, wallTag: string | null): Promise<void> {
        const photo = await api.tagPhoto(photoId, wallTag);
        patchState(store, { photos: store.photos().map((p) => (p.id === photoId ? photo : p)) });
      },
      async remove(photoId: string): Promise<boolean> {
        patchState(store, { error: null });
        try {
          await api.deletePhoto(photoId);
          patchState(store, { photos: store.photos().filter((p) => p.id !== photoId) });
          return true;
        } catch (error) {
          patchState(store, { error: ApiError.from(error).userMessage });
          return false;
        }
      },
      clearError(): void {
        patchState(store, { error: null });
      },
      stopAll,
    };
  }),
  withHooks((store) => ({
    onDestroy: () => store.stopAll(),
  })),
);
