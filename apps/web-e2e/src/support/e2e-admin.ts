/**
 * The admin seeded into the E2E database; values come from playwright.config.mts. The setup project
 * (admin.setup.ts) replaces the seeded password with `newPassword` once per run, before any other spec runs.
 */
export const E2E_ADMIN = {
  email: process.env['E2E_ADMIN_EMAIL'] ?? '',
  password: process.env['E2E_ADMIN_PASSWORD'] ?? '',
  newPassword: process.env['E2E_ADMIN_NEW_PASSWORD'] ?? '',
} as const;
