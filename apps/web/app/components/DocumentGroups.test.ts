import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, json, problem, type FakeApi } from '../test/fake-api';
import DocumentGroups from './DocumentGroups.vue';

const DOC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ANN = '11111111-1111-4111-8111-111111111111';

describe('DocumentGroups', () => {
  let api: FakeApi;
  /** When set, grouped searches wait on it, as a slow response would. */
  let hold: Promise<void> | undefined;
  let annotationTotal: number;

  beforeEach(() => {
    hold = undefined;
    annotationTotal = 1;
    api = fakeApi(async ({ url }) => {
      if (url.pathname === '/x/search/documents') {
        await hold;
        return json({
          total: 2,
          items: [
            {
              document: {
                id: DOC,
                title: 'Article 42',
                uris: [
                  { uri: '10.1000/xyz42', relation: 'doi' },
                  { uri: '/article/42', relation: 'canonical' },
                  { uri: 'https://journal.example/42', relation: 'self' },
                ],
                created: '2026-12-01T00:00:00Z',
                modified: '2026-12-01T00:00:00Z',
              },
              count: 3,
              latest: '2026-12-01T00:00:00Z',
            },
            { count: 1, latest: '2026-11-01T00:00:00Z' },
          ],
        });
      }
      if (url.pathname === '/x/search') {
        return json({
          total: annotationTotal,
          items: [
            {
              '@context': 'http://www.w3.org/ns/anno.jsonld',
              id: `http://api.test/annotations/${ANN}`,
              type: 'Annotation',
              target: 'https://journal.example/42',
            },
          ],
        });
      }
      return problem(404, 'Not Found');
    });
  });

  const QUERY = { tag: 'review', uri: 'https://journal.example/42' };

  function mountGroups(open: Set<string> = new Set()) {
    return mount(DocumentGroups, {
      props: {
        query: QUERY,
        offset: 0,
        limit: 20,
        selected: new Set<string>(),
        open,
      },
      global: { provide: { [API_KEY as symbol]: api.client }, stubs: { NuxtLink: true } },
    });
  }

  it('lists documents with their counts and opens one into its annotations', async () => {
    const wrapper = mountGroups();
    await flushPromises();
    expect(api.calls.map((c) => c.url.pathname)).toEqual(['/x/search/documents']);
    expect(api.calls[0]?.url.searchParams.get('tag')).toBe('review');
    const text = wrapper.text();
    expect(text).toContain('Article 42');
    expect(text).toContain('3 annotations');
    expect(text).toContain('Without a document');
    expect(text).toContain('1 annotation');
    const trigger = wrapper.find('button.disclosure');
    expect(trigger.attributes('aria-expanded')).toBe('false');
    await trigger.trigger('click');
    expect(wrapper.emitted('open')).toEqual([[DOC, true]]);
    await wrapper.setProps({ open: new Set([DOC]) });
    await flushPromises();
    expect(trigger.attributes('aria-expanded')).toBe('true');
    const controls = trigger.attributes('aria-controls');
    expect(controls && wrapper.find(`#${controls}`).text()).toContain('1–1 of 1');
  });

  it("searches an open document's annotations by its id instead of the URI", async () => {
    const wrapper = mountGroups(new Set([DOC]));
    await flushPromises();
    const search = api.calls.find((c) => c.url.pathname === '/x/search');
    expect(search?.url.searchParams.get('document')).toBe(DOC);
    expect(search?.url.searchParams.get('uri')).toBeNull();
    expect(search?.url.searchParams.get('tag')).toBe('review');
    await wrapper.find(`input[aria-label="Select ${ANN}"]`).setValue(true);
    expect(wrapper.emitted('select')).toEqual([[[ANN], true]]);
  });

  it('links the first web address among the stored links', async () => {
    const wrapper = mountGroups();
    await flushPromises();
    const links = wrapper.findAll('a').map((a) => a.attributes('href'));
    expect(links).toEqual(['https://journal.example/42']);
  });

  it('keeps old groups inert while a new search loads', async () => {
    const wrapper = mountGroups();
    await flushPromises();
    expect(wrapper.find('[inert]').exists()).toBe(false);
    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    await wrapper.setProps({ query: { tag: 'other' } });
    expect(wrapper.find('button.disclosure').element.closest('[inert]')).not.toBeNull();
    release();
    await flushPromises();
    expect(wrapper.find('[inert]').exists()).toBe(false);
  });

  it("starts an open document's annotations from the first page when the search changes", async () => {
    annotationTotal = 25;
    const wrapper = mountGroups(new Set([DOC]));
    await flushPromises();
    await wrapper
      .find('.group')
      .findAll('button')
      .find((b) => b.text() === 'Next')!
      .trigger('click');
    await flushPromises();
    const offsets = () =>
      api.calls
        .filter((c) => c.url.pathname === '/x/search')
        .map((c) => c.url.searchParams.get('offset'));
    expect(offsets()).toEqual(['0', '20']);
    await wrapper.setProps({ query: { ...QUERY, tag: 'other' } });
    await flushPromises();
    expect(offsets().at(-1)).toBe('0');
  });
});
