import { Route } from '@angular/router';
import { Landing } from './landing/landing';

export const appRoutes: Route[] = [
  { path: '', component: Landing, title: 'Spacecraft: see a space before you change it' },
  {
    path: 'privacy',
    loadComponent: () => import('./pages/privacy').then((m) => m.Privacy),
    title: 'Privacy · Spacecraft',
  },
  {
    // Placeholder until Phase 2 delivers authentication.
    path: 'auth/:mode',
    loadComponent: () => import('./pages/coming-soon').then((m) => m.ComingSoon),
    title: 'Coming soon · Spacecraft',
  },
  {
    path: '**',
    loadComponent: () => import('./pages/not-found').then((m) => m.NotFound),
    title: 'Page not found · Spacecraft',
  },
];
