import { provideHttpClient, withFetch } from '@angular/common/http';
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { RouteReuseStrategy, provideRouter, withComponentInputBinding } from '@angular/router';
import { IonicRouteStrategy, provideIonicAngular } from '@ionic/angular';
import { provideApiConfig } from '@spacecraft/shared/data-access';
import { environment } from '../environments/environment';
import { appRoutes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    // Material Design mode on Android; iOS mode is selected automatically when iOS ships.
    provideIonicAngular({ mode: 'md' }),
    provideRouter(appRoutes, withComponentInputBinding()),
    // Cross-origin to the API with bearer tokens only: no cookies, so no withCredentials (ADR-011).
    provideHttpClient(withFetch()),
    provideApiConfig({ baseUrl: environment.apiBaseUrl }),
  ],
};
