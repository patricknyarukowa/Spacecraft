import { Route } from '@angular/router';

/** Lazy `/app/*` routes; the parent route applies `authGuard`. */
export const workspaceRoutes: Route[] = [
  { path: '', pathMatch: 'full', redirectTo: 'projects' },
  {
    path: 'projects',
    loadComponent: () => import('./projects').then((m) => m.Projects),
    title: 'Your projects · Spacecraft',
  },
  {
    path: 'projects/:id',
    loadComponent: () => import('./project').then((m) => m.Project),
    title: 'Project · Spacecraft',
  },
  {
    path: 'rooms/:id',
    loadComponent: () => import('./room').then((m) => m.Room),
    title: 'Room · Spacecraft',
  },
  {
    path: 'account',
    loadComponent: () => import('./account').then((m) => m.Account),
    title: 'Your account · Spacecraft',
  },
];
