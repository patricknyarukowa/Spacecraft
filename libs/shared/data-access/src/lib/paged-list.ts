import { patchState, signalStoreFeature, withComputed, withMethods, withState } from '@ngrx/signals';
import { computed } from '@angular/core';
import { HttpParams } from '@angular/common/http';
import { ApiError } from './api-error';

export interface Paged<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalCount: number;
}

export interface PagedQuery {
  readonly page?: number | null;
  readonly pageSize?: number | null;
}

export interface PagedListState<Q extends PagedQuery, T> {
  readonly query: Q;
  readonly items: readonly T[];
  readonly total: number;
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
}

export const DEFAULT_PAGE_SIZE = 25;

/**
 * Server-paged list state: the current query, the page of items, loading and error. Only the latest request
 * wins, so fast typing in a search box can never show results for an older query. Changing any filter returns
 * to page 1.
 *
 * `fetcher` runs once in the store's injection context (so it may call `inject`) and returns the page loader.
 */
export function withPagedList<Q extends PagedQuery, T>(
  initialQuery: Q,
  fetcher: () => (query: Q) => Promise<Paged<T>>,
) {
  return signalStoreFeature(
    withState<PagedListState<Q, T>>({
      query: initialQuery,
      items: [],
      total: 0,
      loading: false,
      loaded: false,
      error: null,
    }),
    withComputed((store) => ({
      page: computed(() => store.query().page ?? 1),
      pageSize: computed(() => store.query().pageSize ?? DEFAULT_PAGE_SIZE),
    })),
    withMethods((store) => {
      const fetch = fetcher();
      // ngrx widens a generic state slice to its constraint, hence the casts back to Q below.
      const query = (): Q => store.query() as Q;
      let latest = 0;
      const load = async (): Promise<void> => {
        const request = ++latest;
        patchState(store, { loading: true, error: null });
        try {
          const result = await fetch(query());
          if (request !== latest) {
            return;
          }
          patchState(store, {
            items: result.items,
            total: result.totalCount,
            query: { ...query(), page: result.page, pageSize: result.pageSize } as Q,
            loading: false,
            loaded: true,
          });
        } catch (error) {
          if (request === latest) {
            patchState(store, { loading: false, error: ApiError.from(error).userMessage });
          }
        }
      };
      return {
        load,
        /** Applies filter changes and reloads from page 1 (unless a page is given). */
        setQuery(changes: Partial<Q>): Promise<void> {
          patchState(store, { query: { ...query(), page: 1, ...changes } as Q });
          return load();
        },
        goToPage(page: number): Promise<void> {
          patchState(store, { query: { ...query(), page } as Q });
          return load();
        },
        /** Swaps one row for its updated version (after a mutation) without refetching the page. */
        replaceItem(matches: (item: T) => boolean, next: T): void {
          patchState(store, { items: store.items().map((item) => (matches(item) ? next : item)) });
        },
      };
    }),
  );
}

/** Query parameters from defined, non-empty values only. */
export function toParams(query: object): HttpParams {
  let params = new HttpParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') {
      continue;
    }
    params = params.set(key, String(value));
  }
  return params;
}
