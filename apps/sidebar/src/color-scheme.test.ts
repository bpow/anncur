import { applyColorScheme, useColorScheme } from '@anncur/ui/color-scheme';
import ColorSchemeMenu from '@anncur/ui/ColorSchemeMenu.vue';
import { flushPromises, mount } from '@vue/test-utils';
import { TooltipProvider } from 'reka-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { h, nextTick } from 'vue';

const theme = () => document.documentElement.dataset['theme'];
const KEY = 'anncur-color-scheme';

async function choose(label: string): Promise<void> {
  const wrapper = mount(() => h(TooltipProvider, () => h(ColorSchemeMenu)), {
    attachTo: document.body,
  });
  const trigger = wrapper.get('button[aria-label="Colour scheme"]');
  await trigger.trigger('keydown', { key: 'Enter' });
  await flushPromises();
  const items = [...document.querySelectorAll('[role="menuitemradio"]')] as HTMLElement[];
  expect(items.map((i) => i.textContent?.trim())).toEqual(['Match the system', 'Light', 'Dark']);
  items.find((i) => i.textContent?.trim() === label)!.click();
  await flushPromises();
  wrapper.unmount();
}

describe('colour scheme', () => {
  afterEach(async () => {
    useColorScheme().value = 'system';
    await nextTick();
  });

  it('follows the system until the reader chooses, and keeps the choice', async () => {
    expect(theme()).toBeUndefined();
    await choose('Dark');
    expect(theme()).toBe('anncur-dark');
    expect(localStorage.getItem(KEY)).toBe('dark');
    await choose('Match the system');
    expect(theme()).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('applies a stored choice at start-up', () => {
    localStorage.setItem(KEY, 'light');
    applyColorScheme();
    expect(theme()).toBe('anncur-light');
    localStorage.setItem(KEY, 'nonsense');
    applyColorScheme();
    expect(theme()).toBeUndefined();
    localStorage.removeItem(KEY);
  });

  it('takes a choice made in another tab', async () => {
    const scheme = useColorScheme();
    localStorage.setItem(KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(scheme.value).toBe('dark');
    await nextTick();
    expect(theme()).toBe('anncur-dark');
  });
});
