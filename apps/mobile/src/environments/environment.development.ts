/**
 * Development build. 10.0.2.2 is the Android emulator's alias for the host machine; plain HTTP is allowed
 * only for this host and only in debug builds (android/app/src/debug network security config).
 * For a browser preview (`nx serve mobile`), localhost works the same way.
 */
export const environment = {
  production: false,
  apiBaseUrl:
    globalThis.location?.hostname === 'localhost' ? 'http://localhost:5180' : 'http://10.0.2.2:5180',
  /** The web app, for pages that live only there (the privacy notice). Opened in the system browser. */
  webAppUrl: 'http://localhost:4200',
};
