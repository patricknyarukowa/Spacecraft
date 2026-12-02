import AxeBuilder from '@axe-core/playwright';
import { expect, open, test } from './support/fixtures';

test.describe('Phase 1 foundations', () => {
  test('landing page renders without console errors or CSP violations', async ({ page }) => {
    await open(page, '/');

    await expect(page).toHaveTitle(/Spacecraft/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('See a space before you change it.');
    await expect(page.getByRole('img', { name: /living room modelled in 3D/ })).toBeVisible();
  });

  test('API health is wired end to end through the same origin', async ({ page }) => {
    await open(page, '/');

    await expect(page.getByRole('status')).toHaveText(/All systems normal/, { timeout: 15_000 });
  });

  test('documents carry a nonce-based CSP that matches the page', async ({ page }) => {
    const response = await page.goto('/');
    expect(response).not.toBeNull();
    const headers = response?.headers() ?? {};

    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("'unsafe-inline'");
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cache-control']).toContain('no-store');

    const scriptNonce = await page
      .locator('script[src*="main-"]')
      .evaluate((el) => (el as HTMLScriptElement).nonce);
    expect(scriptNonce).toBe(nonce);
  });

  test('deep links are served by the SPA fallback', async ({ page }) => {
    await open(page, '/privacy');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy notice');
  });

  test('the privacy notice lists every cookie and has no detectable WCAG 2.2 AA violations', async ({
    page,
  }) => {
    await open(page, '/privacy');
    for (const name of ['__Secure-sc_rt', '__Secure-sc_session', '__Host-sc_af', 'XSRF-TOKEN']) {
      await expect(page.locator('dt code', { hasText: name })).toBeVisible();
    }

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    const failures = results.violations.flatMap((v) =>
      v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? ''}`),
    );
    expect(failures).toEqual([]);
  });

  test('unknown pages show the not-found view', async ({ page }) => {
    await open(page, '/no/such/page');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText("This room doesn't exist.");
  });

  test('the skip link is the first tab stop and moves focus to main content @desktop-only', async ({
    page,
  }) => {
    await open(page, '/');

    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main')).toBeFocused();
  });

  test('has no detectable WCAG 2.2 AA violations', async ({ page }) => {
    await open(page, '/');
    await expect(page.getByRole('status')).toHaveText(/All systems normal/, { timeout: 15_000 });

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();

    // One line per failing node (rule, selector, axe's summary) so a failure is actionable from the CI log alone.
    const failures = results.violations.flatMap((v) =>
      v.nodes.map((n) => `${v.id} @ ${n.target.join(' ')}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? ''}`),
    );
    expect(failures).toEqual([]);
  });
});
