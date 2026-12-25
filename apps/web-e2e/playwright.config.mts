import { defineConfig, devices } from '@playwright/test';
import { nxE2EPreset } from '@nx/playwright/preset';
import { workspaceRoot } from '@nx/devkit';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const isCI = !!process.env['CI'];

/**
 * E2E runs production-like: the API serves the *built* web app from the same origin (ADR-011), so CSP nonces,
 * security headers and the SPA fallback are exercised exactly as in production. HTTPS is required because the
 * CSP includes upgrade-insecure-requests; the local dev certificate is self-signed, hence ignoreHTTPSErrors.
 *
 * The API runs on its own port (7190) and database (SpacecraftE2E, reset on every local run by start-api.mjs), so
 * a running dev API and the developer's data are never touched.
 *
 * Prerequisites: Docker services running (./scripts/dev-up.ps1 -ServicesOnly: SQL Server and Mailpit) or, in CI,
 * SQL Server and Mailpit containers plus ConnectionStrings__Default / Jwt__SigningKey / Storage__MediaSigningKey / TwoFactor__EncryptionKey environment variables.
 */
const baseURL = process.env['BASE_URL'] ?? 'https://localhost:7190';

// Throwaway credentials for the admin seeded into the empty E2E database (reset every run; the first sign-in must
// change the password). Exposed to specs through the environment, which Playwright workers share with this config.
process.env['E2E_ADMIN_EMAIL'] ??= 'e2e-admin@spacecraft.test';
process.env['E2E_ADMIN_PASSWORD'] ??= 'e2e temporary admin passphrase';
// What admin.setup.ts changes it to; random per run so the real breached-password check never rejects it.
process.env['E2E_ADMIN_NEW_PASSWORD'] ??= `e2e admin ${randomUUID()} passphrase`;

/** Specs that draw with WebGL (the planner, compare view, the room's 3D preview, rooms from photos and the house). */
const WEBGL_SPECS = /(planner|designs|modelling|photos|start|house|outdoor|export)\.spec\.ts$/;

export default defineConfig({
  ...nxE2EPreset(import.meta.dirname, { testDir: './src' }),
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  // CI has two cores and no GPU: building a house and garden in 3D blocks the page for longer than the default 5 s.
  expect: { timeout: isCI ? 30_000 : 5_000 },
  use: {
    baseURL,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node apps/web-e2e/scripts/start-api.mjs',
    url: `${baseURL}/health/live`,
    ignoreHTTPSErrors: true,
    // Never reuse: each run needs the freshly reset database.
    reuseExistingServer: false,
    timeout: 180_000,
    cwd: workspaceRoot,
    env: {
      ASPNETCORE_ENVIRONMENT: 'Development',
      ASPNETCORE_URLS: baseURL,
      App__PublicBaseUrl: baseURL,
      Spa__Enabled: 'true',
      Spa__RootPath: join(workspaceRoot, 'dist/apps/web/browser'),
      Seed__Admin__Email: process.env['E2E_ADMIN_EMAIL'],
      Seed__Admin__Password: process.env['E2E_ADMIN_PASSWORD'],
      Seed__Admin__DisplayName: 'E2E Admin',
      // Separate from the developer's uploads; relative to server/src/Spacecraft.Api.
      Storage__LocalRoot: '../../../.data/storage-e2e',
      // Many registrations and sign-ins from one IP; rate limiting itself is covered by integration tests.
      RateLimits__RegisterPerHourPerIp: '10000',
      RateLimits__LoginPerMinutePerIp: '10000',
      RateLimits__LoginPerMinutePerEmail: '10000',
      RateLimits__EmailActionsPerHourPerIp: '10000',
      RateLimits__EmailActionsPerHourPerEmail: '10000',
      RateLimits__AnonymousAuthPerMinutePerIp: '10000',
      RateLimits__AdminPasswordActionsPerHourPerAdmin: '10000',
      RateLimits__UploadsPerMinutePerUser: '10000',
      // Rooms from photos with the deterministic fake vision (no model files needed); the real model is checked
      // with scripts/test-vision.ps1.
      Reconstruction__Enabled: 'true',
      Reconstruction__Vision: 'Fake',
      Reconstruction__PollSeconds: '1',
    },
  },
  projects: [
    // The seeded admin's one-time password change, before anything that signs in as the admin.
    { name: 'setup', testMatch: /.*\.setup\.ts$/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: WEBGL_SPECS,
      dependencies: ['setup'],
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'] },
      testIgnore: WEBGL_SPECS,
      grepInvert: /@desktop-only/,
      dependencies: ['setup'],
    },
    // One WebGL page at a time per browser: software rendering (no GPU in CI) starves the browser when several
    // 3D pages draw at once, until timers and even sign-ins stall (ADR-102).
    {
      name: 'desktop-3d',
      use: { ...devices['Desktop Chrome'] },
      testMatch: WEBGL_SPECS,
      workers: 1,
      dependencies: ['setup'],
    },
    {
      name: 'mobile-3d',
      use: { ...devices['Pixel 7'] },
      testMatch: WEBGL_SPECS,
      workers: 1,
      grepInvert: /@desktop-only/,
      dependencies: ['setup'],
    },
  ],
});
