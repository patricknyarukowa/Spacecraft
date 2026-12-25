import { Route } from '@angular/router';
import { unsavedDesignGuard } from '@spacecraft/planner/feature';
import { unsavedPlanGuard } from '@spacecraft/planner/floorplan';
import { authGuard, guestGuard, passwordChangeGuard, twoFactorGuard } from '@spacecraft/shared/data-access';

/**
 * Email-link pages (confirm email, reset password) live on the web app: links open in the browser, then the user
 * signs in here.
 */
export const appRoutes: Route[] = [
  {
    path: '',
    pathMatch: 'full',
    canActivate: [authGuard],
    loadComponent: () => import('./home/home.page').then((m) => m.HomePage),
  },
  {
    path: 'projects/:id',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/project.page').then((m) => m.ProjectPage),
  },
  {
    path: 'projects/:id/house',
    canActivate: [authGuard],
    canDeactivate: [unsavedDesignGuard],
    loadComponent: () => import('./projects/house.page').then((m) => m.HousePage),
  },
  {
    path: 'projects/:id/house/compare',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/house-compare.page').then((m) => m.HouseComparePage),
  },
  {
    path: 'new/wizard',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/room-wizard.page').then((m) => m.RoomWizardPage),
  },
  {
    path: 'projects/:id/wizard',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/room-wizard.page').then((m) => m.RoomWizardPage),
  },
  {
    path: 'projects/:id/plans/:planId',
    canActivate: [authGuard],
    canDeactivate: [(page: { canLeave?: () => Promise<boolean> }) => page.canLeave?.() ?? true],
    loadComponent: () => import('./projects/plan-trace.page').then((m) => m.PlanTracePage),
  },
  {
    path: 'rooms/:id',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/room.page').then((m) => m.RoomPage),
  },
  {
    path: 'rooms/:id/photos',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/room-photos.page').then((m) => m.RoomPhotosPage),
  },
  {
    path: 'rooms/:id/from-photos',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/room-from-photos.page').then((m) => m.RoomFromPhotosPage),
  },
  {
    path: 'rooms/:id/plan',
    canActivate: [authGuard],
    canDeactivate: [unsavedPlanGuard],
    loadComponent: () => import('./projects/room-plan.page').then((m) => m.RoomPlanPage),
  },
  {
    path: 'designs/:id',
    canActivate: [authGuard],
    canDeactivate: [unsavedDesignGuard],
    loadComponent: () => import('./projects/design-plan.page').then((m) => m.DesignPlanPage),
  },
  {
    path: 'compare',
    canActivate: [authGuard],
    loadComponent: () => import('./projects/compare.page').then((m) => m.ComparePage),
  },
  {
    path: 'account',
    canActivate: [authGuard],
    loadComponent: () => import('./auth/account.page').then((m) => m.AccountPage),
  },
  {
    path: 'change-password',
    canActivate: [passwordChangeGuard],
    loadComponent: () => import('./auth/change-password.page').then((m) => m.ChangePasswordPage),
  },
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./auth/login.page').then((m) => m.LoginPage),
  },
  {
    path: 'two-factor',
    canActivate: [twoFactorGuard],
    loadComponent: () => import('./auth/two-factor.page').then((m) => m.TwoFactorPage),
  },
  {
    path: 'register',
    canActivate: [guestGuard],
    loadComponent: () => import('./auth/register.page').then((m) => m.RegisterPage),
  },
  {
    path: 'forgot',
    canActivate: [guestGuard],
    loadComponent: () => import('./auth/forgot.page').then((m) => m.ForgotPage),
  },
  { path: '**', redirectTo: '' },
];
