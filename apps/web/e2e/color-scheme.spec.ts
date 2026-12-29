/**
 * The colour scheme menu (ADR 0047): a stored choice applies before the first
 * paint, overrides the browser's scheme, and "Match the system" forgets it.
 */
import { expect, test, type Page } from '@playwright/test';
import { expectNoViolations, signInAsAlice } from './helpers';

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset['theme']);

test('the reader chooses a colour scheme over the browser’s', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('anncur-color-scheme', 'dark');
    }
  });
  // The landing page is rendered on the server: the choice applies before any script of the app.
  await page.goto('/', { waitUntil: 'commit' });
  await page.waitForFunction(() => document.body !== null);
  expect(await theme(page)).toBe('anncur-dark');
  await expectNoViolations(page, 'the landing page, dark over a light system');

  await page.goto('/me');
  await signInAsAlice(page);
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  const menu = page.getByRole('button', { name: 'Colour scheme', exact: true });
  await menu.click();
  await expect(page.getByRole('menuitemradio', { name: 'Dark', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.mouse.move(0, 400);
  await expectNoViolations(page, 'the colour scheme menu');

  await page.getByRole('menuitemradio', { name: 'Light', exact: true }).click();
  expect(await theme(page)).toBe('anncur-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await theme(page)).toBe('anncur-light');

  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Match the system', exact: true }).click();
  expect(await theme(page)).toBeUndefined();
  expect(await page.evaluate(() => localStorage.getItem('anncur-color-scheme'))).toBeNull();
});
