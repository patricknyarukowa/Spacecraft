import AxeBuilder from '@axe-core/playwright';
import { newAccount, signIn } from './support/accounts';
import { expect, open, test } from './support/fixtures';
import { png } from './support/test-files';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

test.describe('Phase 8 privacy', () => {
  test('the notice names who is responsible and how to complain', async ({ page }) => {
    await open(page, '/privacy');
    await expect(
      page.getByRole('heading', { name: 'Who is responsible for your information' }),
    ).toBeVisible();
    // Development runs with the configuration placeholders, which production refuses to start with.
    await expect(page.getByTestId('privacy-contacts')).toContainText('Information Officer');
    await expect(page.getByTestId('privacy-contacts')).toContainText('[Responsible party');
    await expect(page.getByRole('link', { name: 'how to lodge a complaint' })).toHaveAttribute(
      'href',
      'https://inforegulator.org.za/complaints/',
    );
    expect((await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations).toEqual([]);
  });

  test('withdrawing photo consent keeps the photos and asks again before the next upload', async ({
    page,
  }) => {
    const email = await newAccount(page);
    await signIn(page, email);
    await expect(page).toHaveURL(/\/app\/projects$/);
    // A new account acknowledged the current notice when it registered.
    await expect(page.getByRole('region', { name: "We've updated our privacy notice" })).toHaveCount(0);

    await page.locator('.page__header').getByRole('button', { name: 'New project' }).click();

    await page
      .getByRole('dialog', { name: 'New project' })
      .getByRole('button', { name: /Start from scratch/ })
      .click();
    const create = page.getByRole('dialog', { name: 'New project' });
    await create.getByLabel('Name').fill('Consent flat');
    await create.getByLabel('A single room').check();
    await create.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.locator('a.tile__link').first().click();
    const choose = () =>
      page
        .locator('input[type="file"]')
        .setInputFiles({ name: 'lounge.png', mimeType: 'image/png', buffer: png(320, 240) });
    await choose();
    await page
      .getByRole('dialog', { name: 'Before you add photos' })
      .getByRole('button', { name: 'I agree, add photos' })
      .click();
    await expect(page.getByRole('img', { name: 'Photo lounge.png' })).toBeVisible();
    const room = page.url();

    await open(page, '/app/account');
    await page.getByRole('button', { name: 'Withdraw photo consent…' }).click();
    await page
      .getByRole('dialog', { name: 'Withdraw photo consent?' })
      .getByRole('button', { name: 'Withdraw consent' })
      .click();
    await expect(page.getByText('Photo consent withdrawn.')).toBeVisible();
    await expect(page.getByText("You haven't agreed to the photo privacy notice.")).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations).toEqual([]);

    await open(page, new URL(room).pathname);
    await expect(page.getByRole('img', { name: 'Photo lounge.png' })).toBeVisible();
    await choose();
    const asked = page.getByRole('dialog', { name: 'Before you add photos' });
    await expect(asked).toBeVisible();
    await asked.getByRole('button', { name: 'Not now' }).click();
    await expect(page.getByRole('img', { name: /^Photo / })).toHaveCount(1);
  });
});
