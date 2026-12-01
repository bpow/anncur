/**
 * Alice signs in through the compose Zitadel, creates a group and adds
 * bob from the membership editor; the result is checked through the API
 * with alice's own token. Bob is signed in once beforehand, without a
 * browser, so that he exists as a user to add.
 */
import { expect, test } from '@playwright/test';
import { accessToken } from '../../api/src/test/e2e-auth.ts';
import { expectNoViolations, signInAsAlice } from './helpers.ts';

test('the landing and sign-in pages have no axe violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Anncur' })).toBeVisible();
  await expectNoViolations(page, 'the landing page');
});

test('alice creates a group and adds bob', async ({ page, request }) => {
  const bobToken = await accessToken('bob');
  const bobMe = await request.get('/x/me', { headers: { authorization: `Bearer ${bobToken}` } });
  expect(bobMe.ok()).toBe(true);
  const bobId = ((await bobMe.json()) as { id: string }).id;

  // The groups page needs a user: the guard sends alice to the provider.
  await page.goto('/groups');
  await signInAsAlice(page);
  await expect(page).toHaveURL(/\/groups$/);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expectNoViolations(page, 'the groups page');

  const name = `E2E group ${Date.now()}`;
  const form = page.locator('form', { has: page.getByRole('button', { name: 'Create' }) });
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Description').fill('Created by the management site test');
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/groups\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  const groupId = page.url().split('/').pop() as string;

  await page.getByLabel('Add member').fill('bob');
  await page
    .getByRole('listbox', { name: 'Add member: matches' })
    .getByRole('option', { name: 'Bob Reviewer' })
    .click();
  await expect(page.getByRole('row', { name: /Bob Reviewer/ })).toBeVisible();

  const aliceToken = await accessToken('alice');
  const headers = { authorization: `Bearer ${aliceToken}` };
  const members = await request.get(`/x/groups/${groupId}/members`, { headers });
  expect(members.ok()).toBe(true);
  const roles = ((await members.json()) as { user: { id: string }; role: string }[]).map((m) => [
    m.user.id,
    m.role,
  ]);
  expect(roles).toContainEqual([bobId, 'member']);

  // Leave the development database as it was.
  const deleted = await request.delete(`/x/groups/${groupId}`, { headers });
  expect(deleted.status()).toBe(204);
});
