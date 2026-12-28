import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeApi, type FakeApi } from '../test/fake-api';
import { subscribeAnnotationEvents, type AnnotationEvent, type LiveStatus } from './subscribe';

const headers = { 'content-type': 'text/event-stream' };

/** A stream that sends `body` and ends. */
const ending = (body: string): Response => new Response(body, { status: 200, headers });

/** A stream that sends `body` and then nothing, without ending. */
const silent = (body: string): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(body)),
    }),
    { status: 200, headers },
  );

const event = (kind: string, id: string, position?: number): string =>
  `event: annotation.${kind}\n${position === undefined ? '' : `id: ${position}\n`}data: {"id":"${id}"}\n\n`;

describe('subscribeAnnotationEvents', () => {
  let controller: AbortController;
  beforeEach(() => {
    setActivePinia(createPinia());
    controller = new AbortController();
  });
  afterEach(() => {
    controller.abort();
    vi.useRealTimers();
  });

  /** Answers each connection with the next response; the last one stays open. */
  function serve(...responses: (() => Response)[]): FakeApi {
    let n = 0;
    return installFakeApi(() => (responses[n++] ?? (() => silent('')))());
  }
  const positions = (api: FakeApi) => api.calls.map((c) => c.headers.get('last-event-id'));

  function subscribe(
    position: string | undefined,
    options: {
      reload?: () => Promise<string | undefined>;
      silenceMs?: number;
      retryMs?: number;
    } = {},
  ) {
    const seen: AnnotationEvent[] = [];
    const statuses: LiveStatus[] = [];
    void subscribeAnnotationEvents({
      uri: 'https://example.org/p',
      position,
      retryMs: 1,
      signal: controller.signal,
      onEvent: (e) => seen.push(e),
      onStatus: (s) => statuses.push(s),
      reload: () => Promise.reject(new Error('not expected')),
      ...options,
    });
    return { seen, statuses };
  }

  it('starts where the search says and resumes at the last position sent', async () => {
    const api = serve(
      () => ending(event('created', 'a', 3)),
      () => ending(': keepalive\nid: 5\n\n'),
    );
    const { seen, statuses } = subscribe('2');
    await vi.waitFor(() => expect(positions(api)).toEqual(['2', '3', '5']));
    expect(seen).toEqual([{ kind: 'created', id: 'a' }]);
    expect(statuses).toEqual(['connecting', 'open', 'retrying', 'open', 'retrying', 'open']);
    expect(api.calls[0]?.url.searchParams.get('uri')).toBe('https://example.org/p');
  });

  it('starts at the same position again when a connection ends before saying anything', async () => {
    const api = serve(
      () => ending(''),
      () => new Response(null, { status: 503 }),
    );
    subscribe('2');
    await vi.waitFor(() => expect(positions(api)).toEqual(['2', '2', '2']));
  });

  it('loads the document again when the server cannot resume, trying until it has', async () => {
    const api = serve(() => silent('event: reset\nid: 7\ndata: {}\n\n'));
    const reload = vi
      .fn<() => Promise<string | undefined>>()
      .mockRejectedValueOnce(new Error('unreachable'))
      .mockResolvedValue('9');
    const { seen } = subscribe('1000', { reload });
    await vi.waitFor(() => expect(positions(api)).toEqual(['1000', '9']));
    expect(reload).toHaveBeenCalledTimes(2);
    expect(api.calls[0]?.signal.aborted).toBe(true);
    expect(seen).toEqual([]);
  });

  it.each([
    ['no id', ''],
    ['an empty id', 'id: \n'],
  ])('forgets its position at a reset with %s', async (_, id) => {
    const api = serve(() => silent(`id: 100\n\nevent: reset\n${id}data: {}\n\n`));
    subscribe('99', { reload: () => Promise.resolve(undefined) });
    await vi.waitFor(() => expect(positions(api)).toEqual(['99', null]));
  });

  it('loads the document again once there is a position, when it began without one', async () => {
    const api = serve(() => silent(event('created', 'a') + event('created', 'b', 4)));
    const { seen } = subscribe(undefined, { reload: () => Promise.resolve('4') });
    await vi.waitFor(() => expect(positions(api)).toEqual([null, '4']));
    expect(seen.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('loads the document again when a connection without a position is lost', async () => {
    const api = serve(
      () => ending(event('created', 'a')),
      () => new Response(null, { status: 503 }),
    );
    const reload = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue('6');
    subscribe(undefined, { reload });
    await vi.waitFor(() => expect(positions(api)).toEqual([null, null, '6']));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('loads once and then resumes from ids when searches return no position', async () => {
    const api = serve(
      () => silent(event('created', 'a', 3)),
      () => ending(event('created', 'b', 4)),
    );
    const reload = vi.fn(() => Promise.resolve(undefined));
    const { seen } = subscribe(undefined, { reload });
    await vi.waitFor(() => expect(positions(api)).toEqual([null, '3', '4']));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(seen.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('loads the document again when connections keep ending at one position', async () => {
    const api = serve(
      () => ending(event('created', 'a', 3)),
      () => ending(': connected\n\n'),
      () => new Response(null, { status: 503 }),
      () => ending(': connected\n\n'),
      () => ending(': connected\n\n'),
    );
    const reload = vi.fn(() => Promise.resolve('8'));
    subscribe('2', { reload });
    // The refused one does not count.
    await vi.waitFor(() => expect(positions(api)).toEqual(['2', '3', '3', '3', '3', '8']));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not load again for connections that lasted, though nothing happened', async () => {
    vi.useFakeTimers();
    const api = installFakeApi(() => silent(': connected\n\n'));
    const reload = vi.fn(() => Promise.resolve('8'));
    subscribe('2', { reload, silenceMs: 40_000 });
    await vi.advanceTimersByTimeAsync(210_000);
    expect(api.calls.length).toBeGreaterThan(4);
    expect(reload).not.toHaveBeenCalled();
  });

  it('takes a silent connection for lost, and a keepalive for a sign of life', async () => {
    vi.useFakeTimers();
    let push: (text: string) => void = () => undefined;
    const api = serve(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              push = (text) => c.enqueue(new TextEncoder().encode(text));
            },
          }),
          { status: 200, headers },
        ),
    );
    const { statuses } = subscribe('2', { silenceMs: 1000 });
    await vi.advanceTimersByTimeAsync(900);
    push(': keepalive\n\n');
    await vi.advanceTimersByTimeAsync(900);
    expect(api.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(api.calls).toHaveLength(2);
    expect(api.calls[0]?.signal.aborted).toBe(true);
    expect(statuses.at(-1)).toBe('open');
  });

  it('says that it is retrying while it waits to connect again', async () => {
    vi.useFakeTimers();
    const api = serve(() => ending(': connected\n\n'));
    const { statuses } = subscribe('2', { retryMs: 1000 });
    await vi.advanceTimersByTimeAsync(500);
    expect(api.calls).toHaveLength(1);
    expect(statuses).toEqual(['connecting', 'open', 'retrying']);
  });

  it('waits longer each time a connection opens and fails at once', async () => {
    vi.useFakeTimers();
    const api = installFakeApi(() => ending(': connected\n\n'));
    subscribe('2', { retryMs: 1000, reload: () => Promise.resolve('2') });
    await vi.advanceTimersByTimeAsync(7500);
    // At 0, 1, 3 and 7 seconds.
    expect(api.calls).toHaveLength(4);
  });
});
