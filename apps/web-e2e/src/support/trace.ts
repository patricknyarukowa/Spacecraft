import type { Page } from '@playwright/test';
import { expectNoAxeViolations } from './axe';
import { expect, test } from './fixtures';
import { png } from './test-files';

/** Axe on the page as it stands, and on the phone projects a 360 px wide screen with nothing sideways. */
export async function scan(page: Page): Promise<void> {
  await expectNoAxeViolations(page);
  if (test.info().project.name.startsWith('mobile')) {
    const before = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 780 });
    const measure = () =>
      page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        // The deepest elements reaching past the right edge, to say what sticks out when something does.
        const wide = [...document.querySelectorAll('body *')]
          // An svg's own shapes are clipped to it and never widen the page: only the svg itself counts.
          .filter((e) => !e.parentElement?.closest('svg'))
          .filter((e) => e.getBoundingClientRect().right > width + 0.5)
          .filter((e) => ![...e.children].some((c) => c.getBoundingClientRect().right > width + 0.5))
          .slice(0, 5)
          .map(
            (e) =>
              `${e.tagName.toLowerCase()}.${[...e.classList].join('.')} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 40)}"`,
          );
        // Text can run out of a box that fits.
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let n = walker.nextNode(); n && wide.length < 8; n = walker.nextNode()) {
          // Shapes in an svg are clipped to it, and screen-reader-only text to its 1 px box.
          if (!n.textContent?.trim() || n.parentElement?.closest('svg, .sc-visually-hidden')) continue;
          range.selectNodeContents(n);
          if (range.getBoundingClientRect().right > width + 0.5)
            wide.push(
              `text in ${n.parentElement?.tagName.toLowerCase()}.${[...(n.parentElement?.classList ?? [])].join('.')} "${n.textContent.trim().slice(0, 40)}"`,
            );
        }
        return { overflow: document.documentElement.scrollWidth - width, wide };
      });
    // Views re-lay themselves when resized (after a frame or two), so give the page a moment to settle.
    let last = await measure();
    await expect
      .poll(async () => (last = await measure()).overflow, {
        message: `Past the right edge: ${JSON.stringify(last)}`,
        timeout: 3000,
      })
      .toBeLessThanOrEqual(0);
    if (before) await page.setViewportSize(before);
  }
}

/**
 * Clicks a point of the plan given in image pixels (the plan is shown whole and unturned). On the phone projects it
 * taps instead, which goes through the magnifier: the corner is placed where the finger lifts.
 */
export async function clickPlan(
  page: Page,
  x: number,
  y: number,
  size: { w: number; h: number },
): Promise<void> {
  const box = await page.locator('sc-plan-tracer svg').boundingBox();
  if (!box) throw new Error('No plan on screen');
  const s = Math.min(box.width / size.w, box.height / size.h);
  const left = box.x + (box.width - size.w * s) / 2;
  const top = box.y + (box.height - size.h * s) / 2;
  if (test.info().project.name.startsWith('mobile')) {
    await page.touchscreen.tap(left + x * s, top + y * s);
  } else {
    await page.mouse.click(left + x * s, top + y * s);
  }
}

/**
 * From the dashboard, traces a blank 10 m x 8 m plan (1 px = 1 cm) into a house of two rooms sharing a wall: Lounge
 * (4 m x 3 m, west) and Kitchen (3 m x 3 m, east), and creates them. Ends on the project page. The plan's corner
 * is the house's 0,0: the lounge runs from 1 m to 5 m east and 1 m to 4 m south of it, the kitchen from 5 m to 8 m.
 */
export async function traceTwoRoomHouse(
  page: Page,
  name: string,
  ground: 'flat' | 'sloped' = 'flat',
): Promise<void> {
  await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();
  await page
    .getByRole('dialog', { name: 'New project' })
    .getByRole('button', { name: /Trace a floor plan/ })
    .click();
  const dialog = page.getByRole('dialog', { name: 'New house from a floor plan' });
  await dialog.getByLabel('Name').fill(name);
  if (ground === 'sloped') await dialog.getByTestId('ground-sloped').check();
  await dialog.getByRole('button', { name: 'Next: upload the plan' }).click();
  await expect(page).toHaveURL(/\/plans\/new$/);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: png(1000, 800) });
  await page
    .getByRole('dialog', { name: 'Before you add a floor plan' })
    .getByRole('button', { name: 'I agree, add the plan' })
    .click();
  await expect(page).toHaveURL(/\/plans\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  const scaleLength = page.getByLabel('Length of the line');
  await scaleLength.fill('4 m');
  await scaleLength.press('Enter');
  await page.getByRole('button', { name: 'Scale is right: trace rooms' }).click();

  const size = { w: 1000, h: 800 };
  await clickPlan(page, 100, 100, size);
  await clickPlan(page, 500, 102, size);
  await clickPlan(page, 500, 400, size);
  await clickPlan(page, 100, 400, size);
  await clickPlan(page, 101, 101, size);
  await expect(page.getByText(/4\.00 m × 3\.00 m, 4 walls/)).toBeVisible();
  // Pressing the button changes the panel beside the plan; the plan itself must not move under the next click.
  const planBox = async () => page.locator('sc-plan-tracer svg').boundingBox();
  const height = (await planBox())?.height;
  await page.getByRole('button', { name: 'Trace a room' }).click();
  await expect(page.getByRole('button', { name: 'Trace a room' })).toHaveCount(0);
  expect((await planBox())?.height).toBe(height);
  await clickPlan(page, 503, 98, size);
  await clickPlan(page, 800, 100, size);
  await clickPlan(page, 800, 400, size);
  await clickPlan(page, 497, 403, size);
  await clickPlan(page, 501, 101, size);
  await expect(page.getByText(/3\.00 m × 3\.00 m, 4 walls/)).toBeVisible();

  const names = page.getByRole('combobox', { name: 'Name' });
  await names.nth(0).fill('Lounge');
  await names.nth(0).press('Tab');
  await names.nth(1).fill('Kitchen');
  await names.nth(1).press('Tab');
  await page.getByRole('button', { name: 'Create 2 rooms' }).click();
  await expect(page.getByText('2 rooms were created from the plan.')).toBeVisible({ timeout: 15_000 });
}
