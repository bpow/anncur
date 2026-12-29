/**
 * Signing in and accessibility checks shared by the management site's
 * end-to-end tests.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { embedded, passwordFor } from '../../api/src/test/e2e-auth.ts';

/** Fails on any WCAG 2.1 A/AA or best-practice rule axe reports (docs/accessibility.md). */
export async function expectNoViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(summary, `axe violations on ${label}`).toEqual([]);
}

/** Signs alice in from the provider's page the auth guard sent the browser to. */
export async function signInAsAlice(page: Page): Promise<void> {
  if (embedded) {
    // The site's own sign-in page (ADR 0028).
    await page.getByLabel('Email or user name').fill('alice');
    await page.getByLabel('Password').fill(passwordFor('alice'));
    await expectNoViolations(page, 'the sign-in page');
    await page.getByRole('button', { name: 'Sign in' }).click();
  } else {
    // Zitadel's form is server-rendered: a fill before hydration is wiped, so
    // fill again until Continue is enabled.
    const next = page.getByRole('button', { name: 'Continue' });
    for (const [field, value] of [
      [page.getByLabel('Loginname'), 'alice'],
      [page.getByLabel('Password', { exact: true }), 'alice'],
    ] as const) {
      await expect(async () => {
        await field.fill(value);
        await expect(next).toBeEnabled({ timeout: 1000 });
      }).toPass();
      await next.click();
    }
  }
}
