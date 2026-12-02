import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import { API_KEY } from '../../api/client';
import { fakeApi, gate, json, type FakeApi } from '../../test/fake-api';
import { setRouteQuery } from '../../test/nuxt-imports';
import Applications from './index.vue';

const application = (decision: string) => ({
  id: `${decision === 'pending' ? 'a' : 'b'}aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
  userId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  displayName: `A ${decision} applicant`,
  created: '2026-11-16T02:00:00Z',
  decision,
});

describe('the applications list', () => {
  let api: FakeApi;
  let slow: ReturnType<typeof gate>;

  beforeEach(() => {
    setRouteQuery({});
    slow = gate();
    api = fakeApi(async ({ url }) => {
      await slow.wait();
      const decision = url.searchParams.get('decision') ?? 'pending';
      return json({ total: 1, items: [application(decision)] });
    });
  });

  it("keeps the previous list's decisions out of reach while the next list loads", async () => {
    const wrapper = mount(Applications, {
      global: { provide: { [API_KEY as symbol]: api.client } },
    });
    await flushPromises();
    const approve = () => wrapper.findAll('button').find((b) => b.text() === 'Approve');
    expect(approve()?.element.closest('[inert]')).toBeNull();

    slow.close();
    setRouteQuery({ decision: 'approved' });
    await flushPromises();
    expect(wrapper.text()).toContain('A pending applicant');
    expect(approve()?.element.closest('[inert]')).not.toBeNull();

    slow.open();
    await flushPromises();
    expect(wrapper.text()).toContain('A approved applicant');
    expect(wrapper.find('[inert]').exists()).toBe(false);
    wrapper.unmount();
  });
});
