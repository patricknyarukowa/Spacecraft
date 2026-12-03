import { Route } from '@angular/router';
import { provideIcons } from '../icons';
import { guestGuard, passwordChangeGuard, twoFactorGuard } from '@spacecraft/shared/data-access';

/** Lazy `/auth/*` routes. Confirm and reset stay reachable while signed in (links open from email). */
export const authRoutes: Route[] = [
  {
    path: '',
    providers: [provideIcons()],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'login' },
      {
        path: 'login',
        canActivate: [guestGuard],
        loadComponent: () => import('./login').then((m) => m.Login),
        title: 'Sign in · Spacecraft',
      },
      {
        path: 'two-factor',
        canActivate: [twoFactorGuard],
        loadComponent: () => import('./two-factor').then((m) => m.TwoFactor),
        title: 'Two-step verification · Spacecraft',
      },
      {
        path: 'register',
        canActivate: [guestGuard],
        loadComponent: () => import('./register').then((m) => m.Register),
        title: 'Create an account · Spacecraft',
      },
      {
        path: 'check-email',
        loadComponent: () => import('./check-email').then((m) => m.CheckEmail),
        title: 'Check your email · Spacecraft',
      },
      {
        path: 'confirm',
        loadComponent: () => import('./confirm-email').then((m) => m.ConfirmEmail),
        title: 'Confirm email · Spacecraft',
      },
      {
        path: 'forgot',
        loadComponent: () => import('./forgot-password').then((m) => m.ForgotPassword),
        title: 'Reset your password · Spacecraft',
      },
      {
        path: 'reset',
        loadComponent: () => import('./reset-password').then((m) => m.ResetPassword),
        title: 'Choose a new password · Spacecraft',
      },
      {
        path: 'change-password',
        canActivate: [passwordChangeGuard],
        loadComponent: () => import('./change-password').then((m) => m.ChangePassword),
        title: 'Change password · Spacecraft',
      },
    ],
  },
];
