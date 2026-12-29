/**
 * A page with more annotations than one search returns: the older ones load
 * in the background, their highlights appear, and the list draws a card
 * when it comes near or its highlight is clicked (ADR 0057).
 */
import { expect, test, type Frame, type Page } from '@playwright/test';
import {
  API_ORIGIN,
  HOST_ORIGIN,
  PAGE_PATH,
  PUBLIC_QUOTE,
  SIDEBAR_ORIGIN,
  highlightCentre,
  highlightedTexts,
  injectGuest,
  seedSession,
  stubApi,
} from './harness';

const PAGE_URL = `${HOST_ORIGIN}${PAGE_PATH}`;
const COUNT = 450;
const uuid = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

/** Newest first; only number 1, the oldest, is on a passage. */
const rows = Array.from({ length: COUNT }, (_, i) => {
  const n = COUNT - i;
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld',
    id: `${API_ORIGIN}/annotations/${uuid(n)}`,
    type: 'Annotation',
    created: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(),
    permissions: ['read'],
    motivation: 'commenting',
    body: [
      { type: 'TextualBody', value: `Note ${n}.${'\n\nMore.'.repeat(5)}`, purpose: 'commenting' },
    ],
    target:
      n === 1
        ? { source: PAGE_URL, selector: [{ type: 'TextQuoteSelector', exact: PUBLIC_QUOTE }] }
        : PAGE_URL,
  };
});

let page: Page;
let sidebar: Frame;

test.beforeEach(async ({ context }) => {
  await seedSession(context);
  await stubApi(context, PAGE_URL);
  await context.route(
    (url) => url.origin === SIDEBAR_ORIGIN && url.pathname === '/x/search',
    (route, request) => {
      const query = new URL(request.url()).searchParams;
      const from = Number(query.get('after') ?? 0);
      const to = from + Number(query.get('limit'));
      return route.fulfill({
        json: {
          total: COUNT,
          items: rows.slice(from, to),
          position: '1',
          ...(to < COUNT ? { next: String(to) } : {}),
        },
      });
    },
  );
  // Left open: the stub's own ends at once, and the document would be loaded again.
  await context.route(
    (url) => url.origin === SIDEBAR_ORIGIN && url.pathname === '/x/events',
    () => undefined,
  );
  page = await context.newPage();
  await page.goto(PAGE_URL);
  sidebar = await injectGuest(page);
  await expect(sidebar.getByText('Note 450.')).toBeVisible();
  // The oldest is in the list once everything has loaded.
  await expect(sidebar.locator(`[id="annotation-${uuid(1)}"]`)).toHaveCount(1);
});

test('cards are drawn as they come near', async () => {
  const oldest = sidebar.locator(`[id="annotation-${uuid(1)}"]`);
  await expect(oldest).toHaveCount(1);
  await expect(sidebar.getByText('Note 1.', { exact: true })).toHaveCount(0);
  await oldest.evaluate((el) => el.scrollIntoView());
  await expect(sidebar.getByText('Note 1.', { exact: true })).toBeVisible();
  expect(await sidebar.locator('article').count()).toBeLessThan(COUNT);
  // Firefox puts all rows of a grid past the 10,000th in the same place.
  await expect(sidebar.getByRole('region', { name: 'Annotations', exact: true })).toHaveCSS(
    'display',
    'flex',
  );
});

test('a highlight of an annotation far down the list leads to its card', async () => {
  await expect.poll(() => highlightedTexts(page)).toEqual([PUBLIC_QUOTE]);
  const at = await highlightCentre(page);
  await page.mouse.click(at.x, at.y);
  await expect(sidebar.getByText('Note 1.', { exact: true })).toBeInViewport();
  await expect(sidebar.locator(`article[id="annotation-${uuid(1)}"]`)).toBeFocused();
});

for (const anchoring of ['auto', 'none']) {
  test(`its card is still in view once those around it are drawn, scroll anchoring ${anchoring}`, async () => {
    await sidebar.addStyleTag({ content: `html { overflow-anchor: ${anchoring}; }` });
    const card = sidebar.locator(`[id="annotation-${uuid(1)}"]`);
    await expect.poll(() => highlightedTexts(page)).toEqual([PUBLIC_QUOTE]);
    const at = await highlightCentre(page);
    // The second time its card has been drawn already, but not those on the way.
    for (let i = 0; i < 2; i++) {
      await sidebar.evaluate(() => window.scrollTo(0, 0));
      await page.mouse.click(at.x, at.y);
      await expect(card).toBeInViewport();
      // The cards above, within the margin, are drawn after the jump.
      await page.waitForTimeout(500);
      await expect(card).toBeInViewport();
    }
  });
}
