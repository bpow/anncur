import type { Group } from '@anncur/api-client';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY } from '../api/client';
import { fakeApi, json, problem, type FakeApi } from '../test/fake-api';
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
  let failing: string | undefined;

  beforeEach(() => {
    failing = undefined;
    api = fakeApi(({ method, url, body }) => {
      if (url.pathname === failing) return problem(503, 'Service Unavailable');
      if (method === 'POST' && url.pathname === '/x/annotations/export') {
        return new Response('annotation\tdocument\n', {
          headers: { 'content-type': 'text/tab-separated-values' },
        });
      }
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
      (b) => b.textContent?.trim() === 'Delete' && b.closest('[role="alertdialog"]'),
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

  it('keeps Undo when a restore or a later delete fails', async () => {
    const wrapper = mountBar();
    const confirmDelete = async () => {
      await button(wrapper, 'Delete').trigger('click');
      await flushPromises();
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.trim() === 'Delete' && b.closest('[role="alertdialog"]'))!
        .click();
      await flushPromises();
    };
    await confirmDelete();
    failing = '/x/annotations/bulk-restore';
    await button(wrapper, 'Undo').trigger('click');
    await flushPromises();
    expect(button(wrapper, 'Undo')).toBeDefined();
    failing = '/x/annotations/bulk-delete';
    await confirmDelete();
    expect(button(wrapper, 'Undo')).toBeDefined();
    failing = undefined;
    await button(wrapper, 'Undo').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.body).toEqual({ ids: [IDS[0]] });
    wrapper.unmount();
  });

  it('only offers restore for deleted annotations', () => {
    const wrapper = mountBar({ deleted: true });
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['Restore']);
    wrapper.unmount();
  });

  it('adds and removes the tags typed, split at commas', async () => {
    const wrapper = mountBar();
    await wrapper
      .find('input[placeholder="review, batch 3"]')
      .setValue(' review, batch 3, review ,');
    await button(wrapper, 'Remove tags').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.url.pathname).toBe('/x/annotations/bulk-tags');
    expect(api.calls.at(-1)?.body).toEqual({ ids: IDS, remove: ['review', 'batch 3'] });
    wrapper.unmount();
  });

  it('replaces the filtered term, with a label only when one is typed', async () => {
    const wrapper = mountBar({ fromTerm: 'HP:0001638' });
    const replace = button(wrapper, 'Replace');
    expect(replace.attributes('disabled')).toBeDefined();
    const [, to] = wrapper.findAll('input[placeholder="HP:0000000"]');
    await to!.setValue('HP:0001639');
    await replace.trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.body).toEqual({
      ids: IDS,
      from: 'HP:0001638',
      to: { id: 'HP:0001639' },
    });
    wrapper.unmount();
  });

  it('offers transfer to administrators only', () => {
    const others = mountBar();
    expect(others.find('[aria-label="Transfer"]').exists()).toBe(false);
    others.unmount();
    const admin = mountBar({ admin: true });
    expect(admin.find('[aria-label="Transfer"]').exists()).toBe(true);
    admin.unmount();
  });

  it('downloads the export', async () => {
    const created = vi.fn(() => 'blob:export');
    const revoked = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
    const wrapper = mountBar();
    await button(wrapper, 'Export TSV').trigger('click');
    await flushPromises();
    expect(api.calls.at(-1)?.body).toEqual({ ids: IDS, format: 'tsv' });
    expect(created).toHaveBeenCalledOnce();
    expect(clicked).toHaveBeenCalledOnce();
    expect(revoked).toHaveBeenCalledWith('blob:export');
    clicked.mockRestore();
    wrapper.unmount();
  });
});
