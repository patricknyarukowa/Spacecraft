import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import type { AuditLogEntry, AuditLogFilters } from '@spacecraft/shared/models';
import { AdminApi, type AuditLogQuery } from './admin-api';
import { DEFAULT_PAGE_SIZE, withPagedList } from '@spacecraft/shared/data-access';

/** The audit log viewer: newest first, filtered by actor, action, target and time range. */
export const AuditLogStore = signalStore(
  withState({ filters: { actions: [], targetTypes: [] } as AuditLogFilters }),
  withPagedList<AuditLogQuery, AuditLogEntry>({ page: 1, pageSize: DEFAULT_PAGE_SIZE }, () => {
    const api = inject(AdminApi);
    return (query) => api.listAuditLogs(query);
  }),
  withMethods((store, api = inject(AdminApi)) => ({
    /** The filter options (known actions and target types). A failure leaves free-text filtering available. */
    async loadFilters(): Promise<void> {
      try {
        patchState(store, { filters: await api.auditLogFilters() });
      } catch {
        // The list itself reports errors; empty option lists are an acceptable fallback here.
      }
    },
  })),
);
