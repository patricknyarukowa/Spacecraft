import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import type { CatalogueItemResponse } from '@spacecraft/shared/models';
import { AdminApi, type CatalogueQuery } from './admin-api';
import { DEFAULT_PAGE_SIZE, withPagedList } from '@spacecraft/shared/data-access';

/** The admin catalogue list, retired items included so they can be restored. */
export const CatalogueAdminStore = signalStore(
  withPagedList<CatalogueQuery, CatalogueItemResponse>(
    { includeRetired: true, page: 1, pageSize: DEFAULT_PAGE_SIZE },
    () => {
      const api = inject(AdminApi);
      return (query) => api.listCatalogue(query);
    },
  ),
);
