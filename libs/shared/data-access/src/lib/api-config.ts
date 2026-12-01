import { InjectionToken, makeEnvironmentProviders, type EnvironmentProviders } from '@angular/core';

export interface ApiConfig {
  /**
   * Origin of the API. Empty string for the web app (same origin, ADR-011); an absolute HTTPS
   * origin for the Android app (for example `https://api.spacecraft.example`).
   */
  readonly baseUrl: string;
}

export const API_CONFIG = new InjectionToken<ApiConfig>('API_CONFIG');

export function provideApiConfig(config: ApiConfig): EnvironmentProviders {
  if (
    config.baseUrl !== '' &&
    !/^https:\/\/[^/]+$|^http:\/\/(10\.0\.2\.2|localhost)(:\d+)?$/.test(config.baseUrl)
  ) {
    // Plain HTTP is tolerated only for the Android emulator / local dev host (see network security config).
    throw new Error(`API baseUrl must be '' or an https origin without a path; got '${config.baseUrl}'.`);
  }
  return makeEnvironmentProviders([{ provide: API_CONFIG, useValue: config }]);
}

/** Joins the configured origin with an absolute API path. */
export function apiUrl(config: ApiConfig, path: `/${string}`): string {
  return `${config.baseUrl}${path}`;
}
