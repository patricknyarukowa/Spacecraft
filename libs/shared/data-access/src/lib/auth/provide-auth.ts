import { makeEnvironmentProviders, type EnvironmentProviders, type Provider } from '@angular/core';
import { AUTH_ROUTES, type AuthRoutes } from './guards';
import {
  MobileTokenStore,
  SECURE_STORAGE,
  TokenStore,
  WebTokenStore,
  type SecureStorage,
} from './token-store';

/** Web: refresh token in an HttpOnly cookie, refreshes serialised across tabs. */
export function provideWebAuth(routes?: AuthRoutes): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: TokenStore, useClass: WebTokenStore },
    ...routeProviders(routes),
  ]);
}

/** Mobile: refresh token in Keystore-backed secure storage supplied by the app. */
export function provideMobileAuth(storage: () => SecureStorage, routes?: AuthRoutes): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: SECURE_STORAGE, useFactory: storage },
    { provide: TokenStore, useClass: MobileTokenStore },
    ...routeProviders(routes),
  ]);
}

function routeProviders(routes: AuthRoutes | undefined): Provider[] {
  return routes ? [{ provide: AUTH_ROUTES, useValue: routes }] : [];
}
