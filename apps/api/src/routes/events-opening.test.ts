/**
 * What happens while an event stream opens, between its looking for the
 * page's document and its subscribing (ADR 0053). The lookup is held back
 * here to make that moment last. Runs against a listening server because
 * the stream never ends.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  alice,
  annotationOn,
  createTestContext,
  databaseUrl,
  type TestContext,
} from '../test/harness.js';

/** Holds back the answer of the next lookup of a page's document, once. */
const lookup = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  reached: (): void => undefined,
}));

vi.mock('../documents/service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../documents/service.js')>();
  return {
    ...actual,
    findDocumentIdByUri: async (...args: Parameters<typeof actual.findDocumentIdByUri>) => {
      const found = await actual.findDocumentIdByUri(...args);
      const { hold } = lookup;
      if (hold) {
        lookup.hold = undefined;
        lookup.reached();
        await hold;
      }
      return found;
    },
  };
});

const PAGE = 'https://example.org/annotated-for-the-first-time';
const path = `/x/events?uri=${encodeURIComponent(PAGE)}`;
const LD_JSON = { 'content-type': 'application/ld+json' };

describe.skipIf(!databaseUrl)('events while a stream opens', () => {
  let ctx: TestContext;
  let base: string;
  const controller = new AbortController();

  beforeAll(async () => {
    ctx = await createTestContext({ eventRetryMs: 20 });
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
    await ctx.as(alice, { method: 'GET', url: '/x/me' });
  });
  afterAll(async () => {
    controller.abort();
    await ctx.close();
  });

  /** `reached` resolves when the next lookup has its answer, which it gives once released. */
  function holdLookup(): { reached: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (lookup.reached = resolve));
    lookup.hold = new Promise<void>((resolve) => (release = resolve));
    return { reached, release: () => release() };
  }

  async function searchPosition(): Promise<number> {
    const res = await ctx.as(alice, {
      method: 'GET',
      url: `/x/search?uri=${encodeURIComponent(PAGE)}`,
    });
    return Number(res.json<{ position?: string }>().position ?? -1);
  }

  /** The id of the first annotation event the response carries. */
  async function firstEvent(res: Response): Promise<string> {
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('the stream ended');
      text += decoder.decode(value, { stream: true });
      const data = /^event: annotation\.\w+\n(?:id: \d+\n)?data: (.*)\n\n/m.exec(text);
      if (data) return (JSON.parse(data[1] as string) as { id: string }).id;
    }
  }

  it('ends a stream that was still opening when the server shut down', async () => {
    const other = await createTestContext();
    await other.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = other.app.server.address() as AddressInfo;
    const { reached, release } = holdLookup();
    // Like a proxy, it keeps the connection for another request.
    const agent = new http.Agent({ keepAlive: true });
    const ended = new Promise<void>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}${path}`, { agent }, (res) => {
          res.resume().on('end', resolve);
        })
        .on('error', reject);
    });
    await reached;
    const closing = other.close();
    // Long enough for the streams there are to have been ended.
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await ended;
    await closing;
    agent.destroy();
  });

  it('replays the annotation that made the document while the stream was opening', async () => {
    await expect.poll(searchPosition, { timeout: 5000 }).toBeGreaterThanOrEqual(0);
    const position = await searchPosition();

    const { reached, release } = holdLookup();
    const opening = fetch(base + path, {
      headers: {
        accept: 'text/event-stream',
        authorization: `Bearer ${await ctx.token(alice)}`,
        'last-event-id': String(position),
      },
      signal: controller.signal,
    });
    // The stream has found no document, and has not subscribed yet.
    await reached;

    const created = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, 'the first on its page'),
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id.split('/').pop();
    // The server has read the event, and handed it to the streams it had.
    await expect.poll(searchPosition, { timeout: 5000 }).toBeGreaterThan(position);
    release();

    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('no event arrived')), 3000),
    );
    expect(await Promise.race([firstEvent(await opening), timeout])).toBe(id);
  });

  async function openStreams(): Promise<number> {
    const res = await ctx.app.inject({ method: 'GET', url: '/metrics' });
    return Number(/^anncur_event_streams_open (\d+)/m.exec(res.body)?.[1] ?? -1);
  }

  it('lets go of a stream whose client left while it was opening', async () => {
    const before = await openStreams();
    const { reached, release } = holdLookup();
    const gone = new AbortController();
    const opening = fetch(base + path, {
      headers: { accept: 'text/event-stream', authorization: `Bearer ${await ctx.token(alice)}` },
      signal: gone.signal,
    });
    await reached;
    gone.abort();
    await opening.catch(() => undefined);
    // Long enough for the server to see the connection close.
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await openStreams()).toBe(before);
  });
});
