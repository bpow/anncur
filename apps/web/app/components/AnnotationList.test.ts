import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, json } from '../test/fake-api';
import AnnotationList from './AnnotationList.vue';

const annotation = (n: number) => ({
  '@context': 'http://www.w3.org/ns/anno.jsonld',
  id: `http://api.test/annotations/${n}1111111-1111-4111-8111-111111111111`,
  type: 'Annotation',
  target: 'https://journal.example/42',
});

describe('AnnotationList', () => {
  it("keeps a page's rows from being selected while the next page loads", async () => {
    let hold = Promise.resolve();
    const api = fakeApi(async ({ url }) => {
      await hold;
      const offset = Number(url.searchParams.get('offset'));
      return json({ total: 25, items: [annotation(offset === 0 ? 1 : 2)] });
    });
    const wrapper = mount(AnnotationList, {
      props: {
        query: { tag: 'review', tagSubstring: 'true' },
        offset: 0,
        limit: 20,
        selected: new Set<string>(),
      },
      global: { provide: { [API_KEY as symbol]: api.client }, stubs: { NuxtLink: true } },
    });
    await flushPromises();
    expect(api.calls[0]?.url.searchParams.get('tagSubstring')).toBe('true');
    expect(api.calls[0]?.url.searchParams.get('deleted')).toBe('false');
    expect(wrapper.find('[inert]').exists()).toBe(false);

    let release!: () => void;
    hold = new Promise((resolve) => (release = resolve));
    await wrapper.setProps({ offset: 20 });
    expect(wrapper.find('input[type="checkbox"]').element.closest('[inert]')).not.toBeNull();
    release();
    await flushPromises();
    expect(wrapper.find('[inert]').exists()).toBe(false);
    expect(wrapper.find('input[aria-label^="Select 2"]').exists()).toBe(true);
  });
});
