import type { Annotation, SuggestionBatch } from '@anncur/api-client';
import {
  caseFamilyProfile,
  individualProfile,
  pageFragmentSelector,
  type Selector,
} from '@anncur/model';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { TooltipProvider } from 'reka-ui';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { forgetCurrentUser } from '../current-user';
import { GUEST_KEY } from '../guest';
import { createFakeGuest, type FakeGuest } from '../guest/fake';
import { useAnnotationsStore } from '../stores/annotations';
import { useProfilesStore } from '../stores/profiles';
import { installFakeApi, json, problem, type FakeApi } from '../test/fake-api';
import AnnotationList from './AnnotationList.vue';
import BatchReview from './BatchReview.vue';

const PAGE = 'https://example.org/article';
const BASE = 'https://annotations.test/annotations/';
const GROUP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BATCH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const made = (n: number) => `${BASE}${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const quote = (exact: string) => ({ type: 'TextQuoteSelector', exact });

function batchOf(statuses: Record<string, string> = {}): SuggestionBatch {
  const items = [
    {
      id: '_:i1',
      selector: quote('II-1, a boy of 12'),
      body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: 'II-1' } },
    },
    {
      id: '_:f1',
      selector: quote('His parents are cousins.'),
      body: {
        type: 'StructuredBody',
        profile: caseFamilyProfile.iri,
        value: { individuals: ['_:i1'], familyInfo: 'Parents are cousins.' },
      },
    },
  ].map((i) => ({ ...i, status: statuses[i.id] ?? 'pending' }));
  const pending = items.filter((i) => i.status === 'pending').length;
  return {
    id: BATCH,
    group: GROUP,
    groupName: 'Curators',
    document: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    engine: { name: 'anncur-extract', version: '0.3.0', nickname: 'qwen / prompt 3' },
    creator: GROUP,
    created: '2026-11-15T10:00:00Z',
    counts: { pending, accepted: items.length - pending, rejected: 0 },
    items,
  } as SuggestionBatch;
}

let api: FakeApi;
let guest: FakeGuest;
let batch: SuggestionBatch;
let failedShares: Set<string>;
let failedReads: Set<string>;
let olderPage: (() => Response | Promise<Response>) | undefined;

beforeEach(async () => {
  setActivePinia(createPinia());
  forgetCurrentUser();
  batch = batchOf();
  failedShares = new Set();
  failedReads = new Set();
  olderPage = undefined;
  let next = 1;
  api = installFakeApi(({ method, url, body }) => {
    const path = url.pathname;
    if (path === '/x/profiles') {
      return json(
        [individualProfile, caseFamilyProfile].map((p) => ({ ...p, builtin: true, enabled: true })),
      );
    }
    if (path === '/x/me') return json({ iri: 'https://annotations.test/x/users/7' });
    if (path === '/x/search') {
      if (url.searchParams.has('after')) return olderPage?.();
      return json({ total: 0, items: [], ...(olderPage ? { next: 'older' } : {}) });
    }
    if (path === '/x/suggestion-batches' && method === 'GET') {
      const listed = batch.counts.pending ? [batch] : [];
      return json({ total: listed.length, items: listed });
    }
    if (path === `/x/suggestion-batches/${BATCH}` && method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    if (path === `/x/suggestion-batches/${BATCH}`) return json(batch);
    if (path === `/x/suggestion-batches/${BATCH}/accept`) {
      const items = (body as { items: { id: string; existing?: string }[] }).items;
      const decided = items.map((i) => ({
        id: i.id,
        annotation: i.existing ?? made(next++),
      }));
      batch = batchOf(Object.fromEntries(items.map((i) => [i.id, 'accepted'])));
      return json({ items: decided });
    }
    if (path === `/x/suggestion-batches/${BATCH}/reject`) {
      batch = batchOf({ '_:i1': 'rejected', '_:f1': 'rejected' });
      return json(batch);
    }
    if (path.startsWith('/annotations/') && method === 'GET') {
      const id = `${BASE}${path.split('/').pop()}`;
      if (failedReads.has(id)) return problem(503, 'Could not load saved annotation');
      return json({ id, type: 'Annotation', target: { source: PAGE } });
    }
    if (path.endsWith('/acl') && method === 'PUT') {
      const iri = `${BASE}${path.split('/').at(-2)}`;
      return failedShares.has(iri) ? problem(503, 'Sharing failed') : json([]);
    }
    return undefined;
  });
  await useProfilesStore().load();
  // As the app does for the guest's pages: saved annotations are listed under a page shown.
  await useAnnotationsStore().load([PAGE]);
  guest = createFakeGuest({ document: { uri: PAGE, links: [] } });
});

const mountReview = () =>
  mount(() => h(TooltipProvider, () => h(BatchReview)), {
    global: { provide: { [GUEST_KEY as symbol]: guest } },
  });

describe('BatchReview', () => {
  // The editor loads when first shown; loaded ahead, it appears within a flush.
  beforeAll(() => import('./AnnotationEditor.vue'));

  it("shows a group's pending batch on the page, a fact under its individual", async () => {
    const wrapper = mountReview();
    await flushPromises();
    expect(api.calls.find((c) => c.url.pathname === '/x/suggestion-batches')?.url.search).toContain(
      `uri=${encodeURIComponent(PAGE)}`,
    );
    const section = wrapper.find('section[aria-label^="Suggestions from"]');
    expect(section.text()).toContain('qwen / prompt 3');
    expect(section.text()).toContain('for Curators');
    expect(section.find('.members').text()).toContain('His parents are cousins.');
    // The fact names its individual by the suggestion's label.
    expect(section.find('.members').text()).toContain('II-1 (suggested)');
    expect([...guest.anchoring.value.keys()]).toHaveLength(2);
  });

  it('folds the suggestions away under a count of those pending', async () => {
    const wrapper = mountReview();
    await flushPromises();
    const details = wrapper.find('details');
    expect(details.find('summary').text()).toBe('Suggestions (2 pending)');
    expect(details.attributes('open')).toBeDefined();
    expect(details.find('section[aria-label^="Suggestions from"]').exists()).toBe(true);

    (details.element as HTMLDetailsElement).open = false;
    await details.trigger('toggle');
    expect(guest.anchoring.value.size).toBe(0);
    (details.element as HTMLDetailsElement).open = true;
    await details.trigger('toggle');
    expect(guest.anchoring.value.size).toBe(2);
  });

  it('shows PDF evidence quotes and the quoted context of suggested link choices', async () => {
    batch.items = batch.items.map((item) => ({
      ...item,
      selector: pageFragmentSelector(2, [
        item.selector as Selector,
      ]) as SuggestionBatch['items'][number]['selector'],
    }));
    const wrapper = mountReview();
    await flushPromises();
    expect(wrapper.findAll('blockquote').map((q) => q.text())).toEqual([
      'II-1, a boy of 12',
      'His parents are cousins.',
    ]);
    const fact = wrapper.find('.members li.suggestion');
    await fact
      .findAll('button')
      .find((b) => b.text() === 'Review and save')!
      .trigger('click');
    await flushPromises();
    expect(fact.find('.chip').attributes('title')).toBe('II-1, a boy of 12');
  });

  it('does not reload when the guest republishes the same documents', async () => {
    mountReview();
    await flushPromises();
    const loads = () => api.calls.filter((c) => c.url.pathname.startsWith('/x/suggestion-batches'));
    const before = loads().length;
    guest.setDocument(PAGE);
    await flushPromises();
    expect(loads()).toHaveLength(before);
  });

  it('saves an individual with its facts in one request, shared with the group', async () => {
    const wrapper = mountReview();
    await flushPromises();
    const button = wrapper.findAll('button').find((b) => b.text().startsWith('Save with its'));
    await button!.trigger('click');
    await flushPromises();

    const accept = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
    const items = (accept?.body as { items: { id: string; annotation: Annotation }[] }).items;
    expect(items.map((i) => i.id)).toEqual(['_:i1', '_:f1']);
    expect(items[1]?.annotation).toMatchObject({
      target: { source: PAGE, selector: quote('His parents are cousins.') },
      body: {
        profile: caseFamilyProfile.iri,
        value: { individuals: ['_:i1'], familyInfo: 'Parents are cousins.' },
        creator: { type: 'Software', name: 'anncur-extract', nickname: 'qwen / prompt 3' },
      },
    });
    const shares = api.calls.filter((c) => c.method === 'PUT' && c.url.pathname.endsWith('/acl'));
    expect(shares.map((c) => c.body)).toEqual([
      [{ principal: GROUP, permission: 'read' }],
      [{ principal: GROUP, permission: 'read' }],
    ]);
    expect(useAnnotationsStore().rootsOf(PAGE)).toHaveLength(2);
    expect(wrapper.find('section[aria-label^="Suggestions from"]').exists()).toBe(false);
    expect(guest.anchoring.value.size).toBe(0);
  });

  it('saves a reviewed fact that links to its suggested individual', async () => {
    const wrapper = mountReview();
    await flushPromises();
    const fact = wrapper.find('.members li.suggestion');
    await fact
      .findAll('button')
      .find((b) => b.text() === 'Review and save')!
      .trigger('click');
    await flushPromises();
    await fact.find('form').trigger('submit');
    await flushPromises();
    const accept = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
    const items = (accept?.body as { items: { id: string }[] }).items;
    expect(items.map((i) => i.id)).toEqual(['_:i1', '_:f1']);
  });

  it('accepts a fact as suggested, with the individual it links to', async () => {
    const wrapper = mountReview();
    await flushPromises();
    const fact = wrapper.find('.members li.suggestion');
    await fact
      .findAll('button')
      .find((b) => b.text() === 'Accept as-is')!
      .trigger('click');
    await flushPromises();
    const accept = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
    const items = (accept?.body as { items: { id: string; annotation: Annotation }[] }).items;
    expect(items.map((i) => i.id)).toEqual(['_:i1', '_:f1']);
    expect(items[1]?.annotation.body).toMatchObject({
      value: { individuals: ['_:i1'], familyInfo: 'Parents are cousins.' },
    });
  });

  it('saves the individual chosen in the reviewed draft instead of the original one', async () => {
    batch.items.push({
      ...batch.items[0]!,
      id: '_:i2',
      body: { ...batch.items[0]!.body, value: { case: 'II-2' } },
    });
    const wrapper = mountReview();
    await flushPromises();
    const fact = wrapper.find('.members li.suggestion');
    await fact
      .findAll('button')
      .find((b) => b.text() === 'Review and save')!
      .trigger('click');
    await flushPromises();
    await fact.find('button.remove').trigger('click');
    await fact.find('select[name="individuals"]').setValue('_:i2');
    await fact.find('form').trigger('submit');
    await flushPromises();
    const accept = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
    const items = (accept?.body as { items: { id: string }[] }).items;
    expect(items.map((i) => i.id)).toEqual(['_:i2', '_:f1']);
  });

  it('does not save an unneeded individual after the link changes to a saved annotation', async () => {
    const saved = `${BASE}99`;
    useAnnotationsStore().upsert(
      {
        id: saved,
        type: 'Annotation',
        target: { source: PAGE },
        body: {
          type: 'StructuredBody',
          profile: individualProfile.iri,
          value: { case: 'Already saved' },
        },
      } as Annotation,
      PAGE,
    );
    const wrapper = mountReview();
    await flushPromises();
    const fact = wrapper.find('.members li.suggestion');
    await fact
      .findAll('button')
      .find((b) => b.text() === 'Review and save')!
      .trigger('click');
    await flushPromises();
    await fact.find('button.remove').trigger('click');
    await fact.find('select[name="individuals"]').setValue(saved);
    await fact.find('form').trigger('submit');
    await flushPromises();
    const accept = api.calls.find((c) => c.url.pathname.endsWith('/accept'));
    const items = (accept?.body as { items: { id: string }[] }).items;
    expect(items.map((i) => i.id)).toEqual(['_:f1']);
  });

  it('has the list announce what was saved', async () => {
    const wrapper = mount(() => h(TooltipProvider, () => [h(BatchReview), h(AnnotationList)]), {
      global: { provide: { [GUEST_KEY as symbol]: guest } },
    });
    await flushPromises();
    const said = () => wrapper.find('[aria-live="polite"] .sr-only');
    expect(said().exists()).toBe(false);
    const press = async (text: string) => {
      const button = wrapper.findAll('button').find((b) => b.text().startsWith(text));
      await button!.trigger('click');
      await flushPromises();
    };
    await press('Save with its');
    expect(said().text()).toBe('2 annotations saved');
  });

  it('announces a single saved suggestion, also when it could not be shared', async () => {
    failedShares.add(made(1));
    const wrapper = mount(() => h(TooltipProvider, () => [h(BatchReview), h(AnnotationList)]), {
      global: { provide: { [GUEST_KEY as symbol]: guest } },
    });
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Accept as-is')!
      .trigger('click');
    await flushPromises();
    expect(wrapper.get('[aria-live="polite"] .sr-only').text()).toBe('Annotation saved');
  });

  it('points out a duplicate that the frame shares with the page', async () => {
    const OUTER = 'https://example.org/outer';
    const store = useAnnotationsStore();
    await store.load([OUTER, PAGE]);
    const same = {
      id: `${BASE}99`,
      type: 'Annotation',
      target: { source: PAGE },
      body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: 'II-1' } },
    } as unknown as Annotation;
    for (const uri of [OUTER, PAGE]) store.applyEvent('created', '99', same, uri);
    expect(store.rootsOf(PAGE)).toEqual([]);
    const wrapper = mountReview();
    await flushPromises();
    expect(wrapper.text()).toContain('An annotation on this page already says this.');
  });

  it('looks through the saved annotations once, however many suggestions there are', async () => {
    // Five individuals, each with a fact of its own.
    const [head, fact] = batch.items;
    const items = [0, 1, 2, 3, 4].flatMap((i) => [
      { ...head!, id: `_:i${i}` },
      { ...fact!, id: `_:f${i}`, body: { ...fact!.body, value: { individuals: [`_:i${i}`] } } },
    ]);
    batch = { ...batch, items, counts: { pending: 10, accepted: 0, rejected: 0 } };
    const store = useAnnotationsStore();
    store.upsert(
      {
        id: `${BASE}99`,
        type: 'Annotation',
        target: { source: PAGE },
        body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: 'II-9' } },
      } as unknown as Annotation,
      PAGE,
    );
    let scans = 0;
    store.$onAction(({ name }) => void (name === 'savedOn' && scans++));
    const wrapper = mountReview();
    await flushPromises();
    expect(wrapper.findAll('option').filter((o) => o.text() === 'II-9')).toHaveLength(5);
    expect(scans).toBe(1);
  });

  describe('while older annotations load', () => {
    const SAVING = ['Review and save', 'Accept as-is', 'Save with its 1 suggestion'];
    const older = {
      total: 1,
      items: [
        {
          id: `${BASE}99`,
          type: 'Annotation',
          target: { source: PAGE },
          body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: 'II-1' } },
        },
      ],
    };
    let answer: (response: Response) => void;

    async function mountLoading() {
      const answered = new Promise<Response>((resolve) => (answer = resolve));
      olderPage = () => answered;
      const store = useAnnotationsStore();
      store.resetSession();
      await store.load([PAGE]);
      const wrapper = mountReview();
      await flushPromises();
      const disabled = (names: string[]) =>
        wrapper
          .findAll('button')
          .filter((b) => names.includes(b.text()))
          .map((b) => b.attributes('disabled') !== undefined);
      return { wrapper, disabled };
    }

    it('holds back saving until a duplicate would show', async () => {
      const { wrapper, disabled } = await mountLoading();
      expect(disabled(SAVING)).toEqual([true, true, true, true, true]);
      expect(disabled(['Reject'])).toEqual([false, false]);
      expect(wrapper.text()).toContain('Older annotations are still loading.');

      answer(json(older));
      await flushPromises();
      expect(disabled(SAVING)).toEqual([false, false, false, false, false]);
      expect(wrapper.text()).not.toContain('Older annotations are still loading.');
      expect(wrapper.text()).toContain('An annotation on this page already says this.');
    });

    it('leaves a suggestion being reviewed open to edit or give up', async () => {
      const { wrapper, disabled } = await mountLoading();
      answer(problem(400, 'Bad Request'));
      await flushPromises();
      const review = wrapper.findAll('button').find((b) => b.text() === 'Review and save')!;
      await review.trigger('click');
      await flushPromises();
      expect(disabled(['Save annotation', 'Cancel'])).toEqual([false, false]);

      // As when the event stream has the document loaded again.
      olderPage = () => new Promise<Response>(() => undefined);
      const store = useAnnotationsStore();
      await store.load([]);
      await store.load([PAGE]);
      await flushPromises();
      expect(disabled(['Save annotation', 'Cancel'])).toEqual([true, false]);
      await wrapper
        .findAll('button')
        .find((b) => b.text() === 'Cancel')!
        .trigger('click');
      expect(wrapper.find('form').exists()).toBe(false);
    });

    it('allows saving when they cannot be loaded, and says what that means', async () => {
      const { wrapper, disabled } = await mountLoading();
      answer(problem(400, 'Bad Request'));
      await flushPromises();
      expect(disabled(SAVING)).toEqual([false, false, false, false, false]);
      expect(wrapper.text()).toContain('Not all annotations on this page could be loaded');
    });
  });

  it('takes an individual as one already on the page, once that is confirmed', async () => {
    const saved = `${BASE}99`;
    useAnnotationsStore().upsert(
      {
        id: saved,
        type: 'Annotation',
        target: { source: PAGE },
        body: { type: 'StructuredBody', profile: individualProfile.iri, value: { case: 'II-1' } },
      } as Annotation,
      PAGE,
    );
    const wrapper = mountReview();
    await flushPromises();
    const select = wrapper
      .findAll('select')
      .find((s) => s.text().includes('an annotation on this page'))!;
    const use = wrapper.findAll('button').find((b) => b.text() === 'Use that one')!;
    const accepts = () => api.calls.filter((c) => c.url.pathname.endsWith('/accept'));
    expect(use.attributes('disabled')).toBeDefined();

    // Going through the options, as the arrow keys do, decides nothing.
    await select.setValue(saved);
    await select.setValue('');
    await flushPromises();
    expect(accepts()).toEqual([]);
    expect(use.attributes('disabled')).toBeDefined();

    await select.setValue(saved);
    await use.trigger('click');
    await flushPromises();
    expect(accepts().map((c) => c.body)).toEqual([{ items: [{ id: '_:i1', existing: saved }] }]);
  });

  it('asks before discarding a batch', async () => {
    const wrapper = mountReview();
    await flushPromises();
    const discard = () => wrapper.findAll('button').find((b) => b.text() === 'Discard all')!;
    const answer = async (name: string) => {
      const dialog = document.querySelector('[role="alertdialog"]')!;
      expect(dialog.textContent).toContain('2 suggestions');
      [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!.click();
      await flushPromises();
    };
    const deletes = () => api.calls.filter((c) => c.method === 'DELETE');

    await discard().trigger('click');
    await flushPromises();
    expect(deletes()).toEqual([]);
    await answer('Cancel');
    expect(deletes()).toEqual([]);
    expect(wrapper.find('section[aria-label^="Suggestions from"]').exists()).toBe(true);

    await discard().trigger('click');
    await flushPromises();
    await answer('Discard');
    expect(deletes()).toHaveLength(1);
    expect(wrapper.find('section[aria-label^="Suggestions from"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each(['sharing', 'loading'])(
    'continues after failed %s and retries without accepting again',
    async (failure) => {
      const failed = failure === 'sharing' ? failedShares : failedReads;
      failed.add(made(1));
      const wrapper = mountReview();
      await flushPromises();
      await wrapper
        .findAll('button')
        .find((b) => b.text().startsWith('Save with its'))!
        .trigger('click');
      await flushPromises();
      expect(wrapper.find('section[aria-label^="Suggestions from"]').exists()).toBe(false);
      expect(guest.anchoring.value.size).toBe(0);
      // The second saved annotation is shared even when finishing the first one failed.
      expect(
        api.calls.some(
          (c) =>
            c.method === 'PUT' &&
            c.url.pathname === `/x/annotations/${made(2).slice(BASE.length)}/acl`,
        ),
      ).toBe(true);
      expect(wrapper.text()).toContain('The annotation is saved.');
      if (failure === 'sharing') expect(wrapper.text()).toContain('Saved, but not shared');
      failed.clear();
      await wrapper
        .findAll('button')
        .find((b) => b.text() === 'Retry loading and sharing')!
        .trigger('click');
      await flushPromises();
      expect(wrapper.text()).not.toContain('needs another attempt');
      expect(api.calls.filter((c) => c.url.pathname.endsWith('/accept'))).toHaveLength(1);
      expect(
        api.calls.some(
          (c) =>
            c.method === 'PUT' &&
            c.url.pathname === `/x/annotations/${made(1).slice(BASE.length)}/acl`,
        ),
      ).toBe(true);
      expect(useAnnotationsStore().rootsOf(PAGE)).toHaveLength(2);
    },
  );

  it('rejects a suggestion', async () => {
    const wrapper = mountReview();
    await flushPromises();
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Reject')!
      .trigger('click');
    await flushPromises();
    expect(api.calls.find((c) => c.url.pathname.endsWith('/reject'))?.body).toEqual({
      items: ['_:i1'],
    });
    expect(wrapper.find('section[aria-label^="Suggestions from"]').exists()).toBe(false);
  });
});
