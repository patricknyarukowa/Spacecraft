import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { ApiError, withPagedList } from '@spacecraft/shared/data-access';
import type { CreateProjectRequest, ProjectResponse } from '@spacecraft/shared/models';
import { ProjectsApi, type ProjectQuery } from './projects-api';

export const PROJECTS_PAGE_SIZE = 24;

interface DashboardState {
  /** The project just deleted, so the dashboard can offer "Undo". */
  readonly lastDeleted: Pick<ProjectResponse, 'id' | 'name'> | null;
  readonly actionError: string | null;
}

/**
 * The dashboard: the caller's projects, newest activity first, with search, a type filter and a "recently
 * deleted" view. Deleting is soft, so it offers an undo and a restore for 30 days.
 */
export const ProjectsStore = signalStore(
  withPagedList<ProjectQuery, ProjectResponse>(
    { sort: '-updatedAt', deleted: false, pageSize: PROJECTS_PAGE_SIZE },
    () => {
      const api = inject(ProjectsApi);
      return (query) => api.listProjects(query);
    },
  ),
  withState<DashboardState>({ lastDeleted: null, actionError: null }),
  withMethods((store, api = inject(ProjectsApi)) => ({
    create(request: CreateProjectRequest): Promise<ProjectResponse> {
      return api.createProject(request);
    },
    async remove(project: Pick<ProjectResponse, 'id' | 'name'>): Promise<void> {
      patchState(store, { actionError: null });
      try {
        await api.deleteProject(project.id);
        patchState(store, { lastDeleted: { id: project.id, name: project.name } });
        await store.load();
      } catch (error) {
        patchState(store, { actionError: ApiError.from(error).userMessage });
      }
    },
    async restore(id: string): Promise<ProjectResponse | null> {
      patchState(store, { actionError: null });
      try {
        const restored = await api.restoreProject(id);
        if (store.lastDeleted()?.id === id) {
          patchState(store, { lastDeleted: null });
        }
        await store.load();
        return restored;
      } catch (error) {
        patchState(store, { actionError: ApiError.from(error).userMessage });
        return null;
      }
    },
    dismissUndo(): void {
      patchState(store, { lastDeleted: null });
    },
  })),
);
