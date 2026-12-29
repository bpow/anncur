/**
 * Server-sent events over LISTEN/NOTIFY: two subscribers with different
 * permissions see different events, and Last-Event-ID replays what a
 * subscriber missed, in pages and before live events. Runs against a listening server because the stream
 * never ends.
 */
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
  /** Ids of id-only blocks: events the server skipped for this subscriber. */
  skipped: string[];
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
  const skipped: string[] = [];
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
          if (block.startsWith(':')) continue;
          const fields: Record<string, string> = {};
          for (const line of block.split('\n')) {
            const colon = line.indexOf(':');
            fields[line.slice(0, colon)] = line.slice(colon + 1).trimStart();
          }
          if (fields['data'] === undefined) {
            if (fields['id'] !== undefined) skipped.push(fields['id']);
            continue;
          }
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
    skipped,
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
    ctx = await createTestContext({ keepaliveMs: 200, replayPageSize: 2 });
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
    const path = `/x/events?uri=${encodeURIComponent(PAGE)}`;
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
    // The private creation was skipped for bob and the public: their ids moved on regardless.
    expect(asBob.skipped.length).toBeGreaterThan(0);
    expect(anonymous.skipped.length).toBeGreaterThan(0);
    expect(asAlice.skipped).toEqual([]);
  });

  it('stops delivering to a subscriber whose membership is withdrawn, and ends at token expiry', async () => {
    const path = `/x/events?uri=${encodeURIComponent(PAGE)}`;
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
    const before = asBob.skipped.length;
    const edited = await ctx.as(alice, {
      method: 'PUT',
      url: `/annotations/${shared.id}`,
      headers: { ...LD_JSON, 'if-match': shared.etag },
      payload: annotationOn(PAGE, 'for reviewers, revised'),
    });
    expect(edited.statusCode).toBe(200);
    await asBob.expectSilence(400);
    expect(asBob.skipped.length).toBeGreaterThan(before);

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
    expect(Number(replayed.id)).toBeGreaterThan(Number(createdEvent.id));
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

  /** The newest event id so far, and the events after it once `make` has run. */
  async function eventsAfter(make: () => Promise<unknown>) {
    const before = await ctx.db
      .selectFrom('annotation_events')
      .select((eb) => eb.fn.max('id').as('id'))
      .executeTakeFirstOrThrow();
    const from = Number(before.id ?? 0);
    await make();
    const rows = await ctx.db
      .selectFrom('annotation_events')
      .selectAll()
      .where('id', '>', String(from) as never)
      .orderBy('id')
      .execute();
    return { from, events: rows.map((r) => ({ ...r, id: Number(r.id) })) };
  }

  async function collect(stream: Stream, n: number): Promise<number[]> {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) ids.push(Number((await stream.next()).id));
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
    expect(await collect(stream, 5)).toEqual(events.map((e) => e.id));
    // The replay ends with its window's newest id, and live events follow it.
    const live = await create(alice, 'r6');
    const next = await stream.next();
    expect(next.data.id).toBe(live.id);
    await stream.expectSilence(200);
  });

  it('reports an evaluation to those who may read the annotation, live and replayed', async () => {
    const path = `/x/events?uri=${encodeURIComponent(PAGE)}`;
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

  it('reports a restore as an update that brings the evaluations back, stale', async () => {
    const shared = await create(alice, 'deleted by mistake', true);
    const made = await ctx.as(bob, {
      method: 'PUT',
      url: `/x/annotations/${shared.id}/evaluations/mine`,
      payload: { verdict: 'agree' },
    });
    expect(made.statusCode).toBe(200);
    const stream = await openStream(
      base,
      `/x/events?uri=${encodeURIComponent(PAGE)}`,
      await ctx.token(bob),
    );
    streams.push(stream);

    const deleted = await ctx.as(alice, {
      method: 'DELETE',
      url: `/annotations/${shared.id}`,
      headers: { 'if-match': '*' },
    });
    expect(deleted.statusCode).toBe(204);
    expect((await stream.next()).event).toBe('annotation.deleted');

    const url = `/x/annotations/${shared.id}/restore`;
    // Reading it is not enough to bring it back.
    expect((await ctx.as(bob, { method: 'POST', url })).statusCode).toBe(403);
    expect((await ctx.as(alice, { method: 'POST', url })).statusCode).toBe(200);
    const event = await stream.next();
    expect(event.event).toBe('annotation.updated');
    expect(event.data.annotation?.body?.value).toBe('deleted by mistake');
    // Deleting and restoring each moved the version on (ADR 0050).
    expect(event.data.evaluations).toMatchObject({
      current: { agree: 0, disagree: 0 },
      stale: { agree: 1, disagree: 0 },
    });

    // Restoring what is not deleted changes nothing, and says nothing.
    expect((await ctx.as(alice, { method: 'POST', url })).statusCode).toBe(200);
    await stream.expectSilence(200);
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

  it('holds a live event that arrives during the replay until the replay is done', async () => {
    const { from, events } = await eventsAfter(async () => {
      for (const text of ['h1', 'h2', 'h3', 'h4']) await create(alice, text);
    });
    const latest = events.at(-1) as (typeof events)[number];
    let stream: Stream | undefined;
    // The replay waits on this lock; meanwhile the newest event's notification
    // arrives, as it would for an event created during the catch-up.
    await ctx.db.transaction().execute(async (trx) => {
      await sql`lock table annotation_events in access exclusive mode`.execute(trx);
      stream = await openStream(
        base,
        `/x/events?uri=${encodeURIComponent(PAGE)}`,
        await ctx.token(alice),
        String(from),
      );
      const deadline = Date.now() + 5000;
      for (;;) {
        const { rows } = await sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`.execute(ctx.db);
        if ((rows[0]?.n ?? 0) >= 1) break;
        if (Date.now() > deadline) throw new Error('the replay never waited for the lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const payload = JSON.stringify({
        id: latest.id,
        annotation_id: latest.annotation_id,
        document_id: latest.document_id,
        kind: latest.kind,
      });
      await sql`select pg_notify('annotation_events', ${payload})`.execute(ctx.db);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const held = stream as Stream;
    streams.push(held);
    expect(await collect(held, 4)).toEqual(events.map((e) => e.id));
    await held.expectSilence(200);
  });
});
