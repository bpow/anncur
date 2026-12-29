import type { Annotation } from '@anncur/api-client';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';
import { createFakeGuest } from './guest/fake';
import { useAnnotationsStore } from './stores/annotations';
import { installFakeApi, json } from './test/fake-api';
import { useGuestSync } from './use-guest-sync';

const PAGE = 'https://example.org/page';
const IRI = 'https://annotations.test/annotations/11111111-1111-4111-8111-111111111111';

function annotation(target: Annotation['target'], created = '2026-10-30T08:00:00Z'): Annotation {
  return {
    '@context': 'http://www.w3.org/ns/anno.jsonld',
    id: IRI,
    type: 'Annotation',
    created,
    modified: created,
    body: { type: 'TextualBody', value: 'A note' },
    target,
  };
}

const original = {
  type: 'SpecificResource',
  source: PAGE,
  selector: { type: 'TextQuoteSelector', exact: 'original words' },
} as Annotation['target'];

describe('useGuestSync', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('anchors arrivals, re-anchors a changed target and withdraws deletions', async () => {
    const store = useAnnotationsStore();
    const guest = createFakeGuest({ document: { uri: PAGE, links: [] } });
    const scope = effectScope();
    scope.run(() => useGuestSync(guest, store));

    // Another user's annotation arrives over the event stream.
    store.applyEvent('created', IRI, annotation(original));
    await nextTick();
    expect(guest.log.value).toEqual(['anchor 1']);
    expect(guest.anchoring.value.get(IRI)).toBe('anchored');

    // An edit that leaves the target alone does not re-anchor.
    store.applyEvent('updated', IRI, annotation(original, '2026-10-30T09:00:00Z'));
    await nextTick();
    expect(guest.log.value).toEqual(['anchor 1']);

    // A repair by another user changes the target: anchored again with the repair.
    const repaired = {
      ...(original as object),
      anchoring: {
        state: 'repaired',
        repair: {
          selector: { type: 'TextQuoteSelector', exact: 'new words' },
          created: '2026-10-30T10:00:00Z',
        },
      },
    };
    store.applyEvent('updated', IRI, annotation(repaired as Annotation['target']));
    await nextTick();
    expect(guest.log.value).toEqual(['anchor 1', 'anchor 1']);

    // Deleted elsewhere: the highlight goes.
    store.applyEvent('deleted', '11111111-1111-4111-8111-111111111111');
    await nextTick();
    expect(guest.log.value).toEqual(['anchor 1', 'anchor 1', 'unanchor 1']);
    expect(guest.anchoring.value.has(IRI)).toBe(false);
    scope.stop();
  });

  it('asks the document that takes over an annotation when the one it was in closes', async () => {
    const FRAME = 'https://example.org/frame';
    installFakeApi(({ url }) =>
      url.pathname === '/x/search' ? json({ total: 1, items: [annotation(original)] }) : undefined,
    );
    const store = useAnnotationsStore();
    const guest = createFakeGuest({ document: { uri: PAGE, links: [] } });
    const asked: (string | undefined)[] = [];
    guest.anchor = (_, uri) => void asked.push(uri);
    const scope = effectScope();
    scope.run(() => useGuestSync(guest, store));
    await store.load([FRAME, PAGE]);
    await nextTick();
    await store.load([PAGE]);
    await nextTick();
    expect(asked).toEqual([FRAME, PAGE]);
    expect(guest.log.value).toEqual([]);
    scope.stop();
  });

  describe('when a page and its frame are one document', () => {
    const FRAME = 'https://example.org/frame';
    const repaired = {
      ...(original as object),
      selector: { type: 'TextQuoteSelector', exact: 'new words' },
    } as Annotation['target'];

    /** What the guest is asked, in order; an array is an `unanchor`, with its document if any. */
    function sync(store: ReturnType<typeof useAnnotationsStore>) {
      const guest = createFakeGuest({ document: { uri: PAGE, links: [] } });
      const asked: (string | undefined | string[])[] = [];
      guest.anchor = (_, uri) => void asked.push(uri);
      guest.unanchor = (ids, uri) => void asked.push([...ids, ...(uri ? [uri] : [])]);
      const scope = effectScope();
      scope.run(() => useGuestSync(guest, store));
      onTestFinished(() => scope.stop());
      return asked;
    }

    it('asks both to highlight what they share, and again when it is repaired', async () => {
      installFakeApi(({ url }) =>
        url.pathname === '/x/search'
          ? json({ total: 1, items: [annotation(original)] })
          : undefined,
      );
      const store = useAnnotationsStore();
      const asked = sync(store);
      await store.load([PAGE, FRAME]);
      await nextTick();
      expect(asked).toEqual([PAGE, FRAME]);
      store.applyEvent('updated', IRI, annotation(repaired), PAGE);
      await nextTick();
      expect(asked).toEqual([PAGE, FRAME, PAGE, FRAME]);
    });

    it.each([
      ['frame', FRAME, PAGE],
      ['page', PAGE, FRAME],
    ])('keeps both up to date when the %s has it first', async (_, first, second) => {
      installFakeApi(({ url }) =>
        url.pathname === '/x/search' ? json({ total: 0, items: [] }) : undefined,
      );
      const store = useAnnotationsStore();
      const asked = sync(store);
      await store.load([PAGE, FRAME]);
      store.applyEvent('created', IRI, annotation(original), first);
      await nextTick();
      store.applyEvent('created', IRI, annotation(original), second);
      await nextTick();
      expect(asked).toEqual([first, second]);
      store.applyEvent('updated', IRI, annotation(repaired), PAGE);
      await nextTick();
      expect(asked.slice(2).sort()).toEqual([FRAME, PAGE]);
    });

    it('has nothing kept for a frame that closes, and asks it anew when it opens again', async () => {
      installFakeApi(({ url }) =>
        url.pathname === '/x/search'
          ? json({ total: 1, items: [annotation(original)] })
          : undefined,
      );
      const store = useAnnotationsStore();
      const asked = sync(store);
      await store.load([PAGE, FRAME]);
      await nextTick();
      await store.load([PAGE]);
      await nextTick();
      expect(asked).toEqual([PAGE, FRAME, [IRI, FRAME]]);
      await store.load([PAGE, FRAME]);
      await nextTick();
      expect(asked).toEqual([PAGE, FRAME, [IRI, FRAME], FRAME]);
    });

    it('takes the highlight from one that no longer has it', async () => {
      let frameHas = true;
      const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
      installFakeApi(({ url }) => {
        const inFrame = url.searchParams.get('uri') === FRAME;
        if (url.pathname === '/x/events') {
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => void (inFrame && streams.push(controller)),
          });
          return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
        }
        if (url.pathname !== '/x/search') return undefined;
        const items = inFrame && !frameHas ? [] : [annotation(original)];
        return json({ total: items.length, items, position: '5' });
      });
      const store = useAnnotationsStore();
      const asked = sync(store);
      await store.load([PAGE, FRAME]);
      store.startLive([PAGE, FRAME]);
      onTestFinished(() => store.stopLive());
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      frameHas = false;
      streams[0]!.enqueue(new TextEncoder().encode('event: reset\ndata: {}\n\n'));
      await vi.waitFor(() => expect(asked).toEqual([PAGE, FRAME, [IRI, FRAME]]), { timeout: 3000 });
    });
  });

  it('says whether each annotation is public, and asks again when that changes', async () => {
    const store = useAnnotationsStore();
    const guest = createFakeGuest({ document: { uri: PAGE, links: [] } });
    const sent: { id: string; public: boolean | undefined }[][] = [];
    const anchor = guest.anchor.bind(guest);
    guest.anchor = (requests, uri) => {
      sent.push(requests.map(({ id, public: p }) => ({ id, public: p })));
      anchor(requests, uri);
    };
    const scope = effectScope();
    scope.run(() => useGuestSync(guest, store));

    store.applyEvent('created', IRI, annotation(original));
    await nextTick();
    // Shared with everyone: the same target, now public.
    store.applyEvent('updated', IRI, { ...annotation(original), public: true });
    await nextTick();
    expect(sent).toEqual([[{ id: IRI, public: false }], [{ id: IRI, public: true }]]);
    scope.stop();
  });
});
