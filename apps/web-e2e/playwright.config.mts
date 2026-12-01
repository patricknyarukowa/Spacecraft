import { defineConfig, devices } from '@playwright/test';
import { nxE2EPreset } from '@nx/playwright/preset';
import { workspaceRoot } from '@nx/devkit';
import { join } from 'node:path';

const isCI = !!process.env['CI'];

/**
 * E2E runs production-like: the API serves the *built* web app from the same origin (ADR-011), so CSP nonces,
 * security headers and the SPA fallback are exercised exactly as in production. HTTPS is required because the
 * CSP includes upgrade-insecure-requests; the local dev certificate is self-signed, hence ignoreHTTPSErrors.
 *
 * Prerequisites: Docker services running (./scripts/dev-up.ps1 -ServicesOnly) or, in CI, a SQL Server service
 * container plus ConnectionStrings__Default / Jwt__SigningKey environment variables.
 */
const baseURL = process.env['BASE_URL'] ?? 'https://localhost:7180';

export default defineConfig({
  ...nxE2EPreset(import.meta.dirname, { testDir: './src' }),
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  use: {
    baseURL,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command:
      'dotnet run --project server/src/Spacecraft.Api --launch-profile https --no-launch-profile-arguments',
    url: `${baseURL}/health/live`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: !isCI,
    timeout: 180_000,
    cwd: workspaceRoot,
    env: {
      ASPNETCORE_ENVIRONMENT: 'Development',
      Spa__Enabled: 'true',
      Spa__RootPath: join(workspaceRoot, 'dist/apps/web/browser'),
    },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grepInvert: /@desktop-only/ },
  ],
});
