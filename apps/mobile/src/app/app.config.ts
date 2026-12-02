import { provideHttpClient, withFetch, withInterceptors } from '@angular/common/http';
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { RouteReuseStrategy, provideRouter, withComponentInputBinding } from '@angular/router';
// Per-component entry points: the '@ionic/angular' barrel would pull every page's components into main.
import { IonicRouteStrategy } from '@ionic/angular/ionic-route-strategy';
import { provideIonicAngular } from '@ionic/angular/provide';
import { authInterceptors, provideApiConfig, provideMobileAuth } from '@spacecraft/shared/data-access';
import { environment } from '../environments/environment';
import { appRoutes } from './app.routes';
import { createSecureStorage } from './auth/secure-storage';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    // Material Design mode on Android; iOS mode is selected automatically when iOS ships.
    provideIonicAngular({ mode: 'md' }),
    provideRouter(appRoutes, withComponentInputBinding()),
    // Cross-origin to the API with bearer tokens only: no cookies, so no withCredentials (ADR-011).
    provideHttpClient(withFetch(), withInterceptors(authInterceptors)),
    provideApiConfig({ baseUrl: environment.apiBaseUrl }),
    // Refresh token in the Android Keystore; the access token stays in memory (PLAN 4.3).
    provideMobileAuth(createSecureStorage, {
      login: '/login',
      home: '/',
      changePassword: '/change-password',
    }),
  ],
};
