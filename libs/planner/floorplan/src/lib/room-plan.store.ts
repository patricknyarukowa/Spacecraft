import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import {
  canRedo,
  canUndo,
  createHistory,
  record,
  redo,
  removedWallIds,
  seal,
  undo,
  validateGeometry,
  type History,
  type LengthUnits,
} from '@spacecraft/planner/engine';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';
import type {
  PhotoResponse,
  RoomGeometry,
  RoomResponse,
  TexturePoint,
  WallTextureResponse,
} from '@spacecraft/shared/models';

/** What is selected in the editor; the inspector shows its properties. */
export type PlanSelection =
  | { readonly kind: 'corner'; readonly id: string }
  | { readonly kind: 'wall'; readonly id: string }
  | { readonly kind: 'opening'; readonly id: string }
  | null;

interface RoomPlanState {
  readonly room: RoomResponse | null;
  readonly projectName: string | null;
  readonly photos: readonly PhotoResponse[];
  readonly textures: readonly WallTextureResponse[];
  readonly history: History<RoomGeometry> | null;
  /** The geometry as last loaded or saved, to tell whether there are unsaved changes. */
  readonly saved: RoomGeometry | null;
  readonly selection: PlanSelection;
  readonly units: LengthUnits;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly notFound: boolean;
  /** Someone saved this room since it was loaded (412); the user chooses which version wins. */
  readonly conflict: boolean;
  readonly error: string | null;
}

const EMPTY_PROBLEMS: readonly string[] = [];

/**
 * One room's floor plan while it is being edited: the room, its photos and wall textures, and the geometry with an
 * undo history. Geometry is validated locally with the same rules as the server (shared fixtures, ADR-018), so the
 * editor can explain problems before saving; the server still validates every save.
 */
export const RoomPlanStore = signalStore(
  withState<RoomPlanState>({
    room: null,
    projectName: null,
    photos: [],
    textures: [],
    history: null,
    saved: null,
    selection: null,
    units: 'metric',
    loading: false,
    saving: false,
    notFound: false,
    conflict: false,
    error: null,
  }),
  withComputed((store) => {
    const geometry = computed(() => store.history()?.present ?? null);
    return {
      geometry,
      problems: computed(() => {
        const g = geometry();
        return g ? validateGeometry(g) : EMPTY_PROBLEMS;
      }),
      dirty: computed(() => {
        const g = geometry();
        const saved = store.saved();
        return !!g && !!saved && JSON.stringify(g) !== JSON.stringify(saved);
      }),
      canUndo: computed(() => !!store.history() && canUndo(store.history() as History<unknown>)),
      canRedo: computed(() => !!store.history() && canRedo(store.history() as History<unknown>)),
      /** "Wall 1".. by position, as on the photos page. */
      wallLabels: computed(
        () => new Map((geometry()?.walls ?? []).map((w, i) => [w.id, `Wall ${i + 1}`] as const)),
      ),
      /** Walls in the saved plan: photo tags and textures can only point at these. */
      savedWallIds: computed(() => new Set((store.saved()?.walls ?? []).map((w) => w.id))),
    };
  }),
  withComputed((store) => ({
    /** Removed walls that have tagged photos or textures, which saving will clear. */
    lossOnSave: computed(() => {
      const g = store.geometry();
      const saved = store.saved();
      if (!g || !saved) return { walls: 0, tags: 0, textures: 0 };
      const removed = new Set(removedWallIds(saved, g));
      return {
        walls: removed.size,
        tags: store.photos().filter((p) => p.wallTag && removed.has(p.wallTag)).length,
        textures: store.textures().filter((t) => removed.has(t.wallId)).length,
      };
    }),
    textureByWall: computed(() => new Map(store.textures().map((t) => [t.wallId, t] as const))),
  })),
  withMethods((store, api = inject(ProjectsApi)) => {
    const fail = (error: unknown, fallback: string): void =>
      patchState(store, {
        // Field messages (e.g. "Mark the wall's corners in order") say more than the problem title.
        error:
          error instanceof ApiError
            ? (Object.values(error.fieldErrors)[0]?.[0] ?? error.userMessage)
            : fallback,
      });

    const loadSide = async (roomId: string): Promise<void> => {
      const [photos, textures] = await Promise.all([api.listPhotos(roomId), api.listWallTextures(roomId)]);
      patchState(store, { photos, textures });
    };

    const adopt = (room: RoomResponse, keepHistory: boolean): void => {
      const history = store.history();
      patchState(store, {
        room,
        saved: room.geometry,
        history:
          keepHistory && history
            ? // The server may normalise (winding, provider stamp): show what was stored without a new undo step.
              { ...seal(history), present: room.geometry }
            : createHistory(room.geometry),
        conflict: false,
      });
    };

    const save = async (version: string): Promise<boolean> => {
      const room = store.room();
      const geometry = store.geometry();
      if (!room || !geometry || store.saving()) return false;
      if (store.problems().length > 0) {
        patchState(store, { error: 'Fix the problems listed before saving.' });
        return false;
      }
      patchState(store, { saving: true, error: null });
      try {
        const saved = await api.updateGeometry(room.id, geometry, version);
        adopt(saved, true);
        // Removing walls clears their tags and textures on the server.
        await loadSide(room.id);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 412) {
          patchState(store, { conflict: true });
        } else {
          fail(error, 'The plan could not be saved. Try again.');
        }
        return false;
      } finally {
        patchState(store, { saving: false });
      }
    };

    return {
      async load(roomId: string): Promise<void> {
        patchState(store, { loading: true, notFound: false, error: null });
        try {
          const room = await api.getRoom(roomId);
          adopt(room, false);
          patchState(store, { selection: null });
          await loadSide(roomId);
          api.getProject(room.projectId).then(
            (p) => patchState(store, { projectName: p.name }),
            () => undefined,
          );
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            patchState(store, { notFound: true, room: null, history: null });
          } else {
            fail(error, 'The room could not be loaded.');
          }
        } finally {
          patchState(store, { loading: false });
        }
      },

      /** Records an edit. Steps of one gesture share a `mergeKey` so they undo together; call `endGesture` after. */
      apply(next: RoomGeometry, mergeKey: string | null = null): void {
        const history = store.history();
        if (history) patchState(store, { history: record(history, next, mergeKey), error: null });
      },

      endGesture(): void {
        const history = store.history();
        if (history) patchState(store, { history: seal(history) });
      },

      undo(): void {
        const history = store.history();
        if (history) patchState(store, { history: undo(history), selection: null });
      },

      redo(): void {
        const history = store.history();
        if (history) patchState(store, { history: redo(history), selection: null });
      },

      select(selection: PlanSelection): void {
        patchState(store, { selection });
      },

      setUnits(units: LengthUnits): void {
        patchState(store, { units });
      },

      dismissError(): void {
        patchState(store, { error: null });
      },

      save(): Promise<boolean> {
        const room = store.room();
        return room ? save(room.version) : Promise.resolve(false);
      },

      /** Conflict: drop local edits and load what was saved elsewhere. */
      async discardAndReload(): Promise<void> {
        const room = store.room();
        if (room) await this.load(room.id);
      },

      /** Conflict: save the local plan over the newer one. */
      async overwrite(): Promise<boolean> {
        const room = store.room();
        if (!room) return false;
        try {
          const latest = await api.getRoom(room.id);
          patchState(store, { room: { ...room, version: latest.version } });
          return await save(latest.version);
        } catch (error) {
          fail(error, 'The plan could not be saved. Try again.');
          return false;
        }
      },

      /** Tags a photo with a saved wall (or clears it with null). */
      async tagPhoto(photoId: string, wallId: string | null): Promise<void> {
        try {
          const photo = await api.tagPhoto(photoId, wallId);
          patchState(store, { photos: store.photos().map((p) => (p.id === photo.id ? photo : p)) });
        } catch (error) {
          fail(error, 'The photo could not be tagged.');
        }
      },

      async createTexture(
        photoId: string,
        wallId: string,
        corners: readonly TexturePoint[],
      ): Promise<boolean> {
        try {
          const texture = await api.createWallTexture(photoId, { wallId, corners: [...corners] });
          patchState(store, {
            textures: [...store.textures().filter((t) => t.wallId !== texture.wallId), texture],
          });
          return true;
        } catch (error) {
          fail(error, 'The wall texture could not be made.');
          return false;
        }
      },

      async deleteTexture(id: string): Promise<void> {
        try {
          await api.deleteWallTexture(id);
          patchState(store, { textures: store.textures().filter((t) => t.id !== id) });
        } catch (error) {
          fail(error, 'The wall texture could not be removed.');
        }
      },

      /** Fresh signed URLs (they last five minutes). */
      async refreshMedia(): Promise<void> {
        const room = store.room();
        if (room) await loadSide(room.id).catch(() => undefined);
      },
    };
  }),
);
