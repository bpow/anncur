/**
 * Suggestions on an HTML page (ADR 0032, 0033): the sidebar asks the guest
 * for the page's text, sends it to the configured model endpoint (answered
 * here by a Playwright route standing in for LM Studio or Ollama), shows
 * what came back as dashed highlights in the page, and saves a reviewed
 * suggestion as an ordinary annotation whose body names the model as its
 * creator. Nothing the model said reaches the page.
 */
import { createRequire } from 'node:module';
import { expect, test, type Frame, type Page } from '@playwright/test';
import {
  E2E_GROUP,
  HOST_ORIGIN,
  PAGE_PATH,
  SIDEBAR_ORIGIN,
  injectGuest,
  seedSession,
  stubApi,
  stubSidebarConfig,
  type StubApi,
} from './harness';

const PAGE_URL = `${HOST_ORIGIN}${PAGE_PATH}`;
const ENDPOINT = 'http://127.0.0.1:1234';
const PROFILE = 'https://anncur.example/profiles/evidence-excerpt/1';
const FIRST = 'Proposal A keeps the existing service running unchanged for another year.';
const SECOND = 'Proposal B builds a new client on an existing library and writes the server fresh.';
/** In the model's answer only: it must never be sent to the page. */
const SUMMARY = 'MODEL-SUMMARY-SECRET';

const evidenceExcerpt = {
  iri: PROFILE,
  title: 'Evidence excerpt',
  builtin: true,
  enabled: true,
  defaultPurpose: 'classifying',
  schema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    required: ['kind'],
    additionalProperties: false,
    properties: {
      kind: { type: 'string', enum: ['case', 'functional', 'other'] },
      summary: { type: 'string', maxLength: 2000 },
    },
  },
};

let page: Page;
let sidebar: Frame;
let api: StubApi;
let modelRequests: { model: string; document: string }[];

test.beforeEach(async ({ context }) => {
  await seedSession(context);
  api = await stubApi(context, PAGE_URL);
  // Routes added later take precedence: a deployment that lists one endpoint, and one profile.
  await stubSidebarConfig(context, {
    extractEndpoints: [{ label: 'LM Studio', url: ENDPOINT, models: ['test-model'] }],
  });
  await context.route(`${SIDEBAR_ORIGIN}/x/profiles`, (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify([evidenceExcerpt]) }),
  );
  modelRequests = [];
  const cors = {
    'access-control-allow-origin': SIDEBAR_ORIGIN,
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'POST',
  };
  await context.route(`${ENDPOINT}/v1/chat/completions`, async (route, request) => {
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = request.postDataJSON() as { model: string; messages: { content: string }[] };
    const user = body.messages[1]?.content ?? '';
    modelRequests.push({ model: body.model, document: user });
    const suggestions = [
      { quote: FIRST, value: { kind: 'other', summary: SUMMARY } },
      { quote: SECOND, value: { kind: 'functional' } },
      { quote: 'A passage the page does not have.', value: { kind: 'case' } },
    ];
    return route.fulfill({
      headers: cors,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({ suggestions }) } }],
      }),
    });
  });
  page = await context.newPage();
  await page.goto(PAGE_URL);
  sidebar = await injectGuest(page);
});

// axe-core as @axe-core/playwright ships it, run inside the sidebar's frame, which sits in the
// host page's closed shadow root.
const axePath = createRequire(
  createRequire(import.meta.url).resolve('@axe-core/playwright'),
).resolve('axe-core/axe.min.js');

async function axeViolations(frame: Frame): Promise<string[]> {
  await frame.addScriptTag({ path: axePath });
  const { violations, passes } = await frame.evaluate(async () => {
    type Result = { id: string }[];
    const { axe } = window as unknown as {
      axe: { run(o: object): Promise<{ violations: Result; passes: Result }> };
    };
    const results = await axe.run({
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
    });
    return { violations: results.violations.map((v) => v.id), passes: results.passes.length };
  });
  // Rules passed, so axe did look at the sidebar.
  expect(passes).toBeGreaterThan(10);
  return violations;
}

function suggestedTexts(): Promise<string[]> {
  return page.evaluate(() =>
    [...(CSS.highlights.get('anncur-suggestion') ?? [])].map((r) => (r as Range).toString()),
  );
}

test('suggestions from the model are posted for the group, highlighted, reviewed and saved with the model as creator', async () => {
  await sidebar.getByRole('button', { name: 'Suggest annotations…' }).click();
  await expect(
    sidebar.getByRole('region', { name: 'Suggested annotations' }).locator('form'),
  ).toContainText('is sent to 127.0.0.1:1234');
  await expect(
    sidebar.getByRole('region', { name: 'Suggested annotations' }).locator('form'),
  ).toContainText(`saved for ${E2E_GROUP.name}`);
  await sidebar.getByRole('checkbox', { name: 'Evidence excerpt' }).check();
  expect(await axeViolations(sidebar), 'axe violations with the suggestion form open').toEqual([]);
  await sidebar.getByRole('button', { name: 'Suggest', exact: true }).click();

  await expect(sidebar.getByRole('region', { name: 'Suggested annotations' })).toContainText(
    '2 suggestions saved for review below',
  );
  await expect(sidebar.getByRole('region', { name: 'Suggested annotations' })).toContainText(
    '1 set aside',
  );
  const posted = api.calls.find(
    (c) => c.method === 'POST' && c.url.pathname === '/x/suggestion-batches',
  );
  expect(posted?.body).toMatchObject({ group: E2E_GROUP.id });
  const cards = sidebar.locator('li[aria-label^="Suggestion: "]');
  await expect(cards).toHaveCount(2);
  // The model read the page's text, with its paragraphs.
  expect(modelRequests[0]?.model).toBe('test-model');
  expect(modelRequests[0]?.document).toMatch(/fallback\. ?\n\nProposal B: build on/);
  await expect.poll(suggestedTexts).toEqual([FIRST, SECOND]);

  await cards.first().getByRole('button', { name: 'Review and save' }).click();
  expect(await axeViolations(sidebar), 'axe violations reviewing a suggestion').toEqual([]);
  await cards.first().getByRole('button', { name: 'Save annotation' }).click();
  await expect(cards).toHaveCount(1);
  await expect.poll(suggestedTexts).toEqual([SECOND]);

  const accepted = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
  expect(accepted?.body).toMatchObject({
    items: [
      {
        id: '_:s1',
        annotation: {
          motivation: 'classifying',
          target: {
            source: PAGE_URL,
            selector: [
              { type: 'TextQuoteSelector', exact: FIRST },
              { type: 'TextPositionSelector' },
            ],
          },
          body: {
            type: 'StructuredBody',
            profile: PROFILE,
            value: { kind: 'other', summary: SUMMARY },
            purpose: 'classifying',
            creator: {
              type: 'Software',
              name: 'anncur-extract',
              nickname: 'test-model / prompt 3',
            },
          },
        },
      },
    ],
  });
  // The saved annotation is now highlighted as an annotation.
  await expect(
    sidebar
      .locator('article:is([aria-label^="Annotation by "], [aria-label^="Reply by "])')
      .filter({ hasText: SUMMARY }),
  ).toHaveCount(1);

  // Discarding the rest asks first, and can be called off.
  await sidebar.getByRole('button', { name: 'Discard all' }).click();
  const dialog = sidebar.getByRole('alertdialog', { name: 'Discard these suggestions?' });
  await expect(dialog).toContainText('1 suggestion still to review will be deleted');
  expect(await axeViolations(sidebar), 'axe violations asking to discard').toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cards).toHaveCount(1);

  await cards.first().getByRole('button', { name: 'Reject' }).click();
  await expect(cards).toHaveCount(0);
  await expect.poll(suggestedTexts).toEqual([]);
  // Nothing from the model's answer is in the page.
  expect(await page.content()).not.toContain(SUMMARY);
});
