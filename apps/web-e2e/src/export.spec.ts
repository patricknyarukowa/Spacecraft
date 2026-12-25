import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from './support/fixtures';
import { openMenu, PNG_SIGNATURE, signedInUser } from './support/house';
import { showHouse } from './support/show-house';
import { scan } from './support/trace';

/** Exporting a project (PLAN section 27, ADR-168): real files from the real app. */
async function openExport(page: Page) {
  await openMenu(page, 'more');
  await page.getByRole('button', { name: 'Export project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export project' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function exported(page: Page, format: 'PDF' | 'Word' | 'Images') {
  const dialog = page.getByRole('dialog', { name: 'Export project' });
  await dialog.getByRole('radio', { name: format }).check();
  const download = page.waitForEvent('download', { timeout: 100_000 });
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const file = await download;
  const bytes = await readFile(await file.path());
  await test
    .info()
    .attach(file.suggestedFilename(), { body: bytes, contentType: 'application/octet-stream' });
  return { name: file.suggestedFilename(), bytes: new Uint8Array(bytes) };
}

test.describe('Export project', () => {
  test.describe.configure({ mode: 'default', timeout: 180_000 });

  test('a house is saved as a PDF, a Word document and images, without sending anything to the server', async ({
    page,
  }) => {
    const email = await signedInUser(page);
    const id = await showHouse(page, email);
    await page.goto(`/app/projects/${id}/house`);
    await expect(page.locator('sc-house-view-3d .stage')).toHaveAttribute('data-models', 'loaded', {
      timeout: 60_000,
    });

    const dialog = await openExport(page);
    await expect(dialog.getByRole('checkbox', { name: 'From the front' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Ground floor plan' })).toBeChecked();
    // Four rooms of eight are ticked, the emptiest aren't.
    await expect(dialog.getByRole('checkbox', { name: 'Living room' })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Landing' })).not.toBeChecked();
    await scan(page);

    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.method() !== 'GET') sent.push(`${r.method()} ${r.url()}`);
    });

    const pdf = await exported(page, 'PDF');
    expect(pdf.name).toMatch(/^rose-cottage-current-state\.pdf$/);
    expect(strFromU8(pdf.bytes.subarray(0, 5))).toBe('%PDF-');
    const text = strFromU8(pdf.bytes, true);
    // A cover, seven more pictures, three drawings on A3 and the list of rooms, doors and windows.
    expect(text.match(/\/Type \/Page\b(?!s)/g)?.length).toBeGreaterThanOrEqual(12);
    expect(text.match(/\/MediaBox \[0 0 1190\.\d+ 841\.\d+\]/g)).toHaveLength(3);
    await expect(dialog).toBeHidden();

    await openExport(page);
    const word = await exported(page, 'Word');
    expect(word.name).toMatch(/\.docx$/);
    const parts = unzipSync(word.bytes);
    const body = strFromU8(parts['word/document.xml']);
    for (const words of ['Rose Cottage', 'Outside', 'Living room', 'Doors and windows', 'Main bedroom']) {
      expect(body).toContain(words);
    }
    expect(Object.keys(parts).filter((p) => /^word\/media\/.*\.(jpg|png)$/.test(p))).toHaveLength(11);

    await openExport(page);
    const zip = await exported(page, 'Images');
    expect(zip.name).toBe('rose-cottage-current-state-images.zip');
    const images = unzipSync(zip.bytes);
    expect(Object.keys(images)).toHaveLength(11);
    expect(Object.keys(images)).toContain('01-from-the-front.png');
    for (const image of Object.values(images)) expect([...image.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    expect(sent.filter((s) => !s.includes('/auth/'))).toEqual([]);
  });

  test('one ticked picture is a PNG, and an export can be cancelled', async ({ page }) => {
    const email = await signedInUser(page);
    const id = await showHouse(page, email);
    await page.goto(`/app/projects/${id}/house`);
    const dialog = await openExport(page);
    const ticked = await dialog
      .locator('[data-export-part]:checked')
      .evaluateAll((boxes) => boxes.map((b) => b.getAttribute('data-export-part')));
    for (const part of ticked.filter((t) => t !== 'plan:0')) {
      await dialog.locator(`[data-export-part="${part}"]`).uncheck();
    }
    const png = await exported(page, 'Images');
    expect(png.name).toBe('rose-cottage-current-state-ground-floor-plan.png');
    expect([...png.bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);

    let downloads = 0;
    page.on('download', () => downloads++);
    const again = await openExport(page);
    await again.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(again.getByRole('button', { name: 'Exporting…' })).toBeDisabled();
    await again.getByRole('button', { name: 'Cancel' }).click();
    await expect(again).toBeHidden();
    await (await openExport(page)).getByRole('button', { name: 'Cancel' }).click();
    expect(downloads).toBe(0);
  });
});
