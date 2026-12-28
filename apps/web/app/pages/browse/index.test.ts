import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY } from '../../api/client';
import { fakeApi, json, type FakeApi } from '../../test/fake-api';
import { setRouteQuery } from '../../test/nuxt-imports';
import Browse from './index.vue';

vi.mock('../../composables/auth', () => ({ useAuth: () => ({ isAdmin: { value: false } }) }));

describe('the time filters of the browse page', () => {
  let api: FakeApi;
  let mounted: VueWrapper | undefined;

  beforeEach(() => {
    // Not UTC, where local time and the instant would look alike.
    vi.stubEnv('TZ', 'America/New_York');
    setRouteQuery({});
    api = fakeApi(() => json({ total: 0, items: [] }));
  });
  afterEach(() => {
    mounted?.unmount();
    vi.unstubAllEnvs();
  });

  async function mountPage(): Promise<VueWrapper> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const wrapper: VueWrapper = mount(Browse, {
      global: { provide: { [API_KEY as symbol]: api.client } },
    });
    mounted = wrapper;
    await flushPromises();
    return wrapper;
  }
  const control = (wrapper: VueWrapper, label: string) =>
    wrapper
      .findAll('label')
      .find((l) => l.text() === label)!
      .get<HTMLInputElement>('input');
  const lastSearch = () =>
    api.calls.filter((c) => c.url.pathname.startsWith('/x/search')).at(-1)!.url.searchParams;

  it('sends the local time entered as an instant, and shows it again as local time', async () => {
    const wrapper = await mountPage();
    await control(wrapper, 'Modified since').setValue('2026-12-01T09:30');
    await control(wrapper, 'Modified before').setValue('2026-07-01T09:30');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(lastSearch().get('since')).toBe('2026-12-01T14:30:00.000Z');
    expect(lastSearch().get('until')).toBe('2026-07-01T13:30:00.000Z');
    expect(control(wrapper, 'Modified since').element.value).toBe('2026-12-01T09:30');
    expect(control(wrapper, 'Modified before').element.value).toBe('2026-07-01T09:30');
  });

  it('shows the instants of a shared link in local time, and sends no empty filter', async () => {
    setRouteQuery({ since: '2026-12-01T14:30:00Z' });
    const wrapper = await mountPage();
    expect(lastSearch().get('since')).toBe('2026-12-01T14:30:00Z');
    expect(control(wrapper, 'Modified since').element.value).toBe('2026-12-01T09:30');
    await control(wrapper, 'Modified since').setValue('');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(lastSearch().has('since')).toBe(false);
  });

  it('sends back unchanged the instants of controls left alone', async () => {
    // 01:30 on 1 November happens twice in New York; this is the second, in EST.
    // The other has seconds, which the control does not show.
    setRouteQuery({ since: '2026-11-01T06:30:00.000Z', until: '2026-12-01T14:30:15.250Z' });
    const wrapper = await mountPage();
    expect(control(wrapper, 'Modified since').element.value).toBe('2026-11-01T01:30');
    expect(control(wrapper, 'Modified before').element.value).toBe('2026-12-01T09:30');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(lastSearch().get('since')).toBe('2026-11-01T06:30:00.000Z');
    expect(lastSearch().get('until')).toBe('2026-12-01T14:30:15.250Z');
    await control(wrapper, 'Modified before').setValue('2026-12-01T09:45');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(lastSearch().get('since')).toBe('2026-11-01T06:30:00.000Z');
    expect(lastSearch().get('until')).toBe('2026-12-01T14:45:00.000Z');
  });
});
