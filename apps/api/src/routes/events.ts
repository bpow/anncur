/**
 * Server-sent events: what the bridge reads from the `annotation_events`
 * table, fanned out to one HTTP response per subscriber, each event
 * checked against the subscriber's read permission before it is written
 * (ADR 0006). A stream can stay open for hours, so the subscriber's
 * memberships are reloaded at each keepalive and the stream ends when
 * their token expires (security review, finding 3). A live event's own
 * read check is pinned to when it occurred, not whatever the ACL holds
 * when the check happens to run, so a grant landing moments later cannot
 * retroactively make an earlier event visible that it was not at the time
 * (security review, finding 24).
 *
 * The stream's `id` is where the client may resume (ADR 0053): every event
 * at or below it that the subscriber may read has been written, and no
 * event can still appear there. It is not the id of the event it comes
 * with, and a client that resumes can get events again.
 */
import { hasPermission } from '../annotations/store.js';
import { toAnnotation } from '../annotations/serialize.js';
import { refreshCaller } from '../auth/caller.js';
import { findDocumentIdByUri } from '../documents/service.js';
import { emptySummary } from '../evaluations/store.js';
import type { EventPayload } from '../events/bridge.js';
import { NIL_UUID, type AppContext, type Handlers } from './context.js';

interface EventsQuery {
  uri?: string;
  document?: string;
}

/**
 * Events that carry the annotation's evaluation summary (ADR 0050): an
 * evaluation itself, and an update, which can make evaluations stale, show
 * the annotation to someone for the first time, restore it, or change whose
 * it is and so whose verdict counts.
 */
const carriesEvaluations = (event: EventPayload): boolean =>
  event.kind === 'evaluated' || event.kind === 'updated';

export function eventHandlers(ctx: AppContext): Handlers {
  const { db, store, evaluations, bridge, config, metrics, replayPageSize } = ctx;
  return {
    async streamEvents(request, reply) {
      const query = request.query as EventsQuery;
      let caller = request.caller;
      // A page's document may not exist yet when a sidebar subscribes; the
      // URI is resolved again on each event until it does.
      const filtered = query.document !== undefined || query.uri !== undefined;
      let documentId = query.document;
      const resolveDocument = async (): Promise<string | undefined> => {
        if (documentId === undefined && query.uri !== undefined) {
          documentId = await findDocumentIdByUri(db, query.uri);
        }
        return documentId;
      };
      await resolveDocument();
      const lastHeader = request.headers['last-event-id'];
      const lastEventId =
        typeof lastHeader === 'string' && /^\d+$/.test(lastHeader) ? Number(lastHeader) : undefined;

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      raw.write(': connected\n\n');
      metrics.eventStreams.inc();

      let closed = false;
      /** The stream's `id`; undefined while the server has not settled a position. */
      let position = lastEventId;
      const advance = (to: number | undefined): void => {
        if (to !== undefined && (position === undefined || to > position)) position = to;
      };
      const idLine = (): string => (position === undefined ? '' : `id: ${position}\n`);
      /** Without a position the id is empty, or the client would keep the one it has. */
      const writeReset = (): void => {
        raw.write(`event: reset\nid: ${position ?? ''}\ndata: {}\n\n`);
      };
      let queue: Promise<void> = Promise.resolve();

      const write = (event: EventPayload, data: Record<string, unknown>): void => {
        raw.write(`event: annotation.${event.kind}\n${idLine()}data: ${JSON.stringify(data)}\n\n`);
        metrics.eventsDelivered.inc({ kind: event.kind });
      };
      const send = async (event: EventPayload): Promise<void> => {
        if (closed) return;
        if (filtered) {
          const wanted = await resolveDocument();
          if (wanted === undefined || event.document_id !== wanted) return;
        }
        if (!(await store.couldHaveRead(event.annotation_id, caller, event.occurred_at))) return;
        const data: Record<string, unknown> = { id: event.annotation_id };
        const record = await store.get(event.annotation_id, caller);
        // Restored since: an old event can come late, or again.
        if (event.kind === 'deleted' && record?.deleted_at === null) return;
        if (event.kind !== 'deleted') {
          if (!record || record.deleted_at !== null) return;
          data['annotation'] = toAnnotation(record, config.publicUrl);
          if (carriesEvaluations(event)) {
            // Most annotations have no evaluations: the record says so, and they cost no query.
            data['evaluations'] = record.evaluated
              ? await evaluations.summary(event.annotation_id, caller)
              : emptySummary();
          }
        }
        if (closed) return;
        write(event, data);
      };
      /**
       * Replayed events passed the document filter and the ACL in the
       * replay query, so their annotations are loaded in one query rather
       * than two per event (docs/performance.md).
       */
      const sendReplayed = async (events: EventPayload[], settled: number): Promise<void> => {
        const ids = events.map((e) => e.annotation_id);
        const records = await store.getMany([...new Set(ids)], caller);
        const evaluated = events.filter(carriesEvaluations).map((e) => e.annotation_id);
        const summaries = await evaluations.summaries([...new Set(evaluated)], caller);
        for (const event of events) {
          if (closed) return;
          // In id order, with nothing to come at or below `settled`: up to there, each event is a
          // place to resume.
          advance(Math.min(event.id, settled));
          const data: Record<string, unknown> = { id: event.annotation_id };
          const record = records.get(event.annotation_id);
          // Restored since: a client that has it would drop it, and what is being written on it.
          if (event.kind === 'deleted' && record?.deleted_at === null) continue;
          if (event.kind !== 'deleted') {
            if (!record || record.deleted_at !== null) continue;
            data['annotation'] = toAnnotation(record, config.publicUrl);
          }
          if (carriesEvaluations(event)) {
            // `summaries` has no entry for an annotation without evaluations.
            data['evaluations'] = summaries.get(event.annotation_id) ?? emptySummary();
          }
          write(event, data);
        }
      };
      /** Runs `work` after what is queued. If it fails the stream ends, and the client resumes from its id. */
      const enqueue = (work: () => Promise<void>, failure: string): void => {
        queue = queue.then(work).catch((err: unknown) => {
          request.log.error({ err }, failure);
          end();
        });
      };
      const deliver = (events: EventPayload[], settled: number | undefined): void =>
        enqueue(async () => {
          for (const event of events) await send(event);
          advance(settled);
        }, 'event delivery failed');

      /**
       * Whether events after `after` can be told. Above every id in the
       * table, it comes from before the database was restored from a backup.
       */
      const known = async (after: number): Promise<boolean> => {
        const newest = await db
          .selectFrom('annotation_events')
          .select((eb) => eb.fn.max('id').as('id'))
          .executeTakeFirst();
        return after <= Number(newest?.id ?? 0);
      };

      /**
       * Replays the window after `after` that existed when the replay began:
       * its newest id is read first, then only the events the subscriber may
       * read are fetched, a page at a time, up to it. Events committed later
       * arrive live, those that fall in the window included. `settled` is the
       * server's position when the stream subscribed.
       */
      const replay = async (after: number, settled: number | undefined): Promise<void> => {
        // Looked for again now that the stream is subscribed: the annotation that makes a
        // page's document, committed since the first look, may have gone to the streams there
        // were then. It is in the table for this to find, or it comes live.
        await resolveDocument();
        if (!(await known(after))) {
          position = settled;
          if (!closed) writeReset();
          return;
        }
        let newest = db
          .selectFrom('annotation_events')
          .select((eb) => eb.fn.max('id').as('id'))
          .where('id', '>', after);
        if (filtered) newest = newest.where('document_id', '=', documentId ?? NIL_UUID);
        const last = await newest.executeTakeFirst();
        const bound = Number(last?.id ?? after);
        let cursor = after;
        while (!closed && cursor < bound) {
          let page = db
            .selectFrom('annotation_events')
            .innerJoin('annotations', 'annotations.id', 'annotation_events.annotation_id')
            .select([
              'annotation_events.id',
              'annotation_events.annotation_id',
              'annotation_events.document_id',
              'annotation_events.kind',
              'annotation_events.occurred_at',
            ])
            .where('annotation_events.id', '>', cursor)
            .where('annotation_events.id', '<=', bound)
            .where(hasPermission(caller.principalIds, 'read'))
            .orderBy('annotation_events.id')
            .limit(replayPageSize);
          if (filtered) {
            page = page.where('annotation_events.document_id', '=', documentId ?? NIL_UUID);
          }
          const events = (await page.execute()).map((row) => ({
            ...row,
            id: Number(row.id),
            occurred_at: row.occurred_at.toISOString(),
          }));
          await sendReplayed(events, settled ?? after);
          const lastRow = events.at(-1);
          if (events.length < replayPageSize || lastRow === undefined) break;
          cursor = lastRow.id;
        }
        advance(settled);
        if (!closed) raw.write(`${idLine()}\n`);
      };

      // The position lags what was sent, so a client could resume from it and keep an annotation
      // that is no more. It has to load the list again.
      const unsubscribe = bridge.subscribe(deliver, () => {
        position = undefined;
        if (!closed) writeReset();
        end();
      });
      const settled = bridge.position;
      if (lastEventId === undefined) {
        // The stream starts here: what is before it is the client's to load.
        advance(settled);
        if (position !== undefined) raw.write(`${idLine()}\n`);
      } else {
        // Queued in the same turn as the subscription, so every live event waits behind the
        // whole replay. What is committed by then is replayed and the rest arrives live; an
        // event can do both.
        enqueue(() => replay(lastEventId, settled), 'event replay failed');
      }
      const end = (): void => {
        if (closed) return;
        closed = true;
        ctx.openStreams.delete(end);
        metrics.eventStreams.dec();
        unsubscribe();
        clearInterval(keepalive);
        // The server has closed its idle connections by the time a stream still opening ends, and
        // would wait for this one until the client let go of it.
        raw.end(() => {
          if (ctx.closing) request.raw.socket.destroySoon();
        });
      };
      ctx.openStreams.add(end);
      /** At each keepalive: the token's expiry ends the stream, and permissions are reloaded. */
      const keepalive = setInterval(() => {
        if (closed) return;
        if (caller.kind === 'user') {
          if (caller.expiresAt !== undefined && caller.expiresAt <= Date.now()) return end();
          queue = queue
            .then(async () => {
              if (caller.kind !== 'user') return;
              const fresh = await refreshCaller(db, caller);
              if (!fresh) return end();
              caller = fresh;
            })
            .catch((err: unknown) => request.log.error({ err }, 'caller refresh failed'));
        }
        raw.write(`: keepalive\n${idLine()}\n`);
      }, ctx.keepaliveMs);
      if (ctx.closing) end();
      request.raw.on('close', end);
      // A client that left while the document was looked up closed before anyone listened.
      if (raw.destroyed) end();
    },
  };
}
