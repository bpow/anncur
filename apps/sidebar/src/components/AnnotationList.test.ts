import type { Annotation } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { TooltipProvider } from 'reka-ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, ref } from 'vue';
import { setUserManagerFactory, useAuthStore } from '../auth/store';
import { forgetCurrentUser } from '../current-user';
import { GUEST_KEY } from '../guest';
import { createFakeGuest } from '../guest/fake';
import type { Guest, GuestDocument } from '../guest';
import { useAnnotationsStore } from '../stores/annotations';
import { installFakeApi, json, problem } from '../test/fake-api';
import { fakeUser, stubUserManager } from '../test/stub-user-manager';
import AnnotationList from './AnnotationList.vue';

const PAGE = 'https://example.org/page';

/** Those with a higher number are newer. */
const annotation = (n: number): Annotation => ({
  '@context': 'http://www.w3.org/ns/anno.jsonld',
  id: `https://annotations.test/annotations/${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`,
  type: 'Annotation',
  created: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(),
  body: { type: 'TextualBody', value: `Note ${n}` },
  target: PAGE,
});

describe('AnnotationList', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    document.body.innerHTML = '';
  });

  function mountList(count: number, guest: Guest = createFakeGuest()) {
    const store = useAnnotationsStore();
    for (let n = 1; n <= count; n++) store.upsert(annotation(n), PAGE);
    const wrapper = mount(() => h(TooltipProvider, () => h(AnnotationList)), {
      global: { provide: { [GUEST_KEY as symbol]: guest } },
      attachTo: document.body,
    });
    return { store, wrapper };
  }

  it('draws the newest cards, and another when it is asked for', async () => {
    const { store, wrapper } = mountList(60);
    expect(wrapper.findAll('article')).toHaveLength(50);
    const oldest = '[id="annotation-00000001-1111-4111-8111-111111111111"]';
    expect(wrapper.get(oldest).element.tagName).toBe('DIV');
    store.draw(annotation(1).id);
    await nextTick();
    expect(wrapper.get(oldest).element.tagName).toBe('ARTICLE');
  });

  it('keeps a card that newer annotations push down', async () => {
    const { store, wrapper } = mountList(50);
    const card = wrapper.get('[id="annotation-00000001-1111-4111-8111-111111111111"]').element;
    for (let n = 51; n <= 60; n++) store.upsert(annotation(n), PAGE);
    await nextTick();
    expect(wrapper.findAll('article')).toHaveLength(60);
    expect(wrapper.get('[id="annotation-00000001-1111-4111-8111-111111111111"]').element).toBe(
      card,
    );
  });

  it('has a card that is not drawn yet found and tabbed to, and hands it the focus', async () => {
    const near: ((entries: { isIntersecting: boolean; target: Element }[]) => void)[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (typeof near)[number]) {
          near.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      const { wrapper } = mountList(60);
      const oldest = '[id="annotation-00000001-1111-4111-8111-111111111111"]';
      const placeholder = wrapper.get<HTMLElement>(oldest);
      expect(wrapper.findAll('article, [role="article"]')).toHaveLength(60);
      expect(placeholder.attributes()).toMatchObject({ role: 'article', tabindex: '0' });
      const label = placeholder.attributes('aria-label');
      expect(label).toMatch(/^Annotation by /);
      placeholder.element.focus();
      near[0]!([{ isIntersecting: true, target: placeholder.element }]);
      await flushPromises();
      const card = wrapper.get(oldest);
      expect(card.element.tagName).toBe('ARTICLE');
      expect(card.attributes('aria-label')).toBe(label);
      expect(document.activeElement).toBe(card.element);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a card, and what is written in it, when it changes groups', async () => {
    const FRAME = 'https://example.org/frame';
    const documents = ref<GuestDocument[]>([
      { uri: PAGE, links: [] },
      { uri: FRAME, links: [] },
    ]);
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 0, items: [] }) : undefined,
    );
    await useAnnotationsStore().load([PAGE, FRAME]);
    const { store, wrapper } = mountList(1, { ...createFakeGuest(), documents });
    const shared = annotation(2);
    store.upsert(shared, FRAME);
    await nextTick();
    const headings = () => wrapper.findAll('h2').map((h2) => h2.text());
    expect(headings()).toEqual([PAGE, FRAME]);
    const card = wrapper.get('[id="annotation-00000002-1111-4111-8111-111111111111"]').element;
    store.upsert(shared, PAGE);
    await nextTick();
    expect(headings()).toEqual([PAGE]);
    expect(wrapper.get('[id="annotation-00000002-1111-4111-8111-111111111111"]').element).toBe(
      card,
    );
  });

  it('keeps the view in place while older annotations are added above it', async () => {
    const rows = Array.from({ length: 300 }, (_, i) => annotation(300 - i));
    let send: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (send = resolve));
    installFakeApi(async ({ url }) => {
      const from = Number(url.searchParams.get('after') ?? 0);
      if (from) await answered;
      const more = from + 200 < rows.length;
      return json({
        total: rows.length,
        items: rows.slice(from, from + 200),
        ...(more ? { next: String(from + 200) } : {}),
      });
    });
    const { store, wrapper } = mountList(0);
    await store.load([PAGE]);
    await flushPromises();
    const card = wrapper.get<HTMLElement>('article').element;
    card.focus();
    // Moved down by 300 pixels once the older ones are in.
    const rect = vi
      .spyOn(card, 'getBoundingClientRect')
      .mockImplementation(() => new DOMRect(0, store.all.length > 200 && isIn() ? 400 : 100, 9, 9));
    const isIn = () => wrapper.findAll('[data-iri]').length > 150;
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    const scrollY = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(500);
    try {
      send();
      await vi.waitFor(() => expect(store.loadState).toBe('complete'));
      await flushPromises();
      expect(scrollBy).toHaveBeenCalledWith({ top: 300, behavior: 'instant' });
    } finally {
      for (const spy of [rect, scrollBy, scrollY]) spy.mockRestore();
    }
  });

  it('does not have cards read out when they are drawn', () => {
    const { wrapper } = mountList(1);
    expect(wrapper.get('article').element.closest('[aria-live]')).toBeNull();
  });

  describe('when an annotation arrives', () => {
    const ME = 'https://annotations.test/x/users/7';
    const by = (
      n: number,
      name: string,
      id = 'https://annotations.test/x/users/8',
    ): Annotation => ({
      ...annotation(n),
      creator: { id, type: 'Person', name },
    });
    const arrive = (store: ReturnType<typeof useAnnotationsStore>, a: Annotation) =>
      store.applyEvent('created', a.id.split('/').pop() ?? '', a, PAGE);

    it('announces it, and the next by the same person', async () => {
      const { store, wrapper } = mountList(1);
      const message = () => wrapper.find('[aria-live="polite"] .sr-only');
      expect(message().exists()).toBe(false);
      arrive(store, by(2, 'Ann'));
      await flushPromises();
      const first = message().element;
      expect(first.textContent).toBe('New annotation by Ann');
      // Delivered again, it is not new.
      arrive(store, by(2, 'Ann'));
      await flushPromises();
      expect(message().element).toBe(first);
      arrive(store, by(3, 'Ann'));
      await flushPromises();
      expect(message().text()).toBe('New annotation by Ann');
      expect(message().element).not.toBe(first);
      arrive(store, { ...by(4, 'Bob'), motivation: 'replying', target: annotation(1).id });
      await flushPromises();
      expect(message().text()).toBe('New reply by Bob');
      store.resetSession();
      await flushPromises();
      expect(message().exists()).toBe(false);
    });

    it('announces one that is shared later, but not an edit of one still to be loaded', async () => {
      const rows = Array.from({ length: 201 }, (_, i) => by(i + 1, 'Ann')).reverse();
      installFakeApi(({ url }) =>
        url.searchParams.has('after')
          ? new Promise<Response>(() => undefined)
          : json({ total: 201, items: rows.slice(0, 200), next: '200' }),
      );
      const { store, wrapper } = mountList(0);
      await store.load([PAGE]);
      const message = () => wrapper.find('[aria-live="polite"] .sr-only');
      const update = (a: Annotation) =>
        store.applyEvent('updated', a.id.split('/').pop() ?? '', a, PAGE);
      update(rows[200]!);
      await flushPromises();
      expect(message().exists()).toBe(false);
      update(by(300, 'Bob'));
      await flushPromises();
      expect(message().text()).toBe('New annotation by Bob');
      store.resetSession();
    });

    it("says that the reader's own has been posted, saved or deleted", async () => {
      const reply = { ...annotation(3), motivation: 'replying', target: annotation(1).id };
      installFakeApi(({ method }) => {
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return json(method === 'POST' ? reply : annotation(1));
      });
      const { store, wrapper } = mountList(1);
      const message = () => wrapper.get('[aria-live="polite"] .sr-only');
      await store.create({ target: annotation(1).id } as never, PAGE);
      await flushPromises();
      expect(message().text()).toBe('Reply posted');
      await store.update(annotation(1).id, annotation(1), '"1"');
      await flushPromises();
      const saved = message().element;
      expect(saved.textContent).toBe('Annotation saved');
      await store.update(annotation(1).id, annotation(1), '"1"');
      await flushPromises();
      expect(message().text()).toBe('Annotation saved');
      expect(message().element).not.toBe(saved);
      await store.destroy(annotation(1).id, '"1"');
      await flushPromises();
      expect(message().text()).toBe('Annotation deleted');
      store.resetSession();
      await flushPromises();
      expect(wrapper.find('[aria-live="polite"] .sr-only').exists()).toBe(false);
    });

    it('announces all that arrive before the next render', async () => {
      const { store, wrapper } = mountList(1);
      const message = () => wrapper.get('[aria-live="polite"] .sr-only').text();
      const reply = (n: number) => ({
        ...by(n, 'Bob'),
        motivation: 'replying' as const,
        target: annotation(1).id,
      });
      for (const n of [2, 3, 4]) arrive(store, by(n, 'Ann'));
      await flushPromises();
      expect(message()).toBe('3 new annotations');
      arrive(store, by(5, 'Ann'));
      arrive(store, reply(6));
      await flushPromises();
      expect(message()).toBe('1 new annotation and 1 new reply');
      // What has been said is not said again.
      arrive(store, reply(7));
      await flushPromises();
      expect(message()).toBe('New reply by Bob');
    });

    it("says what became of the reader's verdict", async () => {
      const none = { agree: 0, disagree: 0 };
      const summaryOf = (verdict: string, stale: boolean, comment?: string) => ({
        current: stale ? none : { ...none, [verdict]: 1 },
        stale: stale ? { ...none, [verdict]: 1 } : none,
        mine: { verdict, stale, ...(comment ? { comment } : {}) },
      });
      let summary: object = { current: none, stale: none };
      let refuse = false;
      installFakeApi(({ method, body }) => {
        if (method === 'PUT') {
          if (refuse) return problem(403, 'Forbidden');
          const { verdict, comment } = body as { verdict: string; comment?: string };
          summary = summaryOf(verdict, false, comment);
          return json({ verdict });
        }
        if (method === 'DELETE') {
          summary = { current: none, stale: none };
          return new Response(null, { status: 204 });
        }
        return json({ summary, items: [] });
      });
      const { store, wrapper } = mountList(0);
      const { id } = annotation(1);
      store.upsert(by(1, 'Ann'), PAGE);
      const message = async () => {
        await flushPromises();
        return wrapper.get('[aria-live="polite"] .sr-only').text();
      };
      await store.evaluate(id, { verdict: 'agree' });
      expect(await message()).toBe('You agree');
      await store.evaluate(id, { verdict: 'disagree' });
      expect(await message()).toBe('You disagree');
      await store.evaluate(id, { verdict: 'disagree', comment: 'No' });
      expect(await message()).toBe('Comment saved');
      await store.evaluate(id, { verdict: 'disagree' });
      expect(await message()).toBe('Comment removed');

      const edited = () =>
        store.applyEvent(
          'updated',
          id.split('/').pop() ?? '',
          by(1, 'Ann'),
          PAGE,
          summaryOf('disagree', true) as never,
        );
      edited();
      const outdated = 'The annotation by Ann that you disagreed with was edited';
      expect(await message()).toBe(outdated);
      const said = wrapper.get('[aria-live="polite"] .sr-only').element;
      // Edited once more, the verdict is as stale as before.
      edited();
      await flushPromises();
      expect(wrapper.get('[aria-live="polite"] .sr-only').element).toBe(said);

      // Given again, it is a verdict and not only a comment.
      await store.evaluate(id, { verdict: 'disagree' });
      expect(await message()).toBe('You disagree');
      refuse = true;
      await expect(store.evaluate(id, { verdict: 'agree' })).rejects.toThrow('Forbidden');
      expect(await message()).toBe('You disagree');
      await store.withdrawEvaluation(id);
      expect(await message()).toBe('Verdict withdrawn');
    });

    it("does not announce the reader's own", async () => {
      forgetCurrentUser();
      installFakeApi(({ url }) => (url.pathname === '/x/me' ? json({ iri: ME }) : undefined));
      setUserManagerFactory(() => stubUserManager(fakeUser()));
      await useAuthStore().init();
      expect(useAuthStore().status).toBe('authenticated');
      const { store, wrapper } = mountList(1);
      arrive(store, by(2, 'Ann'));
      arrive(store, by(3, 'Me', ME));
      await flushPromises();
      expect(wrapper.get('[aria-live="polite"] .sr-only').text()).toBe('New annotation by Ann');
      forgetCurrentUser();
    });
  });
});
