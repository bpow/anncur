/**
 * Alice selects her annotations on the browse page and acts on them in bulk:
 * deletes and undoes it (ADR 0042), tags them and exports the tagged ones
 * (ADR 0043). Results are checked through the API with her own token.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { accessToken } from '../../api/src/test/e2e-auth.ts';
import { expectNoViolations, signInAsAlice } from './helpers.ts';

async function annotate(request: APIRequestContext, headers: Record<string, string>) {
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
  return { uri, ids };
}

test('alice deletes annotations in bulk and undoes it', async ({ page, request }) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const { uri, ids } = await annotate(request, headers);
  const status = async (id: string) =>
    (await request.get(`/annotations/${id}`, { headers })).status();

  await page.goto(`/browse?view=annotations&uri=${encodeURIComponent(uri)}`);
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

test('alice tags annotations and exports the tagged ones', async ({ page, request }) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const { uri, ids } = await annotate(request, headers);
  const tag = `e2e-${Date.now()}`;

  await page.goto(`/browse?view=annotations&uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  await page.getByLabel('Select all on this page').check();
  await page.getByLabel('Tags').fill(tag);
  await page.getByRole('button', { name: 'Add tags' }).click();
  await expect(page.getByRole('status')).toHaveText(/2 done/);

  await page.goto(`/browse?view=annotations&tag=${encodeURIComponent(tag)}`);
  await page.getByLabel('Select all on this page').check();
  await expect(page.getByText('2 annotations selected')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export TSV' }).click();
  const file = await (await download).path();
  const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
  expect(lines).toHaveLength(3);
  expect(lines[1]).toContain(tag);

  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});

test('alice finds annotations by part of a tag, ignoring case', async ({ page, request }) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const { uri, ids } = await annotate(request, headers);
  const tag = `Needs-Review-${Date.now()}`;
  const tagged = await request.post('/x/annotations/bulk-tags', {
    headers,
    data: { ids, add: [tag] },
  });
  expect(tagged.ok()).toBe(true);

  await page.goto(`/browse?view=annotations&uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  const field = page.getByRole('textbox', { name: 'Tag', exact: true });
  await field.fill('needs-review');
  const rows = page.getByRole('checkbox', { name: /^Select [0-9a-f-]{36}$/ });
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('No annotations match.')).toBeVisible();

  await page.getByRole('button', { name: 'Ignore case' }).click();
  await page.getByRole('button', { name: 'Match part of a tag' }).click();
  await expect(page.getByRole('button', { name: 'Ignore case' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(/tagIgnoreCase=true/);
  await expect(rows).toHaveCount(2);

  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});

test('alice keeps her selection across pages until the filters change', async ({
  page,
  request,
}) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const uri = `https://e2e.example/paged/${Date.now()}`;
  const made = await request.post('/x/annotations/bulk-create', {
    headers,
    data: {
      annotations: Array.from({ length: 21 }, (_, i) => ({
        '@context': 'http://www.w3.org/ns/anno.jsonld',
        type: 'Annotation',
        motivation: 'commenting',
        body: { type: 'TextualBody', value: `paged ${i}`, purpose: 'commenting' },
        target: { source: uri, selector: { type: 'TextQuoteSelector', exact: `paged ${i}` } },
      })),
    },
  });
  expect(made.status()).toBe(201);
  const { ids } = (await made.json()) as { ids: string[] };

  await page.goto(`/browse?view=annotations&uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  await page.getByLabel('Select all on this page').check();
  await expect(page.getByText('20 annotations selected')).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).first().click();
  const rows = page.getByRole('checkbox', { name: /^Select [0-9a-f-]{36}$/ });
  await expect(rows).toHaveCount(1);
  await page.getByLabel('Select all on this page').check();
  await expect(page.getByText('21 annotations selected')).toBeVisible();
  await page.getByRole('button', { name: 'Previous' }).first().click();
  await expect(rows).toHaveCount(20);
  await expect(page.getByText('21 annotations selected')).toBeVisible();

  await page.getByLabel('Text').fill('paged');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText(/annotations? selected/)).toHaveCount(0);

  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});

test('alice sees matching annotations grouped by document and opens one', async ({
  page,
  request,
}) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const { uri, ids } = await annotate(request, headers);

  await page.goto(`/browse?uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  const disclosure = page.getByRole('button', { name: uri });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('2 annotations', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^Select [0-9a-f-]{36}$/ })).toHaveCount(0);
  if (process.env['E2E_SCREENSHOTS']) {
    await page.screenshot({ path: `${process.env['E2E_SCREENSHOTS']}/grouped-closed.png` });
  }

  await disclosure.click();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await page.getByLabel('Select all 2 in this document').check();
  await expect(page.getByText('2 annotations selected')).toBeVisible();
  await expectNoViolations(page, 'the browse page grouped by document');
  if (process.env['E2E_SCREENSHOTS']) {
    await page.screenshot({
      path: `${process.env['E2E_SCREENSHOTS']}/grouped-open.png`,
      fullPage: true,
    });
  }

  await page.getByLabel('Group by document').uncheck();
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page).toHaveURL(/view=annotations/);
  await expect(page.getByRole('checkbox', { name: /^Select [0-9a-f-]{36}$/ })).toHaveCount(2);

  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});

test('alice sees how bob evaluated her annotation, and evaluates one of his', async ({
  page,
  request,
}) => {
  const headers = { authorization: `Bearer ${await accessToken('alice')}` };
  const asBob = { authorization: `Bearer ${await accessToken('bob')}` };
  const { uri, ids } = await annotate(request, headers);
  const [first] = ids as [string, string];
  const bob = (await (await request.get('/x/me', { headers: asBob })).json()) as { id: string };
  const shared = await request.post(`/x/annotations/${first}/acl`, {
    headers,
    data: { principal: bob.id, permission: 'read' },
  });
  expect(shared.status()).toBe(201);
  const evaluated = await request.put(`/x/annotations/${first}/evaluations/mine`, {
    headers: asBob,
    data: { verdict: 'disagree', comment: 'The table says otherwise.' },
  });
  expect(evaluated.status()).toBe(200);

  await page.goto(`/browse?view=annotations&uri=${encodeURIComponent(uri)}`);
  await signInAsAlice(page);
  await expect(page).toHaveURL(/\/browse/);
  // Only the evaluated annotation shows counts.
  await expect(page.getByText('0 agree, 1 disagree', { exact: true })).toHaveCount(1);
  await expectNoViolations(page, 'the browse page with an evaluated annotation');

  await page.goto(`/browse/${first}`);
  const who = page.getByRole('list', { name: 'Who evaluated', exact: true });
  await expect(who).toContainText('Bob Reviewer disagrees');
  await expect(who).toContainText('The table says otherwise.');
  await expect(who.getByRole('link', { name: 'Bob Reviewer', exact: true })).toHaveAttribute(
    'href',
    `/users/${bob.id}`,
  );
  await expectNoViolations(page, 'an annotation page with evaluations');

  // Her own annotation offers her no buttons; one of bob's, shared with her, does.
  await expect(page.getByRole('button', { name: 'Agree', exact: true })).toHaveCount(0);
  const theirs = await annotate(request, asBob);
  const [bobs] = theirs.ids as [string, string];
  const alice = (await (await request.get('/x/me', { headers })).json()) as { id: string };
  const granted = await request.post(`/x/annotations/${bobs}/acl`, {
    headers: asBob,
    data: { principal: alice.id, permission: 'read' },
  });
  expect(granted.status()).toBe(201);
  await page.goto(`/browse/${bobs}`);
  await page.getByRole('button', { name: 'Disagree', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Why you disagree (optional)', exact: true })
    .fill('Not what the figure shows.');
  await page.getByRole('button', { name: 'Save comment', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Disagree', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(who).toContainText('Alice Annotator disagrees');
  await expect(who).toContainText('Not what the figure shows.');
  await expectNoViolations(page, 'an annotation page after evaluating');
  // Pressing the verdict again withdraws it.
  await page.getByRole('button', { name: 'Disagree', exact: true }).click();
  await expect(page.getByText('Nobody has evaluated this annotation.')).toBeVisible();
  const listed = await request.get(`/x/annotations/${bobs}/evaluations`, { headers });
  expect(((await listed.json()) as { items: unknown[] }).items).toEqual([]);

  const theirsCleaned = await request.post('/x/annotations/bulk-delete', {
    headers: asBob,
    data: { ids: theirs.ids },
  });
  expect(theirsCleaned.ok()).toBe(true);
  const cleaned = await request.post('/x/annotations/bulk-delete', { headers, data: { ids } });
  expect(cleaned.ok()).toBe(true);
});
