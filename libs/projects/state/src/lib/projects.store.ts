import { inject } from '@angular/core';
import { signalStore, withMethods } from '@ngrx/signals';
import { withPagedList } from '@spacecraft/shared/data-access';
import type { CreateProjectRequest, ProjectResponse } from '@spacecraft/shared/models';
import { ProjectsApi, type ProjectQuery } from './projects-api';

export const PROJECTS_PAGE_SIZE = 24;

/** The dashboard: the caller's projects, newest activity first, with search and a type filter. */
export const ProjectsStore = signalStore(
  withPagedList<ProjectQuery, ProjectResponse>({ sort: '-updatedAt', pageSize: PROJECTS_PAGE_SIZE }, () => {
    const api = inject(ProjectsApi);
    return (query) => api.listProjects(query);
  }),
  withMethods((_store, api = inject(ProjectsApi)) => ({
    create(request: CreateProjectRequest): Promise<ProjectResponse> {
      return api.createProject(request);
    },
  })),
);
