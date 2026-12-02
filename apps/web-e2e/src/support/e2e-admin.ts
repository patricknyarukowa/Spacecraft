/** The admin seeded into the E2E database; values come from playwright.config.mts. */
export const E2E_ADMIN = {
  email: process.env['E2E_ADMIN_EMAIL'] ?? '',
  password: process.env['E2E_ADMIN_PASSWORD'] ?? '',
} as const;
