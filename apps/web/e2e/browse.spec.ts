/**
 * Alice selects her annotations on the browse page, deletes them in bulk
 * and undoes it (ADR 0042); the result is checked through the API with her
 * own token.
 */
import { expect, test } from '@playwright/test';
import { accessToken } from '../../api/src/test/e2e-auth.ts';
import { expectNoViolations, signInAsAlice } from './helpers.ts';

test('alice deletes annotations in bulk and undoes it', async ({ page, request }) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const uri = `https://e2e.example/bulk/${Date.now()}`;
  const ids: string[] = [];
  for (const text of ['first', 'second']) {
    const made = await request.post('/annotations/', {
      headers: { ...headers, 'content-type': 'application/ld+json' },
      data: {
        '@context': 'http://www.w3.org/ns/anno.jsonld',
        type: 'Annotation',
        motivation: 'commenting',
        body: { type: 'TextualBody', value: text, purpose: 'commenting' },
        target: { source: uri, selector: { type: 'TextQuoteSelector', exact: text } },
      },
    });
    expect(made.status()).toBe(201);
    ids.push(((await made.json()) as { id: string }).id.split('/').pop() as string);
  }
  const status = async (id: string) =>
    (await request.get(`/annotations/${id}`, { headers })).status();

  await page.goto(`/browse?uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  await expect(page).toHaveURL(/\/browse/);
  await page.getByLabel('Select all on this page').check();
  await expect(page.getByText('2 annotations selected')).toBeVisible();
  await expectNoViolations(page, 'the browse page with a selection');

  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('status')).toHaveText(/2 done/);
  await expect(page.getByText('No annotations match.')).toBeVisible();
  for (const id of ids) expect(await status(id)).toBe(410);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('status')).toHaveText(/2 done/);
  await expect(page.getByLabel(`Select ${ids[0]}`)).toBeVisible();
  for (const id of ids) expect(await status(id)).toBe(200);

  // Leave the development database as it was.
  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});
