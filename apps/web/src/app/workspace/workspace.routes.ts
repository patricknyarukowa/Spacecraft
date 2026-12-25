import { Route } from '@angular/router';
import { provideIcons } from '../icons';
import { unsavedDesignGuard } from '@spacecraft/planner/feature';
import { unsavedPlanGuard } from '@spacecraft/planner/floorplan';
import { unlessSignedOut } from '../shared/forced-leave';

/** Lazy `/app/*` routes; the parent route applies `authGuard`. */
export const workspaceRoutes: Route[] = [
  {
    path: '',
    providers: [provideIcons()],
    children: [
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
        path: 'projects/:id/house/compare',
        loadComponent: () => import('./house-compare-page').then((m) => m.HouseComparePage),
        title: 'Compare versions · Spacecraft',
      },
      {
        path: 'projects/:id/house',
        loadComponent: () => import('./house-page').then((m) => m.HousePage),
        canDeactivate: [unlessSignedOut(unsavedDesignGuard)],
        title: 'House editor · Spacecraft',
      },
      {
        path: 'new/wizard',
        loadComponent: () => import('./room-wizard-page').then((m) => m.RoomWizardPage),
        title: 'Room wizard · Spacecraft',
      },
      {
        path: 'projects/:id/wizard',
        loadComponent: () => import('./room-wizard-page').then((m) => m.RoomWizardPage),
        title: 'Room wizard · Spacecraft',
      },
      {
        path: 'projects/:id/plans/:planId',
        loadComponent: () => import('./plan-trace-page').then((m) => m.PlanTracePage),
        canDeactivate: [
          unlessSignedOut((page: { canLeave?: () => Promise<boolean> }) => page.canLeave?.() ?? true),
        ],
        title: 'Trace a floor plan · Spacecraft',
      },
      {
        path: 'rooms/:id',
        loadComponent: () => import('./room').then((m) => m.Room),
        title: 'Room · Spacecraft',
      },
      {
        path: 'rooms/:id/photos',
        loadComponent: () => import('./room-photos').then((m) => m.RoomPhotos),
        title: 'Room photos · Spacecraft',
      },
      {
        path: 'rooms/:id/from-photos',
        loadComponent: () => import('./room-from-photos').then((m) => m.RoomFromPhotos),
        title: '3D room from photos · Spacecraft',
      },
      {
        path: 'rooms/:id/plan',
        loadComponent: () => import('./room-plan').then((m) => m.RoomPlan),
        canDeactivate: [unlessSignedOut(unsavedPlanGuard)],
        title: 'Floor plan · Spacecraft',
      },
      {
        path: 'designs/:id',
        loadComponent: () => import('./design-plan').then((m) => m.DesignPlan),
        canDeactivate: [unlessSignedOut(unsavedDesignGuard)],
        title: 'Planner · Spacecraft',
      },
      {
        path: 'compare',
        loadComponent: () => import('./design-compare').then((m) => m.DesignComparePage),
        title: 'Compare designs · Spacecraft',
      },
      {
        path: 'account',
        loadComponent: () => import('./account').then((m) => m.Account),
        title: 'Your account · Spacecraft',
      },
    ],
  },
];
