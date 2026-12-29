import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useUndoStore } from '../stores/undo';
import UndoList from './UndoList.vue';

describe('UndoList', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('shows nothing until there is something to undo', () => {
    expect(mount(UndoList).find('section').exists()).toBe(false);
  });

  it('undoes and dismisses offers by named buttons, and shows why an undo failed', async () => {
    const undo = useUndoStore();
    let undone = 0;
    undo.offer('Deleted a reply.', () => Promise.reject(new Error('it is gone')));
    undo.offer('Deleted “passage 9”.', () => {
      undone++;
      return Promise.resolve();
    });
    const wrapper = mount(UndoList);
    expect(wrapper.get('section').attributes('aria-label')).toBe('Recent deletions');
    const offers = () => wrapper.findAll('[role="status"]');
    expect(offers().map((o) => o.get('span').text())).toEqual([
      'Deleted “passage 9”.',
      'Deleted a reply.',
    ]);
    const button = (offer: number, name: string) =>
      offers()
        [offer]!.findAll('button')
        .find((b) => (b.attributes('aria-label') ?? b.text()) === name)!;

    await button(0, 'Undo').trigger('click');
    await flushPromises();
    expect(undone).toBe(1);
    expect(offers()).toHaveLength(1);

    await button(0, 'Undo').trigger('click');
    await flushPromises();
    expect(offers()).toHaveLength(1);
    expect(wrapper.get('[role="alert"]').text()).toContain('it is gone');

    await button(0, 'Dismiss').trigger('click');
    expect(wrapper.find('section').exists()).toBe(false);
  });
});
