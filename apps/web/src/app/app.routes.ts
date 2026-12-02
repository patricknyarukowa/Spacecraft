import { Route } from '@angular/router';
import { authGuard } from '@spacecraft/shared/data-access';
import { Landing } from './landing/landing';

export const appRoutes: Route[] = [
  { path: '', component: Landing, title: 'Spacecraft: see a space before you change it' },
  {
    path: 'privacy',
    loadComponent: () => import('./pages/privacy').then((m) => m.Privacy),
    title: 'Privacy · Spacecraft',
  },
  { path: 'auth', loadChildren: () => import('./auth/auth.routes').then((m) => m.authRoutes) },
  {
    path: 'app',
    canActivate: [authGuard],
    loadChildren: () => import('./workspace/workspace.routes').then((m) => m.workspaceRoutes),
  },
  {
    path: '**',
    loadComponent: () => import('./pages/not-found').then((m) => m.NotFound),
    title: 'Page not found · Spacecraft',
  },
];
