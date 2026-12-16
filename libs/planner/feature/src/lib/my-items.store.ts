import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { ProjectsApi } from '@spacecraft/projects/state';
import { ApiError } from '@spacecraft/shared/data-access';

/** The server's limits (CatalogueListRules): the newest 24 recent items are kept; 200 favourites at most. */
export const MAX_RECENT = 24;
export const MAX_FAVOURITES = 200;

interface MyItemsState {
  /** Catalogue item ids, newest first. */
  readonly favourites: readonly string[];
  readonly recent: readonly string[];
  readonly loaded: boolean;
  /** The last change that could not be saved, in words; cleared by the next change. */
  readonly error: string | null;
}

/**
 * The user's favourite and recently added catalogue items (ADR-129). They are kept on the server, so they follow the
 * user between the web and Android. Changes show at once and are sent one after another, so a quick on-off-on of
 * one heart reaches the server in the order it was pressed; a refused change is put back.
 */
export const MyItemsStore = signalStore(
  withState<MyItemsState>({ favourites: [], recent: [], loaded: false, error: null }),
  withComputed((store) => ({
    favouriteIds: computed(() => new Set(store.favourites())),
  })),
  withMethods((store) => {
    const api = inject(ProjectsApi);
    let queue: Promise<unknown> = Promise.resolve();
    const send = (call: () => Promise<void>): Promise<void> => {
      const next = queue.then(call);
      queue = next.catch(() => undefined);
      return next;
    };

    return {
      /** Best effort: without the lists the planner still works, with empty My items. */
      async load(): Promise<void> {
        try {
          const lists = await api.getCatalogueLists();
          patchState(store, {
            favourites: lists.favourites.map((i) => i.id),
            recent: lists.recent.map((i) => i.id),
            loaded: true,
          });
        } catch {
          patchState(store, { loaded: true });
        }
      },

      async toggleFavourite(itemId: string): Promise<boolean> {
        const on = !store.favouriteIds().has(itemId);
        if (on && store.favourites().length >= MAX_FAVOURITES) {
          patchState(store, { error: `You can keep up to ${MAX_FAVOURITES} favourites. Remove one first.` });
          return false;
        }
        const before = store.favourites();
        patchState(store, {
          favourites: on ? [itemId, ...before] : before.filter((id) => id !== itemId),
          error: null,
        });
        try {
          await send(() => (on ? api.addFavourite(itemId) : api.removeFavourite(itemId)));
          return true;
        } catch (error) {
          patchState(store, {
            favourites: on
              ? store.favourites().filter((id) => id !== itemId)
              : [itemId, ...store.favourites().filter((id) => id !== itemId)],
            error:
              error instanceof ApiError && error.status === 409
                ? `You can keep up to ${MAX_FAVOURITES} favourites. Remove one first.`
                : 'Your favourites could not be saved. Please try again.',
          });
          return false;
        }
      },

      /** After an item is added to a design. A failure is ignored: the list is a convenience. */
      touchRecent(itemId: string): void {
        patchState(store, {
          recent: [itemId, ...store.recent().filter((id) => id !== itemId)].slice(0, MAX_RECENT),
        });
        void send(() => api.touchRecent(itemId)).catch(() => undefined);
      },

      dismissError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
