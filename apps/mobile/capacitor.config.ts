import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor configuration (Android only for now; platform code stays isolated for a later iOS build).
 * appId is provisional and must be finalised before the first Play Store upload (Phase 8): it cannot change after.
 */
const config: CapacitorConfig = {
  appId: 'dev.spacecraft.app',
  appName: 'Spacecraft',
  webDir: '../../dist/apps/mobile/browser',
  server: {
    // Serve the bundle from https://localhost inside the WebView (matches the API's CORS allow-list).
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
  plugins: {
    SplashScreen: { launchAutoHide: true, backgroundColor: '#faf8f5' },
  },
};

export default config;
