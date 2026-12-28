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

  describe('when a document has several pages', () => {
    /** Serves pages of `rows`, which are oldest first, calling `afterPage` when one has been read. */
    function servePages(rows: Annotation[], afterPage: (offset: number) => void) {
      return installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        const sorted = url.searchParams.get('order') === 'asc' ? rows : [...rows].reverse();
        const response = json({
          total: rows.length,
          items: sorted.slice(offset, offset + limit),
          position: '1',
        });
        afterPage(offset);
        return response;
      });
    }
    const many = () => Array.from({ length: 450 }, (_, i) => annotation(i));

    it('reads each annotation once', async () => {
      const rows = many();
      const api = servePages(rows, () => undefined);
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.all).toEqual([...rows].reverse());
      expect(api.calls).toHaveLength(3);
    });

    it('starts again when a deletion moves the pages, so that none is passed over', async () => {
      const rows = many();
      let deleted = false;
      servePages(rows, () => {
        if (!deleted) rows.splice(-5, 1);
        deleted = true;
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.all).toEqual([...rows].reverse());
    });

    it('leaves out the oldest when there are more than it reads', async () => {
      const rows = Array.from({ length: 10_001 }, (_, i) => annotation(i));
      servePages(rows, () => undefined);
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.all).toEqual(rows.slice(-9_951).reverse());
    });

    it('is not held up by annotations added meanwhile', async () => {
      const rows = many();
      const before = [...rows];
      const api = servePages(rows, () => {
        for (let i = 0; i < 20; i++) rows.push(annotation(rows.length));
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.problem).toBeUndefined();
      // The added ones come from the event stream.
      expect(store.all).toEqual(before.reverse());
      expect(api.calls).toHaveLength(3);
    });

    it.each([
      ['one', 5, 1],
      ['all', 0, 200],
    ])('goes on after a page that lacks %s deleted while it was read', async (_, at, count) => {
      const rows = many();
      let first = true;
      installFakeApi(({ url }) => {
        if (url.pathname !== '/x/search') return undefined;
        const offset = Number(url.searchParams.get('offset'));
        const total = rows.length;
        const items = rows.slice(offset, offset + 200);
        if (first) {
          items.splice(at, count);
          rows.splice(at, count);
        }
        first = false;
        return json({ total, items, position: '1' });
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.all).toEqual(rows);
    });

    it('gives up when they never stop moving', async () => {
      const rows = many();
      servePages(rows, (offset) => {
        if (offset === 0) rows.pop();
      });
      const store = useAnnotationsStore();
      await store.load([PAGE]);
      expect(store.problem?.detail ?? store.problem?.title).toMatch(/kept changing/);
      expect(store.all).toEqual([]);
    });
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
