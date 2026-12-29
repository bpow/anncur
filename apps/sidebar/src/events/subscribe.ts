/**
 * Subscribes to `/x/events` for one document and keeps the subscription
 * alive (ADR 0053). It opens the stream at the position the document's
 * search returned and reconnects at the last one the stream sent, so
 * nothing is missed before the first connection or between two. Without a
 * position the server can resume from, the document is loaded again.
 */
import type { Annotation, EvaluationSummary } from '@anncur/api-client';
import { useApi } from '../api/client';
import { parseEventStream } from './sse';

export type LiveStatus = 'connecting' | 'open' | 'retrying' | 'closed';

export interface AnnotationEvent {
  kind: 'created' | 'updated' | 'deleted' | 'evaluated';
  id: string;
  annotation?: Annotation;
  /**
   * With `evaluated` and `updated`: the annotation's evaluations as this subscriber reads
   * them (ADR 0050), with zero counts when it has none.
   */
  evaluations?: EvaluationSummary;
}

export interface SubscribeOptions {
  uri: string;
  /** Where the search that loaded the document says to start; undefined when it did not. */
  position: string | undefined;
  /** May be called again with an event it has had. */
  onEvent(event: AnnotationEvent): void;
  /** Loads the document again and returns the position to go on from; may reject. */
  reload(): Promise<string | undefined>;
  onStatus?(status: LiveStatus): void;
  signal: AbortSignal;
  /** Delay before the first reconnection; doubles up to 30 s. */
  retryMs?: number;
  /** A connection that says nothing for this long is taken for lost. */
  silenceMs?: number;
}

const EVENT_PREFIX = 'annotation.';
const MAX_RETRY_MS = 30_000;
/** The server writes something every 30 s. */
const SILENCE_MS = 75_000;
/** A connection that lasted this long worked: the next retry is quick again. */
const LASTED_MS = 30_000;
/** How many connections in a row may break off at one position before it is given up. */
const MAX_STUCK = 3;

export async function subscribeAnnotationEvents(options: SubscribeOptions): Promise<void> {
  const { signal } = options;
  const firstDelay = options.retryMs ?? 1000;
  let position = options.position;
  let delay = firstDelay;
  let mustReload = false;
  /** The `id` that made the document be loaded again; undefined when there was none. */
  let offered: string | undefined;
  /** Whether the latest connection was accepted. */
  let opened: boolean;
  /** Connections in a row that opened and soon ended without moving the position on. */
  let stuck = 0;

  options.onStatus?.('connecting');
  while (!signal.aborted) {
    const started = Date.now();
    let from = position;
    opened = false;
    try {
      if (mustReload) {
        // A server from before ADR 0053 returns no position, and one just started has none yet.
        // What came before the `id` was there for the reload to find, so it serves instead.
        position = (await options.reload()) ?? offered;
        mustReload = false;
        from = position;
      }
      if (signal.aborted) break;
      mustReload = await follow();
    } catch {
      // Lost, refused or silent: tried again below; an abort ends the loop.
    }
    if (signal.aborted) break;
    // The next connection would start at its own "now", past what changes until then.
    if (position === undefined) mustReload = true;
    const lasted = Date.now() - started >= LASTED_MS;
    if (lasted) delay = firstDelay;
    if (lasted || mustReload || position !== from) stuck = 0;
    // One refused says nothing about the events, and a deployment refuses everyone at once.
    else if (opened && ++stuck === MAX_STUCK) {
      // The server cannot deliver what comes next. The list has it, and what follows it.
      stuck = 0;
      offered = undefined;
      mustReload = true;
    }
    options.onStatus?.('retrying');
    await pause(delay, signal);
    delay = Math.min(delay * 2, MAX_RETRY_MS);
  }
  options.onStatus?.('closed');

  /** Reads one connection to its end; resolves to whether the document has to be loaded again. */
  async function follow(): Promise<boolean> {
    const connection = new AbortController();
    const abort = (): void => connection.abort();
    signal.addEventListener('abort', abort);
    let silence: ReturnType<typeof setTimeout> | undefined;
    const heard = (): void => {
      clearTimeout(silence);
      silence = setTimeout(abort, options.silenceMs ?? SILENCE_MS);
    };
    try {
      heard();
      const { data, response } = await useApi().GET('/x/events', {
        params: {
          query: { uri: options.uri },
          header: position !== undefined ? { 'Last-Event-ID': position } : {},
        },
        parseAs: 'stream',
        signal: connection.signal,
      });
      if (!response.ok || !data) throw new Error(`event stream answered ${response.status}`);
      opened = true;
      options.onStatus?.('open');
      for await (const message of parseEventStream(data, { signal: connection.signal, heard })) {
        if (message.event === 'reset') {
          // Empty when the server has none to give.
          offered = message.id || undefined;
          return true;
        }
        if (message.event.startsWith(EVENT_PREFIX)) options.onEvent(annotationEvent(message));
        if (!message.id) continue;
        // The list was loaded at a time the server could not name, so what changed between
        // then and now is unknown.
        if (position === undefined) {
          offered = message.id;
          return true;
        }
        position = message.id;
      }
      return false;
    } finally {
      clearTimeout(silence);
      signal.removeEventListener('abort', abort);
      connection.abort();
    }
  }
}

function annotationEvent(message: { event: string; data: string }): AnnotationEvent {
  const payload = JSON.parse(message.data) as Omit<AnnotationEvent, 'kind'>;
  return {
    kind: message.event.slice(EVENT_PREFIX.length) as AnnotationEvent['kind'],
    id: payload.id,
    ...(payload.annotation ? { annotation: payload.annotation } : {}),
    ...(payload.evaluations ? { evaluations: payload.evaluations } : {}),
  };
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}
