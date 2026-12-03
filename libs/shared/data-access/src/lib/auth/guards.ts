import { InjectionToken, inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { AuthService } from './auth.service';

/** App-specific route paths the guards redirect to. */
export interface AuthRoutes {
  readonly login: string;
  readonly home: string;
  readonly changePassword: string;
}

export const AUTH_ROUTES = new InjectionToken<AuthRoutes>('AUTH_ROUTES', {
  factory: () => ({ login: '/auth/login', home: '/app', changePassword: '/auth/change-password' }),
});

/**
 * Accepts only same-app absolute paths, so `returnUrl` can never send the user to another site
 * (`//evil.example`, `https://…`, `/\evil.example`, `javascript:`).
 */
export function safeReturnUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return fallback;
  }
  return value;
}

// Every inject() happens before the first await: after it, the guard is no longer in an injection context.

/** Signed-in users only; others go to sign-in with a return URL. */
export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const routes = inject(AUTH_ROUTES);
  await auth.restore();
  return (
    auth.isAuthenticated() || router.createUrlTree([routes.login], { queryParams: { returnUrl: state.url } })
  );
};

/** Sign-in and registration pages: signed-in users skip straight to the app. */
export const guestGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const home = inject(Router).parseUrl(inject(AUTH_ROUTES).home);
  await auth.restore();
  return !auth.isAuthenticated() || home;
};

/** Cosmetic only: the server enforces the Admin policy on every admin endpoint. */
export const adminGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const routes = inject(AUTH_ROUTES);
  await auth.restore();
  if (!auth.isAuthenticated()) {
    return router.createUrlTree([routes.login], { queryParams: { returnUrl: state.url } });
  }
  return auth.isAdmin() || router.parseUrl(routes.home);
};

/** The second sign-in step needs the challenge from the password step. */
export const twoFactorGuard: CanActivateFn = () => {
  const auth = inject(AuthService);
  return auth.twoFactorPending() || inject(Router).parseUrl(inject(AUTH_ROUTES).login);
};

/** The change-password page needs either a forced-change challenge or a full session. */
export const passwordChangeGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const login = inject(Router).parseUrl(inject(AUTH_ROUTES).login);
  await auth.restore();
  return auth.passwordChangePending() || auth.isAuthenticated() || login;
};
