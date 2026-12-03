import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { AdminUserDetail, AdminUserSummary } from '@spacecraft/shared/models';
import { AdminApi, type AdminUserQuery } from './admin-api';
import { DEFAULT_PAGE_SIZE, withPagedList } from '@spacecraft/shared/data-access';

const initialQuery: AdminUserQuery = { sort: '-createdAt', page: 1, pageSize: DEFAULT_PAGE_SIZE };

/** The admin users table. Provide it on the users route so the state resets when the admin leaves. */
export const AdminUsersStore = signalStore(
  withState({ busyUserId: null as string | null }),
  withPagedList<AdminUserQuery, AdminUserSummary>(initialQuery, () => {
    const api = inject(AdminApi);
    return (query) => api.listUsers(query);
  }),
  withMethods((store, api = inject(AdminApi)) => {
    /**
     * Runs one row action and marks the row busy. Actions that answer with the account (`AdminUserDetail`) swap the
     * updated row in; the rest return nothing here. Errors propagate to the caller.
     */
    async function act(id: string, action: () => Promise<AdminUserDetail | null>): Promise<void> {
      patchState(store, { busyUserId: id });
      try {
        const detail = await action();
        if (detail) {
          store.replaceItem((u) => u.id === id, detail.user);
        }
      } finally {
        patchState(store, { busyUserId: null });
      }
    }
    return {
      deactivate: (id: string) => act(id, () => api.deactivateUser(id)),
      activate: (id: string) => act(id, () => api.activateUser(id)),
      disableTwoFactor: (id: string) => act(id, () => api.disableTwoFactor(id)),
      // The 202 body is a message, not the account: nothing in the row changes.
      sendPasswordReset: (id: string) =>
        act(id, async () => {
          await api.sendPasswordResetEmail(id);
          return null;
        }),
      /** Forces a change at next sign-in; the row is reloaded so the "must change" flag shows. */
      setTemporaryPassword: (id: string, password: string) =>
        act(id, async () => {
          await api.setTemporaryPassword(id, password);
          return api.getUser(id);
        }),
    };
  }),
);
