import { test as base, expect, type Page } from '@playwright/test';

interface Diagnostics {
  readonly consoleErrors: string[];
  readonly cspViolations: string[];
}

/**
 * Automatic fixture: collects console errors and CSP violations during every test and fails the test if any
 * occur. CSP violations are captured in the page via the `securitypolicyviolation` event.
 */
export const test = base.extend<{ diagnostics: Diagnostics }>({
  diagnostics: [
    async ({ page }, use) => {
      const diagnostics: Diagnostics = { consoleErrors: [], cspViolations: [] };

      page.on('console', (msg) => {
        if (msg.type() === 'error' && !isExpectedApiFailure(msg.text(), msg.location().url)) {
          diagnostics.consoleErrors.push(msg.text());
        }
      });
      page.on('pageerror', (err) => diagnostics.consoleErrors.push(err.message));
      await page.exposeFunction('__reportCsp', (v: string) => diagnostics.cspViolations.push(v));
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
          (window as unknown as { __reportCsp: (v: string) => void }).__reportCsp(
            `${e.violatedDirective} ${e.blockedURI}`,
          );
        });
      });

      await use(diagnostics);

      expect(diagnostics.cspViolations, 'CSP violations').toEqual([]);
      expect(diagnostics.consoleErrors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * Browsers log every non-2xx fetch as a console error. 4xx answers from the API are part of normal flows (wrong
 * password, silent refresh without a session) and are asserted by the tests themselves; 5xx still fails.
 */
function isExpectedApiFailure(text: string, url: string): boolean {
  return (
    /Failed to load resource: the server responded with a status of 4\d\d/.test(text) && url.includes('/api/')
  );
}

/** Navigates and waits until the Angular app has rendered its shell. */
export async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('banner')).toBeVisible();
}
