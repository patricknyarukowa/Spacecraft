import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import type { RoomTemplateResponse } from '@spacecraft/shared/models';
import { ApiError } from '@spacecraft/shared/data-access';
import { AdminApi } from './admin-api';

interface TemplatesState {
  readonly templates: readonly RoomTemplateResponse[];
  readonly loading: boolean;
  readonly error: string | null;
}

/** Room templates are few (the server caps the list), so they are loaded whole: built-ins first, then by name. */
export const TemplatesAdminStore = signalStore(
  withState<TemplatesState>({ templates: [], loading: false, error: null }),
  withComputed((store) => ({
    sorted: computed(() =>
      [...store.templates()].sort(
        (a, b) => Number(b.isBuiltIn) - Number(a.isBuiltIn) || a.name.localeCompare(b.name),
      ),
    ),
  })),
  withMethods((store, api = inject(AdminApi)) => ({
    async load(): Promise<void> {
      patchState(store, { loading: true, error: null });
      try {
        patchState(store, { templates: await api.listTemplates(), loading: false });
      } catch (error) {
        patchState(store, { loading: false, error: ApiError.from(error).userMessage });
      }
    },
    replace(next: RoomTemplateResponse): void {
      patchState(store, { templates: store.templates().map((t) => (t.id === next.id ? next : t)) });
    },
  })),
);
