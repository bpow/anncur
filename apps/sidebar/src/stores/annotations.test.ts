import type { Annotation } from '@anncur/api-client';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeApi, json, problem, type Call } from '../test/fake-api';
import { useAnnotationsStore } from './annotations';

const PAGE = 'https://example.org/page';

function annotation(n: number, text = 'A note'): Annotation {
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld',
    id: `https://annotations.test/annotations/${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`,
    type: 'Annotation',
    created: '2026-10-31T08:00:00Z',
    body: { type: 'TextualBody', value: text },
    target: PAGE,
  };
}

/** An event stream the test writes to, as the server would. */
function openEventStream() {
  const encoder = new TextEncoder();
  let push: (text: string) => void = () => undefined;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(encoder.encode(text));
      },
      // What the server still sends to a connection given up goes nowhere.
      cancel() {
        push = () => undefined;
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
  return {
    response,
    at: (id: number) => push(`id: ${id}\n\n`),
    reset: () => push('event: reset\ndata: {}\n\n'),
    created(a: Annotation, id: number) {
      push(
        `event: annotation.created\nid: ${id}\ndata: ${JSON.stringify({ id: a.id.split('/').pop(), annotation: a })}\n\n`,
      );
    },
    evaluated(a: Annotation, evaluations: unknown, id: number) {
      push(
        `event: annotation.evaluated\nid: ${id}\ndata: ${JSON.stringify({ id: a.id.split('/').pop(), annotation: a, evaluations })}\n\n`,
      );
    },
  };
}

/** A response whose body arrives when the test says so. */
function delayed(body: unknown) {
  let send: () => void = () => undefined;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        send = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
          controller.close();
        };
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
  return { response, send };
}

describe('annotations store across sessions', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('does not refetch a shared annotation after the identity changes', async () => {
    const response = delayed([]);
    const api = installFakeApi(({ method }) =>
      method === 'PUT' ? response.response : json(annotation(1)),
    );
    const store = useAnnotationsStore();
    const sharing = store.share(annotation(1).id, []);
    await flushPromises();
    store.resetSession();
    response.send();
    await sharing;
    expect(api.calls.map((c) => c.method)).toEqual(['PUT']);
    expect(store.all).toEqual([]);
  });

  it("drops what an earlier session's stream delivers and subscribes again", async () => {
    const streams: ReturnType<typeof openEventStream>[] = [];
    const api = installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') return json({ total: 0, items: [], position: '0' });
      if (url.pathname === '/x/events') {
        const stream = openEventStream();
        streams.push(stream);
        return stream.response;
      }
      return undefined;
    });
    const events = (): Call[] => api.calls.filter((c) => c.url.pathname === '/x/events');
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    store.startLive([PAGE]);
    await flushPromises();
    const signedIn = streams[0];
    signedIn?.created(annotation(1, 'private'), 1);
    await flushPromises();
    expect(store.items.size).toBe(1);

    // Signing out: the stream opened with the old token is aborted, and
    // what still arrives on it is ignored.
    store.resetSession();
    expect(events()[0]?.signal.aborted).toBe(true);
    expect(store.items.size).toBe(0);
    signedIn?.created(annotation(2, 'private too'), 2);
    await flushPromises();
    expect(store.items.size).toBe(0);

    // The new session gets a stream of its own.
    expect(await store.load([PAGE])).toBe(true);
    store.startLive([PAGE]);
    await flushPromises();
    expect(events()).toHaveLength(2);
    expect(events()[1]?.signal.aborted).toBe(false);
  });

  it('follows a document from where its search says, and loads it again when it cannot', async () => {
    const streams: ReturnType<typeof openEventStream>[] = [];
    let found = [annotation(1), annotation(2)];
    let position = 5;
    const api = installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') {
        return json({ total: found.length, items: found, position: String(position) });
      }
      if (url.pathname !== '/x/events') return undefined;
      const stream = openEventStream();
      streams.push(stream);
      return stream.response;
    });
    const events = (): Call[] => api.calls.filter((c) => c.url.pathname === '/x/events');
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    store.startLive([PAGE]);
    await flushPromises();
    expect(events()[0]?.headers.get('last-event-id')).toBe('5');

    // The database was restored: one annotation is gone, another changed, without an event.
    found = [annotation(2, 'As in the backup')];
    position = 3;
    streams[0]?.reset();
    await vi.waitFor(() => expect(events()).toHaveLength(2), { timeout: 3000 });
    expect(events()[1]?.headers.get('last-event-id')).toBe('3');
    expect(store.all).toEqual(found);
    store.stopLive();
  });

  it('makes up for a first load that failed once the stream is up', async () => {
    let up = false;
    installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') {
        return up
          ? json({ total: 1, items: [annotation(1)], position: '5' })
          : problem(503, 'Service Unavailable');
      }
      if (url.pathname !== '/x/events') return undefined;
      const stream = openEventStream();
      if (!up) stream.at(5);
      up = true;
      return stream.response;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    expect(store.problem?.status).toBe(503);
    store.startLive([PAGE]);
    await vi.waitFor(() => expect(store.all).toHaveLength(1), { timeout: 3000 });
    expect(store.problem).toBeUndefined();
    store.stopLive();
  });

  it('keeps the error of one document when another is loaded again', async () => {
    const FRAME = 'https://example.org/frame';
    let frameFails = true;
    const streams = new Map<string | null, ReturnType<typeof openEventStream>>();
    const api = installFakeApi(({ url }) => {
      const uri = url.searchParams.get('uri');
      if (url.pathname === '/x/search') {
        if (uri === FRAME && frameFails) return problem(503, 'Service Unavailable');
        const found = [annotation(uri === FRAME ? 2 : 1)];
        return json({ total: 1, items: found, position: '5' });
      }
      if (url.pathname !== '/x/events') return undefined;
      const stream = openEventStream();
      streams.set(uri, stream);
      return stream.response;
    });
    const searches = (uri: string): number =>
      api.calls.filter(
        (c) => c.url.pathname === '/x/search' && c.url.searchParams.get('uri') === uri,
      ).length;
    const store = useAnnotationsStore();
    await store.load([PAGE, FRAME]);
    expect(store.all.map((a) => a.id)).toEqual([annotation(1).id]);
    expect(store.problem?.status).toBe(503);
    store.startLive([PAGE, FRAME]);
    await flushPromises();

    streams.get(PAGE)?.reset();
    await vi.waitFor(() => expect(searches(PAGE)).toBe(2), { timeout: 3000 });
    await flushPromises();
    expect(store.problem?.status).toBe(503);

    frameFails = false;
    streams.get(FRAME)?.at(5);
    await vi.waitFor(() => expect(store.all).toHaveLength(2), { timeout: 3000 });
    expect(store.problem).toBeUndefined();
    store.stopLive();
  });

  it('follows a document only once its first page is here, so that it is read once', async () => {
    const LATER = 'https://example.org/later';
    const slow = delayed({ total: 1, items: [annotation(1)], position: '5' });
    const api = installFakeApi(({ url }) => {
      if (url.pathname === '/x/events') return openEventStream().response;
      if (url.pathname !== '/x/search') return undefined;
      return url.searchParams.get('uri') === PAGE
        ? slow.response
        : json({ total: 0, items: [], position: '7' });
    });
    const asked = (path: string) =>
      api.calls
        .filter((c) => c.url.pathname === path)
        .map((c) => [c.url.searchParams.get('uri'), c.headers.get('last-event-id')]);
    const store = useAnnotationsStore();
    const first = store.load([PAGE]).then(() => store.startLive([PAGE]));
    await flushPromises();
    // A frame connects while the page's search is under way.
    await store.load([PAGE, LATER]);
    store.startLive([PAGE, LATER]);
    await flushPromises();
    expect(asked('/x/events')).toEqual([[LATER, '7']]);
    slow.send();
    await first;
    await flushPromises();
    expect(asked('/x/events')).toEqual([
      [LATER, '7'],
      [PAGE, '5'],
    ]);
    expect(asked('/x/search')).toHaveLength(2);
    store.stopLive();
  });

  it('does not wait for a document that cannot be loaded', async () => {
    const FRAME = 'https://example.org/frame';
    installFakeApi(({ url }) => {
      if (url.pathname !== '/x/search') return undefined;
      return url.searchParams.get('uri') === FRAME
        ? problem(400, 'Bad Request')
        : json({ total: 1, items: [annotation(1)], position: '5' });
    });
    const store = useAnnotationsStore();
    const loaded = store.load([PAGE, FRAME]);
    const waiting = expect(store.allLoaded(FRAME)).rejects.toThrow('Bad Request');
    expect(store.loadState).toBe('loading');
    await loaded;
    await waiting;
    expect(store.loadState).toBe('failed');
    expect(store.loadStateOf(PAGE)).toBe('complete');
    expect(store.loadStateOf(FRAME)).toBe('failed');
  });

  describe('when a document has several pages', () => {
    /** Newest first. */
    const many = (length = 450) => Array.from({ length }, (_, i) => annotation(length - i));
    /** The page of `rows` a search asks for; its cursor is the index to go on from. */
    function pageOf(rows: Annotation[], url: URL) {
      const from = Number(url.searchParams.get('after') ?? 0);
      const to = from + Number(url.searchParams.get('limit'));
      return {
        total: rows.length,
        items: rows.slice(from, to),
        position: '5',
        ...(to < rows.length ? { next: String(to) } : {}),
      };
    }
    const allLoaded = (store: ReturnType<typeof useAnnotationsStore>) =>
      vi.waitFor(() => expect(store.loadingOlder).toBeUndefined(), { timeout: 5000 });

    it('shows the newest at once, and then every other', async () => {
      const rows = many(10_001);
      const api = installFakeApi(({ url }) =>
        url.pathname === '/x/search' ? json(pageOf(rows, url)) : undefined,
      );
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.all).toEqual(rows.slice(0, 200));
      expect(store.loadingOlder).toEqual({ loaded: 200, total: 10_001 });
      await allLoaded(store);
      expect(store.all.map((a) => a.id)).toEqual(rows.map((a) => a.id));
      expect(api.calls).toHaveLength(51);
    });

    it('keeps what events have changed since the first page', async () => {
      const rows = many(203);
      const second = delayed(
        pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
      );
      const stream = openEventStream();
      installFakeApi(({ url }) => {
        if (url.pathname === '/x/events') return stream.response;
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      store.startLive([PAGE]);
      await flushPromises();
      // Neither has been loaded yet.
      const edited = annotation(3, 'Edited since');
      stream.created(edited, 6);
      store.applyEvent('deleted', annotation(2).id.split('/').pop() ?? '', undefined, PAGE);
      stream.created(annotation(900, 'New'), 7);
      await flushPromises();
      second.send();
      await allLoaded(store);
      expect(store.items.get(edited.id)).toEqual(edited);
      expect(store.items.has(annotation(2).id)).toBe(false);
      expect(store.items.has(annotation(1).id)).toBe(true);
      expect(store.items.has(annotation(900).id)).toBe(true);
      expect(store.all).toHaveLength(203);
      store.stopLive();
    });

    it('asks again for a page that fails, and says so meanwhile', async () => {
      const rows = many();
      let failures = 1;
      installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        if (url.searchParams.has('after') && failures-- > 0) {
          return problem(503, 'Service Unavailable');
        }
        return json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      await vi.waitFor(() => expect(store.problem?.status).toBe(503));
      expect(store.all).toHaveLength(200);
      await allLoaded(store);
      expect(store.all).toHaveLength(450);
      expect(store.problem).toBeUndefined();
    });

    it('stops waiting for a page that keeps failing, and still asks for it', async () => {
      vi.useFakeTimers();
      try {
        const rows = many();
        let fails = true;
        const api = installFakeApi(({ url }) => {
          if (url.pathname !== '/x/search') return undefined;
          return fails && url.searchParams.get('after') === '400'
            ? problem(500, 'Internal Server Error')
            : json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        const waiting = expect(store.allLoaded(PAGE)).rejects.toThrow('Internal Server Error');
        // The fifth failure comes after waits of 1, 2, 4 and 8 seconds.
        await vi.advanceTimersByTimeAsync(14_000);
        expect(store.loadStateOf(PAGE)).toBe('loading');
        expect(store.problem?.status).toBe(500);
        await vi.advanceTimersByTimeAsync(2000);
        await waiting;
        expect(store.loadStateOf(PAGE)).toBe('failed');
        expect(store.loadState).toBe('failed');
        expect(store.loadingOlder).toBeUndefined();
        expect(store.problem?.status).toBe(500);
        expect(store.all).toHaveLength(400);

        const asked = api.calls.length;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(api.calls.length).toBeGreaterThan(asked);
        expect(store.loadStateOf(PAGE)).toBe('failed');

        fails = false;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(store.loadStateOf(PAGE)).toBe('complete');
        expect(store.problem).toBeUndefined();
        expect(store.all).toHaveLength(450);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([403, 404])('asks again for a page answered with %i', async (status) => {
      const rows = many();
      let failures = 1;
      installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') && failures-- > 0
          ? problem(status, 'From a proxy')
          : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      await vi.waitFor(() => expect(store.problem?.status).toBe(status));
      await allLoaded(store);
      expect(store.loadStateOf(PAGE)).toBe('complete');
      expect(store.all).toHaveLength(450);
      expect(store.problem).toBeUndefined();
    });

    it('gives up a page that is not answered, and asks again', async () => {
      vi.useFakeTimers();
      try {
        const rows = many(300);
        let unanswered = 1;
        installFakeApi(({ url, signal }) => {
          if (url.pathname !== '/x/search') return undefined;
          if (!url.searchParams.has('after') || unanswered-- <= 0) return json(pageOf(rows, url));
          return new Promise<Response>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason as Error));
          });
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        await vi.advanceTimersByTimeAsync(74_000);
        expect(store.problem).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1500);
        expect(store.problem?.detail).toBe('The server did not answer in time.');
        await vi.advanceTimersByTimeAsync(1000);
        expect(store.loadStateOf(PAGE)).toBe('complete');
        expect(store.all).toHaveLength(300);
      } finally {
        vi.useRealTimers();
      }
    });

    it('loads in a browser without AbortSignal.any, and drops the request of a page left', async () => {
      // Inherited here, so that deleting it brings it back.
      Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true });
      try {
        const rows = many(300);
        const api = installFakeApi(({ url }) => {
          if (url.pathname !== '/x/search') return undefined;
          return url.searchParams.has('after')
            ? new Promise<Response>(() => undefined)
            : json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        expect(store.problem).toBeUndefined();
        expect(store.all).toHaveLength(200);
        await vi.waitFor(() => expect(api.calls).toHaveLength(2));
        expect(api.calls[1]!.signal.aborted).toBe(false);
        await store.load([]);
        expect(api.calls[1]!.signal.aborted).toBe(true);
      } finally {
        Reflect.deleteProperty(AbortSignal, 'any');
      }
    });

    it('keeps saying that a pass fails when the document is loaded again meanwhile', async () => {
      vi.useFakeTimers();
      try {
        const rows = many();
        const streams: ReturnType<typeof openEventStream>[] = [];
        installFakeApi(({ url }) => {
          if (url.pathname === '/x/events') {
            const stream = openEventStream();
            streams.push(stream);
            return stream.response;
          }
          if (url.pathname !== '/x/search') return undefined;
          return url.searchParams.has('after')
            ? problem(500, 'Internal Server Error')
            : json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        store.startLive([PAGE]);
        await vi.advanceTimersByTimeAsync(16_000);
        expect(store.loadStateOf(PAGE)).toBe('failed');
        streams[0]?.reset();
        await vi.advanceTimersByTimeAsync(1100);
        expect(streams).toHaveLength(2);
        expect(store.problem?.status).toBe(500);
        store.resetSession();
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops the error of a pass when the one that follows it succeeds', async () => {
      vi.useFakeTimers();
      try {
        const rows = many();
        const streams: ReturnType<typeof openEventStream>[] = [];
        const answers = [
          ...Array.from({ length: 3 }, () => problem(503, 'Service Unavailable')),
          problem(400, 'Bad Request'),
        ];
        installFakeApi(({ url }) => {
          if (url.pathname === '/x/events') {
            const stream = openEventStream();
            streams.push(stream);
            return stream.response;
          }
          if (url.pathname !== '/x/search') return undefined;
          const failure = url.searchParams.has('after') ? answers.shift() : undefined;
          return failure ?? json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        store.startLive([PAGE]);
        await vi.advanceTimersByTimeAsync(0);
        streams[0]!.reset();
        await vi.advanceTimersByTimeAsync(4000);
        // Loaded again by now, and the first pass still fails.
        expect(streams).toHaveLength(2);
        expect(store.problem?.status).toBe(503);
        // Its page is asked for once more after 7 seconds, and refused.
        await vi.advanceTimersByTimeAsync(4000);
        expect(answers).toHaveLength(0);
        expect(store.loadStateOf(PAGE)).toBe('complete');
        expect(store.all).toHaveLength(450);
        expect(store.problem).toBeUndefined();
        store.resetSession();
      } finally {
        vi.useRealTimers();
      }
    });

    it('takes a later version from a page over one read before it', async () => {
      const rows = many(201);
      const at = (text: string, minute: number): Annotation => ({
        ...annotation(1, text),
        modified: `2026-11-01T08:0${minute}:00.000Z`,
      });
      const [read, latest] = [at('As read', 1), at('Edited since', 2)];
      const second = delayed({
        ...pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
        items: [latest],
      });
      installFakeApi(({ url }) => {
        if (url.pathname.startsWith('/annotations/')) return json(read);
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      store.upsert(annotation(1), PAGE);
      await store.load([PAGE]);
      await store.fetch(read.id);
      expect(store.items.get(read.id)).toEqual(read);
      second.send();
      await allLoaded(store);
      expect(store.items.get(read.id)).toEqual(latest);
      // An answer that comes even later does not undo it either.
      expect((await store.fetch(read.id)).annotation).toEqual(read);
      expect(store.items.get(read.id)).toEqual(latest);
    });

    it('stops at a page the server refuses, until the document is loaded again', async () => {
      const rows = many();
      let refuses = true;
      const stream = openEventStream();
      const api = installFakeApi(({ url }) => {
        if (url.pathname === '/x/events') return stream.response;
        if (url.pathname !== '/x/search') return undefined;
        return refuses && url.searchParams.get('after') === '400'
          ? problem(400, 'Bad Request')
          : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      await expect(store.allLoaded(PAGE)).rejects.toThrow('Bad Request');
      expect(store.all).toHaveLength(400);
      expect(store.loadingOlder).toBeUndefined();
      expect(store.problem?.status).toBe(400);
      expect(api.calls).toHaveLength(3);

      refuses = false;
      store.startLive([PAGE]);
      await flushPromises();
      stream.reset();
      await vi.waitFor(() => expect(store.loadStateOf(PAGE)).toBe('complete'), { timeout: 3000 });
      expect(store.all).toHaveLength(450);
      expect(store.problem).toBeUndefined();
      store.stopLive();
    });

    it('goes on with the pass that follows when the server refuses a page of the first', async () => {
      const rows = many();
      let refuse: (response: Response) => void = () => undefined;
      const refused = new Promise<Response>((resolve) => (refuse = resolve));
      let olderPages = 0;
      const streams: ReturnType<typeof openEventStream>[] = [];
      installFakeApi(({ url }) => {
        if (url.pathname === '/x/events') {
          const stream = openEventStream();
          streams.push(stream);
          return stream.response;
        }
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') && olderPages++ === 0
          ? refused
          : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      store.startLive([PAGE]);
      await flushPromises();
      const loaded = expect(store.allLoaded(PAGE)).resolves.toBeUndefined();
      streams[0]?.reset();
      await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
      refuse(problem(400, 'Bad Request'));
      await loaded;
      expect(store.all).toHaveLength(450);
      expect(store.problem).toBeUndefined();
      store.stopLive();
    });

    describe('with evaluations', () => {
      const counts = (disagree: number) => ({
        current: { agree: 0, disagree },
        stale: { agree: 0, disagree: 0 },
      });
      const second = (rows: Annotation[], evaluations: unknown) =>
        delayed({
          ...pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
          evaluations,
        });

      it('takes the counts of an annotation read for an edit, but not of a deleted one', async () => {
        const rows = many(202);
        const [edited, deleted] = [annotation(1), annotation(2)];
        const page = second(rows, { [edited.id]: counts(1), [deleted.id]: counts(1) });
        const latest = annotation(1, 'As just read');
        installFakeApi(({ url }) => {
          if (url.pathname.startsWith('/annotations/')) return json(latest);
          if (url.pathname !== '/x/search') return undefined;
          return url.searchParams.has('after') ? page.response : json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        // Held from before, as when the document is loaded again.
        store.upsert(edited, PAGE);
        store.upsert(deleted, PAGE);
        await store.load([PAGE]);
        await store.fetch(edited.id);
        store.applyEvent('deleted', deleted.id.split('/').pop() ?? '', undefined, PAGE);
        page.send();
        await allLoaded(store);
        expect(store.items.get(edited.id)).toEqual(latest);
        expect(store.evaluationsOf(edited.id)).toEqual(counts(1));
        expect(store.items.has(deleted.id)).toBe(false);
        expect(store.evaluationsOf(deleted.id)).toBeUndefined();
      });

      it('keeps the counts of a later first page over those of an older pass', async () => {
        const rows = many(201);
        const oldest = annotation(1);
        const page = second(rows, { [oldest.id]: counts(1) });
        const streams: ReturnType<typeof openEventStream>[] = [];
        let searches = 0;
        installFakeApi(({ url }) => {
          if (url.pathname === '/x/events') {
            const stream = openEventStream();
            streams.push(stream);
            return stream.response;
          }
          if (url.pathname !== '/x/search') return undefined;
          if (url.searchParams.has('after')) return page.response;
          // Loaded again, the others are gone and the oldest is on the first page.
          return searches++ === 0
            ? json(pageOf(rows, url))
            : json({
                total: 1,
                items: [oldest],
                position: '6',
                evaluations: { [oldest.id]: counts(2) },
              });
        });
        const store = useAnnotationsStore();
        await store.load([PAGE]);
        store.startLive([PAGE]);
        await flushPromises();
        streams[0]?.reset();
        await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
        page.send();
        await vi.waitFor(() => expect(store.all).toHaveLength(1));
        expect(store.evaluationsOf(oldest.id)).toEqual(counts(2));
        store.stopLive();
      });
    });

    it('drops what is gone only when all has been loaded again', async () => {
      let rows = many();
      const kept = rows.filter((_, i) => i !== 5 && i < 300);
      const last = delayed(
        pageOf(kept, new URL('https://annotations.test/x/search?limit=200&after=200')),
      );
      const streams: ReturnType<typeof openEventStream>[] = [];
      installFakeApi(({ url }) => {
        if (url.pathname === '/x/events') {
          const stream = openEventStream();
          streams.push(stream);
          return stream.response;
        }
        if (url.pathname !== '/x/search') return undefined;
        return rows === kept && url.searchParams.has('after')
          ? last.response
          : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      await allLoaded(store);
      store.startLive([PAGE]);
      await flushPromises();

      rows = kept;
      streams[0]?.reset();
      await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
      expect(store.all).toHaveLength(450);
      last.send();
      await vi.waitFor(() =>
        expect(new Set(store.all.map((a) => a.id))).toEqual(new Set(rows.map((a) => a.id))),
      );
      store.stopLive();
    });

    it('goes on with the older ones when the document has to be loaded again meanwhile', async () => {
      const rows = many();
      const older = [200, 400].map((after) =>
        delayed(
          pageOf(rows, new URL(`https://annotations.test/x/search?limit=200&after=${after}`)),
        ),
      );
      const asked: (string | null)[] = [];
      const streams: ReturnType<typeof openEventStream>[] = [];
      installFakeApi(({ url }) => {
        if (url.pathname === '/x/events') {
          const stream = openEventStream();
          streams.push(stream);
          return stream.response;
        }
        if (url.pathname !== '/x/search') return undefined;
        const after = url.searchParams.get('after');
        asked.push(after);
        // The first pass waits for the test; the one that follows does not.
        const waits = after !== null && asked.filter((a) => a === after).length === 1;
        return waits ? older[Number(after) / 200 - 1]!.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      store.startLive([PAGE]);
      await flushPromises();
      let complete = false;
      void store.allLoaded(PAGE).then(() => (complete = true));

      streams[0]?.reset();
      await vi.waitFor(() => expect(streams).toHaveLength(2), { timeout: 3000 });
      expect(asked).toEqual([null, '200', null]);
      expect(complete).toBe(false);
      expect(store.loadState).toBe('loading');
      older[0]!.send();
      older[1]!.send();
      await vi.waitFor(() => expect(complete).toBe(true));
      expect(store.all).toHaveLength(450);
      // Read again from the start, for what the stream could not say.
      await vi.waitFor(() => expect(asked).toEqual([null, '200', null, '400', '200', '400']));
      store.stopLive();
    });

    it("is not stopped by an earlier session's load that registers late", async () => {
      const rows = many();
      const registered = delayed({});
      const second = delayed(
        pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
      );
      const api = installFakeApi(({ url }) => {
        if (url.pathname === '/x/documents') return registered.response;
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.get('after') === '200' ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      const doc = {
        uri: PAGE,
        links: [{ uri: '10.1000/xyz', relation: 'doi' as const }],
      };
      const earlier = store.load([PAGE], { register: [doc] });
      await flushPromises();
      store.resetSession();
      await store.load([PAGE]);
      registered.send();
      expect(await earlier).toBe(false);
      second.send();
      await allLoaded(store);
      expect(store.all).toHaveLength(450);
      expect(api.calls.filter((c) => c.url.pathname === '/x/search')).toHaveLength(3);
    });

    it('still shows what a frame that closes had too', async () => {
      const FRAME = 'https://example.org/frame';
      const rows = many();
      const second = delayed(
        pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
      );
      installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        if (url.searchParams.get('uri') === FRAME)
          return json({ total: 1, items: [annotation(100)] });
        return url.searchParams.get('after') === '200' ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE, FRAME]);
      await store.load([PAGE]);
      second.send();
      await allLoaded(store);
      expect(store.items.has(annotation(100).id)).toBe(true);
    });

    it.each([
      ['frame', 'page'],
      ['page', 'frame'],
    ])('keeps what the page has when a frame closes, the %s loading last', async (last) => {
      const FRAME = 'https://example.org/frame';
      const rows = many(300);
      const held = delayed(
        pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
      );
      const heldFor = last === 'frame' ? FRAME : PAGE;
      installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') && url.searchParams.get('uri') === heldFor
          ? held.response
          : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE, FRAME]);
      await flushPromises();
      held.send();
      await allLoaded(store);
      // The page keeps them, whichever loaded last.
      expect(store.rootsOf(PAGE)).toHaveLength(300);
      const extra = annotation(900);
      store.applyEvent('created', extra.id.split('/').pop() ?? '', extra, FRAME);
      store.applyEvent('created', extra.id.split('/').pop() ?? '', extra, PAGE);
      const own = annotation(901);
      store.applyEvent('created', own.id.split('/').pop() ?? '', own, FRAME);
      await store.load([PAGE]);
      expect(store.rootsOf(PAGE)).toHaveLength(301);
      expect(store.items.has(extra.id)).toBe(true);
      expect(store.items.has(own.id)).toBe(false);
    });

    it.each(['before', 'after'])(
      'keeps what has changed when a frame that had it too closes %s its page arrives',
      async (when) => {
        const FRAME = 'https://example.org/frame';
        const rows = many(300);
        const counts = (agree: number) => ({
          current: { agree, disagree: 0 },
          stale: { agree: 0, disagree: 0 },
        });
        const [edited, deleted] = [annotation(50, 'Edited since'), annotation(51)];
        const second = delayed({
          ...pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
          evaluations: { [edited.id]: counts(1) },
        });
        installFakeApi(({ url }) => {
          if (url.pathname !== '/x/search') return undefined;
          if (url.searchParams.get('uri') === FRAME) {
            return json({ total: 2, items: [annotation(50), deleted] });
          }
          return url.searchParams.has('after') ? second.response : json(pageOf(rows, url));
        });
        const store = useAnnotationsStore();
        await store.load([PAGE, FRAME]);
        const uuid = (a: Annotation) => a.id.split('/').pop() ?? '';
        store.applyEvent('updated', uuid(edited), edited, FRAME, counts(2));
        store.applyEvent('deleted', uuid(deleted), undefined, FRAME);
        if (when === 'before') await store.load([PAGE]);
        second.send();
        await allLoaded(store);
        if (when === 'after') await store.load([PAGE]);
        expect(store.all).toHaveLength(299);
        expect(store.items.get(edited.id)).toEqual(edited);
        expect(store.evaluationsOf(edited.id)).toEqual(counts(2));
        expect(store.items.has(deleted.id)).toBe(false);
      },
    );

    it('keeps a verdict given since the first page', async () => {
      const rows = many(201);
      const oldest = annotation(1);
      const counts = (agree: number) => ({
        current: { agree, disagree: 0 },
        stale: { agree: 0, disagree: 0 },
      });
      const second = delayed({
        ...pageOf(rows, new URL('https://annotations.test/x/search?limit=200&after=200')),
        items: [annotation(1, 'As the page has it')],
        evaluations: { [oldest.id]: counts(1) },
      });
      installFakeApi(({ url, method }) => {
        if (url.pathname.endsWith('/evaluations/mine')) return json({ verdict: 'agree' });
        if (url.pathname.endsWith('/evaluations') && method === 'GET') {
          return json({ summary: counts(2), items: [] });
        }
        if (url.pathname !== '/x/search') return undefined;
        return url.searchParams.has('after') ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      // Held from before, as when the document is loaded again.
      store.upsert(oldest, PAGE);
      await store.load([PAGE]);
      await store.evaluate(oldest.id, { verdict: 'agree' });
      second.send();
      await allLoaded(store);
      expect(store.evaluationsOf(oldest.id)?.current.agree).toBe(2);
      expect(store.items.get(oldest.id)?.body).toMatchObject({ value: 'As the page has it' });
    });

    it('stops when the page is left', async () => {
      const rows = many();
      const second = delayed(pageOf(rows, new URL('https://annotations.test/x/search?limit=200')));
      const api = installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        if (url.searchParams.get('uri') !== PAGE) return json({ total: 0, items: [] });
        return url.searchParams.has('after') ? second.response : json(pageOf(rows, url));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      await store.load(['https://example.org/next']);
      second.send();
      await flushPromises();
      expect(store.all).toEqual([]);
      expect(store.loadingOlder).toBeUndefined();
      expect(api.calls).toHaveLength(3);
    });
  });

  it('lists what two documents share under the first, and has it saved on both', async () => {
    const FRAME = 'https://example.org/frame';
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 1, items: [annotation(1)] }) : undefined,
    );
    const store = useAnnotationsStore();
    await store.load([PAGE, FRAME]);
    expect(store.rootsOf(PAGE)).toHaveLength(1);
    expect(store.rootsOf(FRAME)).toEqual([]);
    expect(store.savedOn(PAGE)).toHaveLength(1);
    expect(store.savedOn(FRAME)).toHaveLength(1);
    await store.load([PAGE]);
    expect(store.savedOn(FRAME)).toEqual([]);
  });

  it('lists what arrives for a frame first under the page, once the page has it too', async () => {
    const FRAME = 'https://example.org/frame';
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 0, items: [] }) : undefined,
    );
    const store = useAnnotationsStore();
    await store.load([PAGE, FRAME]);
    const shared = annotation(1);
    const uuid = shared.id.split('/').pop() ?? '';
    store.applyEvent('created', uuid, shared, FRAME);
    expect(store.rootsOf(FRAME)).toHaveLength(1);
    store.applyEvent('created', uuid, shared, PAGE);
    expect(store.rootsOf(PAGE)).toHaveLength(1);
    expect(store.rootsOf(FRAME)).toEqual([]);
  });

  it('says so when a document cannot be loaded again', async () => {
    const stream = openEventStream();
    let searches = 0;
    installFakeApi(({ url }) => {
      if (url.pathname === '/x/events') return stream.response;
      if (url.pathname !== '/x/search') return undefined;
      return searches++ === 0
        ? json({ total: 1, items: [annotation(1)], position: '5' })
        : problem(500, 'Internal Server Error');
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    store.startLive([PAGE]);
    await flushPromises();
    stream.reset();
    await vi.waitFor(() => expect(store.problem?.status).toBe(500), { timeout: 3000 });
    expect(store.all).toHaveLength(1);
    store.stopLive();
  });

  it('does not follow or load again a document that has gone from the page', async () => {
    const FRAME = 'https://example.org/frame';
    const frameSearch = delayed({ total: 1, items: [annotation(2)], position: '5' });
    const pageReload = delayed({ total: 1, items: [annotation(1)], position: '6' });
    const stream = openEventStream();
    let pageSearches = 0;
    const api = installFakeApi(({ url }) => {
      const uri = url.searchParams.get('uri');
      if (url.pathname === '/x/events') return uri === PAGE ? stream.response : undefined;
      if (url.pathname !== '/x/search') return undefined;
      if (uri === FRAME) return frameSearch.response;
      if (uri !== PAGE) return json({ total: 0, items: [], position: '5' });
      return pageSearches++ === 0
        ? json({ total: 1, items: [annotation(1)], position: '5' })
        : pageReload.response;
    });
    const events = (): Call[] => api.calls.filter((c) => c.url.pathname === '/x/events');
    const store = useAnnotationsStore();
    // The frame goes away while its first search is under way.
    const both = store.load([PAGE, FRAME]);
    await flushPromises();
    await store.load([PAGE]);
    store.startLive([PAGE]);
    frameSearch.send();
    await both;
    store.startLive([PAGE, FRAME]);
    await flushPromises();
    expect(events().map((c) => c.url.searchParams.get('uri'))).toEqual([PAGE]);
    expect(events()[0]?.signal.aborted).toBe(false);

    // The page is left while it is loaded again.
    stream.reset();
    await vi.waitFor(() => expect(pageSearches).toBe(2), { timeout: 3000 });
    await store.load(['https://example.org/next']);
    pageReload.send();
    await flushPromises();
    expect(store.all).toEqual([]);
    store.stopLive();
  });

  it("drops an earlier session's search and write that return after the reset", async () => {
    const search = delayed({ total: 1, items: [annotation(1, 'private')] });
    const created = delayed(annotation(2, 'mine'));
    installFakeApi(({ url, method }) => {
      if (url.pathname === '/x/search') return search.response;
      if (method === 'POST' && url.pathname === '/annotations/') return created.response;
      return undefined;
    });
    const store = useAnnotationsStore();
    const loading = store.load([PAGE]);
    const creating = store.create({ target: PAGE } as never, PAGE);
    await flushPromises();
    store.resetSession();
    search.send();
    created.send();
    expect(await loading).toBe(false);
    await creating;
    expect(store.items.size).toBe(0);
    expect(store.problem).toBeUndefined();
  });
});

describe('sharing a new annotation', () => {
  beforeEach(() => setActivePinia(createPinia()));

  const bob = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', kind: 'user' as const, name: 'Bob' };

  it('replaces the ACL and refetches the annotation', async () => {
    const a = annotation(1);
    const calls: Call[] = [];
    installFakeApi((call) => {
      calls.push(call);
      if (call.method === 'PUT' && call.url.pathname.endsWith('/acl')) return json([]);
      if (call.method === 'GET') return json({ ...a, public: true });
      return undefined;
    });
    const store = useAnnotationsStore();
    store.upsert(a, PAGE);
    await store.share(a.id, [{ principal: bob, permission: 'read' }]);
    expect(calls.map((c) => [c.method, c.url.pathname])).toEqual([
      ['PUT', `/x/annotations/${a.id.split('/').pop()}/acl`],
      ['GET', `/annotations/${a.id.split('/').pop()}`],
    ]);
    expect(calls[0]?.body).toEqual([{ principal: bob.id, permission: 'read' }]);
    expect(store.items.get(a.id)?.public).toBe(true);
  });

  it('keeps an annotation of a page the reader has left out of the list when it is shared', async () => {
    const EARLIER = 'https://example.org/earlier';
    const a = { ...annotation(1), target: EARLIER };
    const api = installFakeApi(({ method, url }) => {
      if (url.pathname === '/x/search') return json({ total: 0, items: [] });
      if (method === 'POST' && url.pathname === '/annotations/') return json(a, { status: 201 });
      if (method === 'PUT' && url.pathname.endsWith('/acl')) return json([]);
      if (method === 'GET') return json(a);
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    const created = await store.create({ target: EARLIER } as never, EARLIER);
    await store.share(created.annotation.id, [{ principal: bob, permission: 'read' }]);
    expect(api.calls.some((c) => c.method === 'PUT' && c.url.pathname.endsWith('/acl'))).toBe(true);
    expect([...store.items.keys()]).toEqual([]);
  });

  it('keeps an annotation out of the list when its frame closes while it is read again', async () => {
    const FRAME = 'https://example.org/frame';
    const a = { ...annotation(1), target: FRAME };
    const read = delayed(a);
    installFakeApi(({ method, url }) => {
      if (url.pathname === '/x/search') return json({ total: 0, items: [] });
      if (method === 'POST' && url.pathname === '/annotations/') return json(a, { status: 201 });
      if (method === 'PUT' && url.pathname.endsWith('/acl')) return json([]);
      if (method === 'GET') return read.response;
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE, FRAME]);
    const created = await store.create({ target: FRAME } as never, FRAME);
    expect([...store.items.keys()]).toEqual([a.id]);
    const sharing = store.share(created.annotation.id, [{ principal: bob, permission: 'read' }]);
    await flushPromises();
    await store.load([PAGE]);
    read.send();
    await sharing;
    expect([...store.items.keys()]).toEqual([]);
  });

  it('says the annotation was saved when sharing fails', async () => {
    installFakeApi(() => new Response(null, { status: 403, statusText: 'Forbidden' }));
    await expect(
      useAnnotationsStore().share(annotation(1).id, [{ principal: bob, permission: 'read' }]),
    ).rejects.toMatchObject({ problem: { title: 'Saved, but not shared: Forbidden' } });
  });
});

describe('registering documents on load', () => {
  beforeEach(() => setActivePinia(createPinia()));

  const withDoi = {
    uri: PAGE,
    links: [
      { uri: PAGE, relation: 'self' as const },
      { uri: '10.1000/xyz', relation: 'doi' as const },
    ],
  };

  it('registers a page that reports more than its URL before searching it', async () => {
    const api = installFakeApi(({ url }) => {
      if (url.pathname === '/x/documents') return json({}, { status: 201 });
      if (url.pathname === '/x/search') return json({ total: 0, items: [] });
      return undefined;
    });
    await useAnnotationsStore().load([PAGE], { register: [withDoi] });
    expect(api.calls.map((c) => c.url.pathname)).toEqual(['/x/documents', '/x/search']);
    expect(api.calls[0]?.body).toEqual({ uri: PAGE, links: withDoi.links });
  });

  it('does not register a page that reports only its URL', async () => {
    const api = installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 0, items: [] }) : undefined,
    );
    const onlySelf = { uri: PAGE, links: [{ uri: PAGE, relation: 'self' as const }] };
    await useAnnotationsStore().load([PAGE], { register: [onlySelf] });
    expect(api.calls.map((c) => c.url.pathname)).toEqual(['/x/search']);
  });

  it('still searches when registering fails', async () => {
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 1, items: [annotation(1)] }) : undefined,
    );
    const store = useAnnotationsStore();
    expect(await store.load([PAGE], { register: [withDoi] })).toBe(true);
    expect(store.items.size).toBe(1);
    expect(store.problem).toBeUndefined();
  });
});

describe('evaluations in the annotations store', () => {
  beforeEach(() => setActivePinia(createPinia()));

  const summary = (agree: number, disagree: number, stale = { agree: 0, disagree: 0 }) => ({
    current: { agree, disagree },
    stale,
  });
  const evaluationsPath = (a: Annotation) =>
    `/x/annotations/${a.id.split('/').pop() as string}/evaluations`;

  it('takes summaries from search, and updates and clears them from events', async () => {
    const streams: ReturnType<typeof openEventStream>[] = [];
    installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') {
        return json({
          total: 2,
          items: [annotation(1), annotation(2)],
          evaluations: { [annotation(1).id]: summary(2, 1) },
          position: '0',
        });
      }
      if (url.pathname === '/x/events') {
        const stream = openEventStream();
        streams.push(stream);
        return stream.response;
      }
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    expect(store.evaluationsOf(annotation(1).id)).toEqual(summary(2, 1));
    expect(store.evaluationsOf(annotation(2).id)).toBeUndefined();

    store.startLive([PAGE]);
    await flushPromises();
    streams[0]?.evaluated(annotation(2), summary(0, 1), 1);
    await flushPromises();
    expect(store.evaluationsOf(annotation(2).id)).toEqual(summary(0, 1));
    // The last evaluation withdrawn: nothing left to hold.
    streams[0]?.evaluated(annotation(2), summary(0, 0), 2);
    await flushPromises();
    expect(store.evaluationsOf(annotation(2).id)).toBeUndefined();

    store.remove(annotation(1).id);
    expect(store.evaluationsOf(annotation(1).id)).toBeUndefined();
  });

  it('takes the summary an update carries, and counts the events for open lists', async () => {
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 1, items: [annotation(1)] }) : undefined,
    );
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    // Shared with this reader, restored or edited: the update brings the evaluations along.
    const stale = summary(0, 0, { agree: 1, disagree: 0 });
    store.applyEvent('updated', 'unused', annotation(1, 'Edited'), PAGE, stale);
    expect(store.evaluationsOf(annotation(1).id)).toEqual(stale);
    expect(store.evaluationEvents.get(annotation(1).id)).toBe(1);
    // A comment changed: the same summary, and one more event.
    store.applyEvent('evaluated', 'unused', annotation(1, 'Edited'), PAGE, stale);
    expect(store.evaluationEvents.get(annotation(1).id)).toBe(2);
  });

  it("asks for the counts again after the reader's own edit of an evaluated annotation", async () => {
    const edited = annotation(1, 'Edited');
    const api = installFakeApi(({ url, method }) => {
      if (url.pathname === '/x/search') {
        return json({
          total: 2,
          items: [annotation(1), annotation(2)],
          evaluations: { [annotation(1).id]: summary(1, 0) },
        });
      }
      if (method === 'PUT') {
        return json(url.pathname.includes('00000001') ? edited : annotation(2, 'Edited'), {
          headers: { etag: '"2"' },
        });
      }
      if (url.pathname === evaluationsPath(edited)) {
        return json({ summary: summary(0, 0, { agree: 1, disagree: 0 }), items: [] });
      }
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    await store.update(edited.id, edited, '"1"');
    // An edit to one nobody evaluated asks for nothing.
    await store.update(annotation(2).id, annotation(2, 'Edited'), '"1"');
    await flushPromises();
    expect(api.calls.filter((c) => c.url.pathname.endsWith('/evaluations'))).toHaveLength(1);
    expect(store.evaluationsOf(edited.id)).toEqual(summary(0, 0, { agree: 1, disagree: 0 }));
  });

  it('keeps an event that arrives while the counts are being read', async () => {
    const held = delayed({ summary: summary(0, 0), items: [] });
    installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') return json({ total: 1, items: [annotation(1)] });
      if (url.pathname === evaluationsPath(annotation(1))) return held.response;
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    const loading = store.loadEvaluations(annotation(1).id);
    store.applyEvent('evaluated', 'unused', annotation(1), PAGE, summary(1, 0));
    held.send();
    await loading;
    expect(store.evaluationsOf(annotation(1).id)).toEqual(summary(1, 0));
  });

  it('keeps the counts of the latest of overlapping reads', async () => {
    const first = delayed({ summary: summary(1, 0), items: [] });
    const second = delayed({ summary: summary(2, 0), items: [] });
    const answers = [first.response, second.response];
    installFakeApi(({ url }) => {
      if (url.pathname === '/x/search') return json({ total: 1, items: [annotation(1)] });
      if (url.pathname === evaluationsPath(annotation(1))) return answers.shift();
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    const earlier = store.loadEvaluations(annotation(1).id);
    const later = store.loadEvaluations(annotation(1).id);
    second.send();
    await later;
    first.send();
    await earlier;
    expect(store.evaluationsOf(annotation(1).id)).toEqual(summary(2, 0));
  });

  it('evaluates the annotation as held, and brings the card up to date when that is refused', async () => {
    const held = { ...annotation(1), modified: '2026-11-01T08:00:00.000Z' };
    const edited = { ...annotation(1, 'Edited'), modified: '2026-11-02T08:00:00.000Z' };
    const api = installFakeApi(({ url, method }) => {
      if (url.pathname === '/x/search') return json({ total: 1, items: [held] });
      if (method === 'PUT') return problem(409, 'Conflict', 'the annotation has changed');
      if (url.pathname === evaluationsPath(held))
        return json({ summary: summary(0, 0), items: [] });
      if (url.pathname === `/annotations/${held.id.split('/').pop() as string}`)
        return json(edited);
      return undefined;
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    await expect(store.evaluate(held.id, { verdict: 'agree' })).rejects.toThrow(
      'the annotation has changed',
    );
    expect(api.calls.find((c) => c.method === 'PUT')?.body).toEqual({
      verdict: 'agree',
      annotationModified: held.modified,
    });
    expect(store.items.get(held.id)?.modified).toBe(edited.modified);
  });

  it('keeps what an event reported when the reload after a write then fails', async () => {
    const mine = (stale: boolean) => ({
      evaluator: { id: 'me' },
      verdict: 'agree' as const,
      annotationVersion: 1,
      stale,
      created: '2026-12-01T08:00:00Z',
      modified: '2026-12-01T08:00:00Z',
    });
    // The read after each write is held, then fails.
    let failRead: () => void = () => undefined;
    installFakeApi(({ url, method }) => {
      if (url.pathname === '/x/search') return json({ total: 1, items: [annotation(1)] });
      if (method === 'PUT') return json(mine(false));
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return new Promise<Response>((resolve) => {
        failRead = () => resolve(json({ status: 503, title: 'Unavailable' }, { status: 503 }));
      });
    });
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    const iri = annotation(1).id;

    // The author's edit arrives after the verdict was saved: it is of an earlier version now.
    const afterEdit = { ...summary(0, 0, { agree: 1, disagree: 0 }), mine: mine(true) };
    const saving = store.evaluate(iri, { verdict: 'agree' });
    await flushPromises();
    store.applyEvent('updated', 'unused', annotation(1, 'Edited'), PAGE, afterEdit);
    failRead();
    await saving;
    expect(store.evaluationsOf(iri)).toEqual(afterEdit);

    // Another reader's verdict arrives after the withdrawal: it is not taken for the reader's own.
    const afterWithdrawal = summary(0, 1);
    const withdrawing = store.withdrawEvaluation(iri);
    await flushPromises();
    store.applyEvent('evaluated', 'unused', annotation(1, 'Edited'), PAGE, afterWithdrawal);
    failRead();
    await withdrawing;
    expect(store.evaluationsOf(iri)).toEqual(afterWithdrawal);
  });

  it('forgets summaries when the identity changes', async () => {
    installFakeApi(({ url }) =>
      url.pathname === '/x/search'
        ? json({
            total: 1,
            items: [annotation(1)],
            evaluations: { [annotation(1).id]: summary(1, 0) },
          })
        : undefined,
    );
    const store = useAnnotationsStore();
    await store.load([PAGE]);
    store.resetSession();
    expect(store.evaluations.size).toBe(0);
  });
});
