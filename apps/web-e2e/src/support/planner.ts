import type { Page } from '@playwright/test';

type Panel = 'Search' | 'Build' | 'Furnish' | 'Finishes' | 'My items';

/** Opens a rail panel (ADR-127), leaving it open if it already is (pressing an open panel's button closes it). */
export async function openPanel(page: Page, name: Panel): Promise<void> {
  const button = page.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

/**
 * Opens what used to be a planner tab: Furniture is Furnish by category, Paint, Floor and Ceiling are in Finishes,
 * and Room is Build. On a phone the item sheet is closed first, as a user would.
 */
export async function openTool(
  page: Page,
  name: 'Furniture' | 'Paint' | 'Floor' | 'Ceiling' | 'Room',
): Promise<void> {
  const close = page.getByRole('button', { name: 'Close item properties' });
  if (await close.isVisible()) await close.click();
  if (name === 'Furniture') {
    await openPanel(page, 'Furnish');
    const categories = page.getByRole('button', { name: 'Categories', exact: true });
    if ((await categories.getAttribute('aria-pressed')) !== 'true') await categories.click();
  } else if (name === 'Room') {
    await openPanel(page, 'Build');
  } else {
    await openPanel(page, 'Finishes');
    await page.getByRole('tab', { name, exact: true }).click();
  }
}
