import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { TooltipProvider } from 'reka-ui';
import { beforeEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { GUEST_KEY } from '../guest';
import { createFakeGuest, type FakeGuest } from '../guest/fake';
import { installFakeApi, json, type FakeApi } from '../test/fake-api';
import AnnotationComposer from './AnnotationComposer.vue';

const PAGE = 'https://example.org/article';

describe('AnnotationComposer', () => {
  let api: FakeApi;
  let guest: FakeGuest;
  let wrapper: VueWrapper;

  beforeEach(() => {
    setActivePinia(createPinia());
    api = installFakeApi(({ method, url, body }) => {
      if (method === 'POST' && url.pathname === '/x/documents') return json({});
      if (method === 'POST' && url.pathname === '/annotations/') {
        return json(
          { ...(body as object), id: 'http://api.test/annotations/1' },
          { status: 201, headers: { etag: '"1"' } },
        );
      }
      return undefined;
    });
    guest = createFakeGuest();
    guest.setDocument(PAGE, 'Article');
    wrapper = mount(() => h(TooltipProvider, () => h(AnnotationComposer)), {
      global: { provide: { [GUEST_KEY as symbol]: guest } },
    });
  });

  const button = (name: string) => wrapper.findAll('button').find((b) => b.text() === name);
  async function press(name: string): Promise<void> {
    const found = button(name);
    if (!found) throw new Error(`no button "${name}"`);
    await found.trigger('click');
    await flushPromises();
  }
  /** The editor loads on demand, so opening it takes more than a tick. */
  async function open(name: string): Promise<void> {
    await press(name);
    await expect.poll(() => wrapper.find('textarea[name="text"]').exists()).toBe(true);
  }
  const comment = () => wrapper.find<HTMLTextAreaElement>('textarea[name="text"]');
  async function submit(): Promise<void> {
    await wrapper.find('form').trigger('submit');
    await flushPromises();
  }
  const posted = () =>
    api.calls.filter((c) => c.url.pathname === '/annotations/').map((c) => c.body as never);

  it('keeps the draft and its passage when the page loses its selection', async () => {
    guest.select('first passage');
    await flushPromises();
    await open('Annotate selection');
    await comment().setValue('About the first');

    guest.clearSelection();
    await flushPromises();
    expect(comment().element.value).toBe('About the first');
    expect(wrapper.text()).toContain('first passage');
    expect(button('Use new selection')).toBeUndefined();

    await submit();
    expect(posted()).toMatchObject([
      { target: { source: PAGE, selector: { exact: 'first passage' } } },
    ]);
    expect(wrapper.find('form').exists()).toBe(false);
  });

  it('stays on its passage when other text is selected, and leaves that selected', async () => {
    guest.select('first passage');
    await flushPromises();
    await open('Annotate selection');
    await comment().setValue('About the first');

    guest.select('second passage');
    await flushPromises();
    await submit();
    expect(posted()).toMatchObject([{ target: { selector: { exact: 'first passage' } } }]);
    expect(guest.selection.value?.quote).toBe('second passage');
    expect(button('Annotate selection')).toBeDefined();
  });

  it('moves the draft to another passage only when asked', async () => {
    guest.select('first passage');
    await flushPromises();
    await open('Annotate selection');
    await comment().setValue('A comment');

    guest.select('second passage');
    await flushPromises();
    await press('Use new selection');
    expect(comment().element.value).toBe('A comment');
    expect(wrapper.text()).not.toContain('first passage');
    expect(button('Use new selection')).toBeUndefined();

    await submit();
    expect(posted()).toMatchObject([{ target: { selector: { exact: 'second passage' } } }]);
    expect(guest.selection.value).toBeUndefined();
  });

  it('does not offer the same passage as a new selection', async () => {
    guest.select('first passage');
    await flushPromises();
    await open('Annotate selection');
    guest.select('first passage');
    await flushPromises();
    expect(button('Use new selection')).toBeUndefined();
  });

  it('posts a page note to the page it was started on', async () => {
    await open('New page note');
    await comment().setValue('About the article');
    guest.setDocument('https://example.org/other', 'Other');
    await flushPromises();
    expect(wrapper.text()).toContain('Article');
    await submit();
    expect(posted()).toMatchObject([{ target: PAGE }]);
  });
});
