import type { Group } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, json, type FakeApi } from '../test/fake-api';
import BulkActions from './BulkActions.vue';

const IDS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const group = (id: string, name: string): Group => ({
  id,
  name,
  created: '2026-12-01T00:00:00Z',
  modified: '2026-12-01T00:00:00Z',
});
const A = group('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'group A');
const B = group('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'group B');

describe('BulkActions', () => {
  let api: FakeApi;

  beforeEach(() => {
    api = fakeApi(({ method, url, body }) => {
      if (method !== 'POST' || !url.pathname.startsWith('/x/annotations/bulk-')) return undefined;
      const { ids } = body as { ids: string[] };
      return json({
        done: ids.slice(0, 1),
        skipped: ids.slice(1).map((id) => ({ id, reason: 'forbidden' })),
      });
    });
  });

  function mountBar(props: Record<string, unknown> = {}) {
    return mount(BulkActions, {
      props: { ids: IDS, groups: [A, B], ...props },
      global: { provide: { [API_KEY as symbol]: api.client } },
      attachTo: document.body,
    });
  }
  const button = (wrapper: ReturnType<typeof mountBar>, text: string) =>
    wrapper.findAll('button').find((b) => b.text() === text)!;

  it('moves the selection from one group to another', async () => {
    const wrapper = mountBar({ fromGroup: A.id });
    expect(button(wrapper, 'Move').attributes('disabled')).toBeDefined();
    await wrapper.find('select[aria-label="Group to share with"]').setValue(B.id);
    await button(wrapper, 'Move').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.url.pathname).toBe('/x/annotations/bulk-acl');
    expect(api.calls.at(-1)?.body).toEqual({
      ids: IDS,
      revoke: [{ principal: A.id }],
      grant: [{ principal: B.id, permission: 'read' }],
    });
    expect(wrapper.find('[role="status"]').text()).toBe('1 done, 1 not permitted');
    expect(wrapper.emitted('done')).toHaveLength(1);
    wrapper.unmount();
  });

  it('shares with edit permission when asked', async () => {
    const wrapper = mountBar();
    await wrapper.find('select[aria-label="Group to share with"]').setValue(B.id);
    await wrapper.find('input[type="checkbox"]').setValue(true);
    await button(wrapper, 'Share').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.body).toEqual({
      ids: IDS,
      grant: [
        { principal: B.id, permission: 'read' },
        { principal: B.id, permission: 'update' },
      ],
    });
    wrapper.unmount();
  });

  it('deletes after confirming and undoes what it deleted', async () => {
    const wrapper = mountBar();
    await button(wrapper, 'Delete').trigger('click');
    await flushPromises();
    const confirm = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Delete' && b.closest('.confirm'),
    );
    confirm!.click();
    await flushPromises();
    expect(api.calls.at(-1)?.url.pathname).toBe('/x/annotations/bulk-delete');
    await button(wrapper, 'Undo').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.url.pathname).toBe('/x/annotations/bulk-restore');
    expect(api.calls.at(-1)?.body).toEqual({ ids: [IDS[0]] });
    wrapper.unmount();
  });

  it('only offers restore for deleted annotations', () => {
    const wrapper = mountBar({ deleted: true });
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['Restore']);
    wrapper.unmount();
  });
});
