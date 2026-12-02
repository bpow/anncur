import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, ref } from 'vue';
import { useRequest } from './request';

function harness(respond: (n: number) => Promise<{ data?: number; response: Response }>) {
  const source = ref(0);
  let request!: ReturnType<typeof useRequest<number>>;
  mount(
    defineComponent({
      setup() {
        request = useRequest(() => respond(source.value), [source]);
        return () => null;
      },
    }),
  );
  return { source, request: () => request };
}

describe('useRequest', () => {
  it('marks the previous data stale while the next run is pending', async () => {
    let release!: () => void;
    let hold = Promise.resolve();
    const { source, request } = harness(async (n) => {
      await hold;
      return { data: n, response: new Response() };
    });
    await flushPromises();
    expect(request().data.value).toBe(0);
    expect(request().stale.value).toBe(false);

    hold = new Promise((resolve) => (release = resolve));
    source.value = 1;
    await flushPromises();
    expect(request().data.value).toBe(0);
    expect(request().stale.value).toBe(true);
    release();
    await flushPromises();
    expect(request().data.value).toBe(1);
    expect(request().stale.value).toBe(false);
  });

  it('drops the previous data when a run fails', async () => {
    const { source, request } = harness((n) =>
      n > 0
        ? Promise.reject(new TypeError('network down'))
        : Promise.resolve({ data: n, response: new Response() }),
    );
    await flushPromises();
    source.value = 1;
    await flushPromises();
    expect(request().data.value).toBeNull();
    expect(request().problem.value).not.toBeNull();
  });
});
