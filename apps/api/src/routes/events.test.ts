/**
 * Server-sent events over LISTEN/NOTIFY: two subscribers with different
 * permissions see different events, and Last-Event-ID replays what a
 * subscriber missed, in pages and before live events. Runs against a listening server because the stream
 * never ends.
 */
import type { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_PRINCIPAL_ID } from '../db/index.js';
import { mergeDocuments } from '../documents/merge.js';
import { findDocumentIdByUri } from '../documents/service.js';
import {
  alice,
  annotationOn,
  bob,
  createGroup,
  createTestContext,
  databaseUrl,
  type TestContext,
  type TestUser,
} from '../test/harness.js';

const PAGE = 'https://example.org/live';
const path = `/x/events?uri=${encodeURIComponent(PAGE)}`;
const LD_JSON = { 'content-type': 'application/ld+json' };

interface SseEvent {
  event: string;
  id: string;
  data: {
    id: string;
    annotation?: { body?: { value: string } };
    evaluations?: {
      current: { agree: number; disagree: number };
      stale: { agree: number; disagree: number };
      mine?: { verdict: string };
    };
  };
}

interface Stream {
  next(timeoutMs?: number): Promise<SseEvent>;
  expectSilence(ms: number): Promise<void>;
  /** The last id the server sent, with an event or without. */
  position(): number;
  /** Resolves when the server ends the response. */
  ended: Promise<void>;
  close(): void;
}

async function openStream(
  base: string,
  path: string,
  token: string | undefined,
  lastEventId?: string,
): Promise<Stream> {
  const controller = new AbortController();
  const headers: Record<string, string> = { accept: 'text/event-stream' };
  if (token) headers['authorization'] = `Bearer ${token}`;
  if (lastEventId) headers['last-event-id'] = lastEventId;
  const res = await fetch(base + path, { headers, signal: controller.signal });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/event-stream');
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const queue: SseEvent[] = [];
  const waiters: ((e: SseEvent) => void)[] = [];
  let position = -1;
  let buffer = '';
  let onEnd: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    onEnd = resolve;
  });
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const fields: Record<string, string> = {};
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) continue;
            const colon = line.indexOf(':');
            fields[line.slice(0, colon)] = line.slice(colon + 1).trimStart();
          }
          if (fields['id'] !== undefined) position = Number(fields['id']);
          if (fields['data'] === undefined) continue;
          const event: SseEvent = {
            event: fields['event'] ?? 'message',
            id: fields['id'] ?? '',
            data: JSON.parse(fields['data'] ?? '{}') as SseEvent['data'],
          };
          const waiter = waiters.shift();
          if (waiter) waiter(event);
          else queue.push(event);
        }
      }
    } catch {
      // closed
    } finally {
      onEnd();
    }
  })();
  return {
    position: () => position,
    ended,
    next(timeoutMs = 5000) {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise<SseEvent>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no event arrived')), timeoutMs);
        waiters.push((e) => {
          clearTimeout(timer);
          resolve(e);
        });
      });
    },
    async expectSilence(ms) {
      await new Promise((r) => setTimeout(r, ms));
      expect(queue).toEqual([]);
    },
    close() {
      controller.abort();
    },
  };
}

describe.skipIf(!databaseUrl)('events', () => {
  let ctx: TestContext;
  let base: string;
  const streams: Stream[] = [];

  async function create(user: TestUser, text: string, grantPublic = false) {
    const res = await ctx.as(user, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, text),
    });
    expect(res.statusCode).toBe(201);
    const iri = res.json<{ id: string }>().id;
    const id = iri.split('/').pop() as string;
    if (grantPublic) {
      const grant = await ctx.as(user, {
        method: 'POST',
        url: `/x/annotations/${id}/acl`,
        payload: { principal: PUBLIC_PRINCIPAL_ID, permission: 'read' },
      });
      expect(grant.statusCode).toBe(201);
    }
    return { id, etag: res.headers['etag'] as string };
  }

  beforeAll(async () => {
    // Small replay pages, so a replay of a few events takes several.
    ctx = await createTestContext({ keepaliveMs: 200, replayPageSize: 2, eventRetryMs: 20 });
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const address = ctx.app.server.address();
    if (!address || typeof address === 'string') throw new Error('no address');
    base = `http://127.0.0.1:${address.port}`;
    // Log everybody in once so that users exist, then put bob in a group.
    await ctx.as(alice, { method: 'GET', url: '/x/me' });
    await ctx.as(bob, { method: 'GET', url: '/x/me' });
    await createGroup(ctx, 'reviewers', [bob]);
  });
  afterAll(async () => {
    for (const s of streams) s.close();
    await ctx.close();
  });

  it('delivers only the events each subscriber may read', async () => {
    const asAlice = await openStream(base, path, await ctx.token(alice));
    const asBob = await openStream(base, path, await ctx.token(bob));
    const anonymous = await openStream(base, path, undefined);
    streams.push(asAlice, asBob, anonymous);

    const secret = await create(alice, 'alice only');
    const aliceEvent = await asAlice.next();
    expect(aliceEvent.event).toBe('annotation.created');
    expect(aliceEvent.data.id).toBe(secret.id);
    expect(aliceEvent.data.annotation?.body?.value).toBe('alice only');

    const shared = await create(alice, 'for everyone', true);
    // The creation (private) is invisible to bob; the ACL change makes it an update he can see.
    expect((await asAlice.next()).event).toBe('annotation.created');
    expect((await asAlice.next()).event).toBe('annotation.updated');
    const bobEvent = await asBob.next();
    expect(bobEvent.event).toBe('annotation.updated');
    expect(bobEvent.data.id).toBe(shared.id);
    const anonEvent = await anonymous.next();
    expect(anonEvent.data.id).toBe(shared.id);

    const deleted = await ctx.as(alice, {
      method: 'DELETE',
      url: `/annotations/${shared.id}`,
      headers: { 'if-match': '*' },
    });
    expect(deleted.statusCode).toBe(204);
    const gone = await asBob.next();
    expect(gone.event).toBe('annotation.deleted');
    expect(gone.data).toEqual({ id: shared.id });
    expect((await asAlice.next()).event).toBe('annotation.deleted');
    expect((await anonymous.next()).event).toBe('annotation.deleted');

    await asBob.expectSilence(300);
    await anonymous.expectSilence(100);
    // A private creation is not sent to bob and the public; their position moves on regardless.
    await create(alice, 'alice only, too');
    const newest = await settled();
    for (const stream of [asBob, anonymous]) {
      await expect.poll(() => stream.position()).toBeGreaterThanOrEqual(newest);
      await stream.expectSilence(0);
    }
  });

  it('stops delivering to a subscriber whose membership is withdrawn, and ends at token expiry', async () => {
    const asBob = await openStream(base, path, await ctx.token(bob));
    streams.push(asBob);
    const reviewers = await ctx.db
      .selectFrom('groups')
      .select('principal_id')
      .where('name', '=', 'reviewers')
      .executeTakeFirstOrThrow();
    const shared = await create(alice, 'for reviewers');
    const grant = await ctx.as(alice, {
      method: 'POST',
      url: `/x/annotations/${shared.id}/acl`,
      payload: { principal: reviewers.principal_id, permission: 'read' },
    });
    expect(grant.statusCode).toBe(201);
    expect((await asBob.next()).data.id).toBe(shared.id);

    // Bob is removed from the group; the stream learns at its next
    // keepalive (200 ms here) and skips the edit.
    await ctx.db
      .deleteFrom('group_memberships')
      .where('group_id', '=', reviewers.principal_id)
      .execute();
    await new Promise((r) => setTimeout(r, 500));
    const edited = await ctx.as(alice, {
      method: 'PUT',
      url: `/annotations/${shared.id}`,
      headers: { ...LD_JSON, 'if-match': shared.etag },
      payload: annotationOn(PAGE, 'for reviewers, revised'),
    });
    expect(edited.statusCode).toBe(200);
    await asBob.expectSilence(400);

    // A stream outlives its token by one keepalive at most.
    const shortLived = await openStream(base, path, await ctx.token(alice, { expiresIn: '1s' }));
    streams.push(shortLived);
    await Promise.race([
      shortLived.ended,
      new Promise((_, reject) => setTimeout(() => reject(new Error('stream did not end')), 3000)),
    ]);
  });

  it('streams to an annotations:read token until it is revoked', async () => {
    const me = (await ctx.as(alice, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    const made = await ctx.as(alice, {
      method: 'POST',
      url: `/x/users/${me}/tokens`,
      payload: { name: 'reader', scopes: ['annotations:read'], expiresInDays: 1 },
    });
    expect(made.statusCode, made.body).toBe(201);
    const { id: tokenId, token } = made.json<{ id: string; token: string }>();
    const asToken = await openStream(base, `/x/events?uri=${encodeURIComponent(PAGE)}`, token);
    streams.push(asToken);

    const note = await create(alice, 'seen through a token');
    expect((await asToken.next()).data.id).toBe(note.id);

    const revoked = await ctx.as(alice, {
      method: 'DELETE',
      url: `/x/users/${me}/tokens/${tokenId}`,
    });
    expect(revoked.statusCode).toBe(204);
    await asToken.ended;
  });

  it('ignores other documents and replays from Last-Event-ID', async () => {
    const elsewhere = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent('https://example.org/other')}`,
      await ctx.token(alice),
    );
    streams.push(elsewhere);
    const first = await create(alice, 'first', true);
    const all = await openStream(base, '/x/events', await ctx.token(alice));
    streams.push(all);
    await create(alice, 'second', true);
    const seen = await all.next();
    expect(seen.data.annotation?.body?.value).toBe('second');
    await elsewhere.expectSilence(300);

    // A subscriber that missed everything since `first` was created gets it replayed.
    const createdEvent = await ctx.db
      .selectFrom('annotation_events')
      .select('id')
      .where('annotation_id', '=', first.id)
      .orderBy('id')
      .executeTakeFirstOrThrow();
    const late = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent(PAGE)}`,
      await ctx.token(bob),
      String(createdEvent.id),
    );
    streams.push(late);
    const replayed = await late.next();
    expect(replayed.event).toBe('annotation.updated');
    expect(replayed.data.id).toBe(first.id);
    const replayedToo = await late.next();
    expect(replayedToo.data.annotation?.body?.value).toBe('second');
  });

  it('tells a stream on the surviving page about annotations a merge moves to it', async () => {
    const kept = 'https://example.org/merge-kept';
    const moved = 'https://example.org/merge-moved';
    const onKept = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(kept, 'already here'),
    });
    expect(onKept.statusCode).toBe(201);
    const stream = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent(kept)}`,
      await ctx.token(alice),
    );
    streams.push(stream);
    const res = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(moved, 'moves over'),
    });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ id: string }>().id.split('/').pop() as string;
    const documentOf = async (uri: string) => (await findDocumentIdByUri(ctx.db, uri)) as string;
    await ctx.db
      .transaction()
      .execute(async (trx) =>
        mergeDocuments(trx, await documentOf(kept), [await documentOf(moved)], null),
      );
    const event = await stream.next();
    expect(event.event).toBe('annotation.updated');
    expect(event.data.id).toBe(id);
    expect(event.data.annotation?.body?.value).toBe('moves over');
  });

  /** Waits until the server's position is the newest event's id, and returns it. */
  async function settled(): Promise<number> {
    const { id } = await ctx.db
      .selectFrom('annotation_events')
      .select((eb) => eb.fn.max('id').as('id'))
      .executeTakeFirstOrThrow();
    await expect.poll(searchPosition, { timeout: 5000 }).toBeGreaterThanOrEqual(Number(id));
    return Number(id);
  }

  async function searchPosition(): Promise<number> {
    const res = await ctx.as(alice, {
      method: 'GET',
      url: `/x/search?uri=${encodeURIComponent(PAGE)}&limit=1`,
    });
    return Number(res.json<{ position?: string }>().position ?? -1);
  }

  /** The newest event id so far, and the events after it once `make` has run and they are settled. */
  async function eventsAfter(make: () => Promise<unknown>) {
    const before = await ctx.db
      .selectFrom('annotation_events')
      .select((eb) => eb.fn.max('id').as('id'))
      .executeTakeFirstOrThrow();
    const from = Number(before.id ?? 0);
    await make();
    await settled();
    const rows = await ctx.db
      .selectFrom('annotation_events')
      .selectAll()
      .where('id', '>', String(from) as never)
      .orderBy('id')
      .execute();
    return { from, events: rows.map((r) => ({ ...r, id: Number(r.id) })) };
  }

  async function collect(stream: Stream, n: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await stream.next()).data.id);
    return ids;
  }

  it('replays every missed event, page after page, then delivers live ones', async () => {
    const { from, events } = await eventsAfter(async () => {
      for (const text of ['r1', 'r2', 'r3', 'r4', 'r5']) await create(alice, text);
    });
    expect(events).toHaveLength(5);
    const stream = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent(PAGE)}`,
      await ctx.token(alice),
      String(from),
    );
    streams.push(stream);
    expect(await collect(stream, 5)).toEqual(events.map((e) => e.annotation_id));
    // The replay ends with its window's newest id, and live events follow it.
    const live = await create(alice, 'r6');
    const next = await stream.next();
    expect(next.data.id).toBe(live.id);
    await stream.expectSilence(200);
  });

  it('reports an evaluation to those who may read the annotation, live and replayed', async () => {
    const secret = await create(alice, 'evaluated in private');
    const shared = await create(alice, 'evaluated in public', true);
    const asAlice = await openStream(base, path, await ctx.token(alice));
    const asBob = await openStream(base, path, await ctx.token(bob));
    const anonymous = await openStream(base, path, undefined);
    streams.push(asAlice, asBob, anonymous);

    const { from } = await eventsAfter(async () => {
      const made = await ctx.as(bob, {
        method: 'PUT',
        url: `/x/annotations/${shared.id}/evaluations/mine`,
        payload: { verdict: 'disagree', comment: 'Check the zygosity.' },
      });
      expect(made.statusCode).toBe(200);
    });
    for (const stream of [asAlice, asBob, anonymous]) {
      const event = await stream.next();
      expect(event.event).toBe('annotation.evaluated');
      expect(event.data.id).toBe(shared.id);
      expect(event.data.annotation?.body?.value).toBe('evaluated in public');
      expect(event.data.evaluations).toMatchObject({
        current: { agree: 0, disagree: 1 },
        stale: { agree: 0, disagree: 0 },
      });
      // Each subscriber gets the summary as they would read it.
      expect(event.data.evaluations?.mine?.verdict).toBe(stream === asBob ? 'disagree' : undefined);
    }

    // An evaluation of an annotation only its creator reads reaches nobody else: put it
    // there directly, since nobody else could make one.
    const bobId = (await ctx.as(bob, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    await ctx.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('evaluations')
        .values({
          annotation_id: secret.id,
          user_id: bobId,
          verdict: 'agree',
          annotation_version: 1,
        })
        .execute();
      const document = await trx
        .selectFrom('annotations')
        .select('document_id')
        .where('id', '=', secret.id)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('annotation_events')
        .values({
          annotation_id: secret.id,
          document_id: document.document_id,
          kind: 'evaluated',
          actor_id: bobId,
        })
        .execute();
    });
    expect((await asAlice.next()).data.id).toBe(secret.id);
    await asBob.expectSilence(200);
    await anonymous.expectSilence(0);

    // An update carries the summary too: here the edit makes bob's verdict stale.
    const edited = await ctx.as(alice, {
      method: 'PUT',
      url: `/annotations/${shared.id}`,
      headers: { ...LD_JSON, 'if-match': '*' },
      payload: annotationOn(PAGE, 'evaluated in public, edited'),
    });
    expect(edited.statusCode).toBe(200);
    for (const stream of [asAlice, asBob, anonymous]) {
      const event = await stream.next();
      expect(event.event).toBe('annotation.updated');
      expect(event.data.evaluations).toMatchObject({
        current: { agree: 0, disagree: 0 },
        stale: { agree: 0, disagree: 1 },
      });
    }

    // Withdrawing is reported too, with nothing left to count.
    const withdrawn = await ctx.as(bob, {
      method: 'DELETE',
      url: `/x/annotations/${shared.id}/evaluations/mine`,
    });
    expect(withdrawn.statusCode).toBe(204);
    const gone = await asBob.next();
    expect(gone.event).toBe('annotation.evaluated');
    expect(gone.data.evaluations).toEqual({
      current: { agree: 0, disagree: 0 },
      stale: { agree: 0, disagree: 0 },
    });

    // A subscriber who was away replays the shared annotation's three events and not the
    // private one's. Each carries the counts as they are now: none, without a query apiece.
    const replayed = await openStream(base, path, undefined, String(from));
    streams.push(replayed);
    const missed = [await replayed.next(), await replayed.next(), await replayed.next()];
    expect(missed.map((e) => e.event)).toEqual([
      'annotation.evaluated',
      'annotation.updated',
      'annotation.evaluated',
    ]);
    for (const event of missed) {
      expect(event.data.id).toBe(shared.id);
      expect(event.data.evaluations).toEqual({
        current: { agree: 0, disagree: 0 },
        stale: { agree: 0, disagree: 0 },
      });
    }
    await replayed.expectSilence(200);
  });

  it('reports zero counts with an update to an annotation nobody evaluated', async () => {
    const quiet = await create(alice, 'never evaluated', true);
    const stream = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent(PAGE)}`,
      await ctx.token(bob),
    );
    streams.push(stream);
    const edited = await ctx.as(alice, {
      method: 'PUT',
      url: `/annotations/${quiet.id}`,
      headers: { ...LD_JSON, 'if-match': '*' },
      payload: annotationOn(PAGE, 'never evaluated, edited'),
    });
    expect(edited.statusCode).toBe(200);
    const event = await stream.next();
    expect(event.event).toBe('annotation.updated');
    expect(event.data.evaluations).toEqual({
      current: { agree: 0, disagree: 0 },
      stale: { agree: 0, disagree: 0 },
    });
  });

  it('delivers what is committed while a replay waits, after the replay', async () => {
    const { from, events } = await eventsAfter(async () => {
      for (const text of ['h1', 'h2', 'h3', 'h4']) await create(alice, text);
    });
    let held: Stream | undefined;
    // The replay waits on this lock, and so does the creation made meanwhile.
    let made: Promise<{ id: string }> | undefined;
    await ctx.db.transaction().execute(async (trx) => {
      await sql`lock table annotation_events in access exclusive mode`.execute(trx);
      held = await openStream(base, path, await ctx.token(alice), String(from));
      made = create(alice, 'h5');
      await expect.poll(waitingForLocks, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
    });
    streams.push(held as unknown as Stream);
    const { id } = await (made as unknown as Promise<{ id: string }>);
    const ids = await collect(held as unknown as Stream, 5);
    expect(ids).toEqual([...events.map((e) => e.annotation_id), id]);
  });

  async function waitingForLocks(): Promise<number> {
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`.execute(ctx.db);
    return rows[0]?.n ?? 0;
  }

  /** Records an update of the annotation as a write does: something first, then the event. */
  async function recordUpdate(db: TestContext['db'], id: string): Promise<void> {
    await db
      .updateTable('annotations')
      .set({ updated_at: new Date() })
      .where('id', '=', id)
      .execute();
    const row = await db
      .selectFrom('annotations')
      .select('document_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    await db
      .insertInto('annotation_events')
      .values({ annotation_id: id, document_id: row.document_id, kind: 'updated' })
      .execute();
  }

  describe('without gaps (ADR 0053)', () => {
    it('delivers an event committed after one with a higher id, live and on resuming', async () => {
      const late = await create(alice, 'commits late');
      const start = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(start));
      streams.push(stream);
      let resumeFrom = -1;
      await ctx.db.transaction().execute(async (trx) => {
        await recordUpdate(trx, late.id);
        const early = await create(alice, 'commits first');
        expect((await stream.next()).data.id).toBe(early.id);
        // The position stays below the event still to come, however long that takes.
        await stream.expectSilence(300);
        resumeFrom = stream.position();
        expect(resumeFrom).toBe(start);
      });
      expect((await stream.next()).data.id).toBe(late.id);
      const newest = await settled();
      await expect.poll(() => stream.position()).toBe(newest);

      const resumed = await openStream(base, path, await ctx.token(alice), String(resumeFrom));
      streams.push(resumed);
      expect(await collect(resumed, 2)).toContain(late.id);
    });

    it('does not take a transaction that began last for one that has ended', async () => {
      const [first, last] = [
        await create(alice, 'begins first'),
        await create(alice, 'begins last'),
      ];
      const start = await settled();
      let began: () => void = () => undefined;
      const firstBegan = new Promise<void>((resolve) => (began = resolve));
      let go: () => void = () => undefined;
      const lastRecorded = new Promise<void>((resolve) => (go = resolve));
      const firstDone = ctx.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('annotations')
          .set({ updated_at: new Date() })
          .where('id', '=', first.id)
          .execute();
        began();
        await lastRecorded;
        await recordUpdate(trx, first.id);
      });
      await firstBegan;
      await ctx.db.transaction().execute(async (trx) => {
        // The highest transaction id there is, on the lowest event id.
        await recordUpdate(trx, last.id);
        go();
        await firstDone;
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(await searchPosition()).toBe(start);
      });
      await settled();
    });

    it('moves on past an id that was rolled back', async () => {
      const note = await create(alice, 'kept');
      await ctx.db
        .transaction()
        .execute(async (trx) => {
          await recordUpdate(trx, note.id);
          throw new Error('changed my mind');
        })
        .catch(() => undefined);
      await create(alice, 'after the gap');
      await settled();
    });

    it('misses nothing when many writers commit in any order', async () => {
      const notes = await Promise.all(Array.from({ length: 6 }, (_, i) => create(alice, `w${i}`)));
      const { from, events } = await eventsAfter(async () => {
        const stream = await openStream(base, path, await ctx.token(alice));
        streams.push(stream);
        await Promise.all(
          notes.map(async ({ id }, i) => {
            for (let n = 0; n < 15; n++) {
              await ctx.db.transaction().execute(async (trx) => {
                await recordUpdate(trx, id);
                await new Promise((r) => setTimeout(r, ((i * 7 + n * 5) % 6) * 4));
              });
            }
          }),
        );
        const seen = await collect(stream, 90);
        for (const { id } of notes) expect(seen.filter((s) => s === id)).toHaveLength(15);
      });
      const replayed = await openStream(base, path, await ctx.token(alice), String(from));
      streams.push(replayed);
      expect(await collect(replayed, 90)).toEqual(events.map((e) => e.annotation_id));
    });

    it('goes on while the listening connection is down', async () => {
      const stream = await openStream(base, path, await ctx.token(alice));
      streams.push(stream);
      await sql`
        select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and application_name = 'anncur-events'`.execute(ctx.db);
      const during = await create(alice, 'nobody listens');
      expect((await stream.next()).data.id).toBe(during.id);
    });

    it('returns with a search the position to follow it from', async () => {
      await settled();
      const position = await searchPosition();
      const between = await create(alice, 'between the search and the stream');
      const stream = await openStream(base, path, await ctx.token(alice), String(position));
      streams.push(stream);
      expect((await stream.next()).data.id).toBe(between.id);
      const unknown = await ctx.as(alice, {
        method: 'GET',
        url: `/x/search?uri=${encodeURIComponent('https://example.org/never-seen')}`,
      });
      expect(unknown.json<{ position?: string }>().position).toMatch(/^\d+$/);
    });

    it('says where it is as soon as it opens', async () => {
      const newest = await settled();
      const stream = await openStream(base, path, await ctx.token(alice));
      streams.push(stream);
      await expect.poll(() => stream.position(), { timeout: 150 }).toBe(newest);
    });

    it('ends the stream when an event cannot be delivered, so that the client gets it again', async () => {
      const note = await create(alice, 'hard to read');
      const start = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(start));
      streams.push(stream);
      await sql`alter table acl rename to acl_away`.execute(ctx.db);
      try {
        await recordUpdate(ctx.db, note.id);
        await stream.ended;
      } finally {
        await sql`alter table acl_away rename to acl`.execute(ctx.db);
      }
      const resumed = await openStream(
        base,
        path,
        await ctx.token(alice),
        String(stream.position()),
      );
      streams.push(resumed);
      expect((await resumed.next()).data.id).toBe(note.id);
    });

    it('ends its streams when the server shuts down, so that clients go elsewhere', async () => {
      const other = await createTestContext();
      await other.app.listen({ port: 0, host: '127.0.0.1' });
      const { port } = other.app.server.address() as AddressInfo;
      const stream = await openStream(`http://127.0.0.1:${port}`, path, await other.token(alice));
      await other.close();
      await stream.ended;
    });

    it('tells a client from before a restore to start again, and goes on from there', async () => {
      const newest = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(newest + 1000));
      streams.push(stream);
      const reset = await stream.next();
      expect(reset.event).toBe('reset');
      expect(Number(reset.id)).toBe(newest);
      const note = await create(alice, 'after the restore');
      expect((await stream.next()).data.id).toBe(note.id);
    });

    it('does not replay a deletion undone since', async () => {
      const note = await create(alice, 'deleted and restored');
      const start = await settled();
      const gone = await ctx.as(alice, {
        method: 'DELETE',
        url: `/annotations/${note.id}`,
        headers: { 'if-match': note.etag },
      });
      expect(gone.statusCode).toBe(204);
      const restored = await ctx.as(alice, {
        method: 'POST',
        url: '/x/annotations/bulk-restore',
        payload: { ids: [note.id] },
      });
      expect(restored.statusCode).toBe(200);
      const stream = await openStream(base, path, await ctx.token(alice), String(start));
      streams.push(stream);
      expect(await stream.next()).toMatchObject({
        event: 'annotation.updated',
        data: { id: note.id },
      });
    });

    it('does not deliver a deletion that comes late, after the restoring', async () => {
      const note = await create(alice, 'still there');
      const { document_id } = await ctx.db
        .selectFrom('annotations')
        .select('document_id')
        .where('id', '=', note.id)
        .executeTakeFirstOrThrow();
      const start = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(start));
      streams.push(stream);
      await expect.poll(() => stream.position()).toBe(start);
      await ctx.db
        .insertInto('annotation_events')
        .values({ annotation_id: note.id, document_id, kind: 'deleted' })
        .execute();
      const next = await create(alice, 'comes after it');
      expect(await stream.next()).toMatchObject({
        event: 'annotation.created',
        data: { id: next.id },
      });
    });

    // The last two take the events of the tests before them away.
    it('tells open streams to load again when only the last events are lost', async () => {
      const start = await settled();
      const lost: { id: string }[] = [];
      for (const text of ['kept', 'lost']) lost.push(await create(alice, text));
      const newest = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(start));
      streams.push(stream);
      expect(await collect(stream, 2)).toEqual(lost.map((a) => a.id));
      // As after a failover to a server that lacked the last event. Nothing is notified.
      await ctx.db
        .deleteFrom('annotation_events')
        .where('id', '=', String(newest) as never)
        .execute();
      await sql`notify annotation_events`.execute(ctx.db);
      expect((await stream.next()).event).toBe('reset');
      await stream.ended;
      // An empty id, which reads as 0 here: the client is to forget the one it had.
      expect(stream.position()).toBe(0);
    });

    it('starts over when the database goes back to an earlier state while it runs', async () => {
      await create(alice, 'lost with the last events');
      const before = await settled();
      const stream = await openStream(base, path, await ctx.token(alice), String(before));
      streams.push(stream);
      await sql`truncate annotation_events restart identity`.execute(ctx.db);
      await create(alice, 'has an id used before');
      await stream.ended;
      const newest = await settled();
      expect(newest).toBeLessThan(before);
      expect(await searchPosition()).toBe(newest);

      const resumed = await openStream(base, path, await ctx.token(alice), String(before));
      streams.push(resumed);
      expect((await resumed.next()).event).toBe('reset');
      const note = await create(alice, 'live again');
      expect((await resumed.next()).data.id).toBe(note.id);
    });
  });
});
