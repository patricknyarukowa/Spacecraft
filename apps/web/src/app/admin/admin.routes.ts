import { Route } from '@angular/router';
import { provideIcons } from '../icons';
import { AdminShell } from './admin-shell';

/**
 * Lazy `/admin/*` routes; the parent route applies `adminGuard` (cosmetic: every `/api/v1/admin` endpoint
 * enforces the Admin policy on the server). Web only (ADR-024).
 */
export const adminRoutes: Route[] = [
  {
    path: '',
    providers: [provideIcons()],
    children: [
      {
        path: '',
        component: AdminShell,
        children: [
          { path: '', pathMatch: 'full', redirectTo: 'users' },
          {
            path: 'users',
            loadComponent: () => import('./users').then((m) => m.AdminUsers),
            title: 'Users · Admin · Spacecraft',
          },
          {
            path: 'audit-log',
            loadComponent: () => import('./audit-log').then((m) => m.AdminAuditLog),
            title: 'Audit log · Admin · Spacecraft',
          },
          {
            path: 'catalogue',
            loadComponent: () => import('./catalogue-list').then((m) => m.AdminCatalogueList),
            title: 'Catalogue · Admin · Spacecraft',
          },
          {
            path: 'catalogue/new',
            loadComponent: () => import('./catalogue-edit').then((m) => m.AdminCatalogueEdit),
            title: 'New catalogue item · Admin · Spacecraft',
          },
          {
            path: 'catalogue/:id',
            loadComponent: () => import('./catalogue-edit').then((m) => m.AdminCatalogueEdit),
            title: 'Catalogue item · Admin · Spacecraft',
          },
          {
            path: 'templates',
            loadComponent: () => import('./templates-list').then((m) => m.AdminTemplatesList),
            title: 'Room templates · Admin · Spacecraft',
          },
          {
            path: 'templates/new',
            loadComponent: () => import('./template-edit').then((m) => m.AdminTemplateEdit),
            title: 'New room template · Admin · Spacecraft',
          },
          {
            path: 'templates/:id',
            loadComponent: () => import('./template-edit').then((m) => m.AdminTemplateEdit),
            title: 'Room template · Admin · Spacecraft',
          },
        ],
      },
    ],
  },
];
