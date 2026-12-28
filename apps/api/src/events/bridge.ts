/**
 * Reads the `annotation_events` table and hands each event to the server's
 * streams, once and as soon as it is committed (ADR 0053). `NOTIFY`, sent by
 * the trigger of migration 0006, only says that there is something to read,
 * so a lost notification or listening connection delays events and loses
 * none. Each replica runs its own.
 *
 * Ids are assigned at the insert and not at the commit, so an event can
 * appear below one already handed on. The bridge keeps the ids it has not
 * seen as gaps and looks for them at every read, and it knows the
 * `position`: an id at or below which no event can still appear. That is
 * where a client may resume.
 */
import pg from 'pg';
import type { AnnotationEventKind } from '../db/index.js';

export interface EventPayload {
  id: number;
  annotation_id: string;
  document_id: string | null;
  kind: AnnotationEventKind;
  /**
   * When the event was recorded, as Postgres printed it (microsecond
   * precision) — a live subscriber's read check is pinned to this moment
   * (events.ts), and a JS `Date` only keeps millisecond precision, which is
   * coarser than the column and would round a same-transaction grant's own
   * timestamp down past it.
   */
  occurred_at: string;
}

/**
 * Receives what one read found, oldest id first, and the position that holds
 * once those events are dealt with; undefined until the first is settled.
 */
export type EventListener = (events: EventPayload[], position: number | undefined) => void;

export const EVENT_CHANNEL = 'annotation_events';

/**
 * How far below the newest id a starting bridge looks for ids not yet
 * committed at every read. Those further back it looks for once, when the
 * transactions open at its start have ended.
 */
const START_WINDOW = 10_000;

interface Logger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export interface EventBridgeOptions {
  connectionString: string;
  log: Logger;
  /** How often to read while events are unsettled, and to try again after a failure. */
  retryMs?: number;
  /** How often to read when nothing is notified and nothing is unsettled; 30 s. */
  idleMs?: number;
  /** How long a read may take before it is given up and tried again; 10 s. */
  readTimeoutMs?: number;
}

interface ReadRow {
  /** The highest id in the table; null when it is empty. */
  newest: string | null;
  /** The oldest transaction still running when the read began. */
  xmin: string;
  /** The read's own transaction id, taken after its snapshot; null when it was not needed. */
  own: string | null;
  id: string | null;
  annotation_id: string;
  document_id: string | null;
  kind: AnnotationEventKind;
  occurred_at: string;
}

const toEvent = (row: ReadRow & { id: string }): EventPayload => ({
  id: Number(row.id),
  annotation_id: row.annotation_id,
  document_id: row.document_id,
  kind: row.kind,
  occurred_at: row.occurred_at,
});

async function newestId(client: pg.Client): Promise<number> {
  const { rows } = await client.query<{ id: string | null }>(
    'select max(id) as id from annotation_events',
  );
  return Number(rows[0]?.id ?? 0);
}

export class EventBridge {
  private readonly connectionString: string;
  private readonly log: Logger;
  private readonly retryMs: number;
  private readonly idleMs: number;
  /** Each with what to call when the ids it was told no longer hold. */
  private readonly listeners = new Map<EventListener, () => void>();

  private readonly readTimeoutMs: number;
  /**
   * The connection that listens and reads, dropped when a read takes too
   * long. Reads run one at a time, so one that never answers, as when the
   * database host dies, would otherwise stop every stream while keepalives
   * go on.
   */
  private client: pg.Client | undefined;
  /** The system identifier of the cluster read from; undefined where the server does not tell. */
  private cluster: string | undefined;
  private readTimer: NodeJS.Timeout | undefined;
  private reading: Promise<void> | undefined;
  private readAgain = false;
  private stopped = false;

  /** The highest id read. */
  private highest = 0;
  /** Ids below `highest` that no read has found: not committed yet, or never to be. */
  private readonly gaps = new Set<number>();
  /** An id that becomes the position once every transaction older than `own` has ended. */
  private candidate: { id: number; own: bigint } | undefined;
  private settled: number | undefined;
  /**
   * Until the first position: the ids below which no read looks, and the
   * oldest transaction that was running at the first read, which could hold
   * one of them.
   */
  private skipped: { upTo: number; xmin: string | undefined } | undefined;

  constructor(options: EventBridgeOptions) {
    this.connectionString = options.connectionString;
    this.log = options.log;
    this.retryMs = options.retryMs ?? 1000;
    this.idleMs = options.idleMs ?? 30_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 10_000;
  }

  /**
   * The id at or below which every event has been handed on and none can
   * still appear; undefined until a bridge just started has settled one.
   */
  get position(): number | undefined {
    return this.settled;
  }

  async start(): Promise<void> {
    this.stopped = false;
    // As the read in progress, so that a notification waits for it.
    this.reading = (async () => {
      const client = await this.connect();
      this.startBelow(await newestId(client));
      // Nobody has subscribed, so what this finds goes to no one.
      await this.read();
    })();
    try {
      await this.reading;
    } finally {
      this.reading = undefined;
    }
    this.wake();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.readTimer);
    await this.reading?.catch(() => undefined);
    const client = this.client;
    this.client = undefined;
    if (client) await this.close(client);
  }

  /** `lost` is called when the table has gone back to an earlier state, and what was told may be undone. */
  subscribe(listener: EventListener, lost: () => void): () => void {
    this.listeners.set(listener, lost);
    return () => this.listeners.delete(listener);
  }

  /** Whether to look again soon, notified or not. */
  private get busy(): boolean {
    return this.candidate !== undefined || this.settled === undefined;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.readTimer);
    if (!this.stopped) this.readTimer = setTimeout(() => this.wake(), delayMs);
  }

  /** Reads now, or once more after the read in progress, which may have missed what this is about. */
  private wake(): void {
    if (this.stopped) return;
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    clearTimeout(this.readTimer);
    this.reading = (async () => {
      let failed: boolean;
      do {
        this.readAgain = false;
        try {
          await this.read();
          failed = false;
        } catch (err) {
          failed = true;
          this.log.error({ err }, 'reading annotation events failed');
          if (this.client) this.drop(this.client);
        }
      } while (this.readAgain && !failed && !this.stopped);
      this.reading = undefined;
      this.schedule(failed || this.busy ? this.retryMs : this.idleMs);
    })();
  }

  /**
   * Starts over when a new connection leads to another cluster, as after a
   * restore behind the same address. Its event ids may not have gone back,
   * but its transaction ids say nothing about the ones noted before.
   */
  private async identify(client: pg.Client): Promise<void> {
    let cluster: string | undefined;
    try {
      const { rows } = await client.query<{ id: string }>(
        'select system_identifier::text as id from pg_control_system()',
      );
      cluster = rows[0]?.id;
    } catch (err) {
      // A server that answers with an error, whichever it gives for what it does not offer or
      // allow, goes without the check. Class 57 is a timeout or a shutdown.
      if (!(err instanceof pg.DatabaseError) || err.code?.startsWith('57')) throw err;
      this.log.warn({ err }, 'cannot tell which database cluster this is');
    }
    if (cluster !== undefined) {
      if (this.cluster !== undefined && cluster !== this.cluster) {
        this.startOver(await newestId(client), 'the database cluster changed; starting over');
      }
      this.cluster = cluster;
    }
  }

  private async query(client: pg.Client): Promise<ReadRow[]> {
    // The first position needs a candidate even when the table is empty.
    const unsettled = this.settled === undefined || this.highest > this.settled;
    // One statement, so one snapshot: when `xmin` shows that the transactions a candidate
    // waited for have ended, whatever they recorded is among these rows.
    const { rows } = await client.query<ReadRow>(
      `
      with found as materialized (
        select id, annotation_id, document_id, kind, occurred_at::text as occurred_at
        from annotation_events
        where id > $1 or id = any($2::bigint[])
      ),
      snapshot as (
        select
          (select max(id) from annotation_events)::text as newest,
          pg_snapshot_xmin(pg_current_snapshot())::text as xmin,
          case when $3 or exists (select 1 from found)
            then pg_current_xact_id()::text end as own
      )
      select snapshot.newest, snapshot.xmin, snapshot.own, found.*
      from snapshot left join found on true
      order by found.id`,
      [this.highest, [...this.gaps], unsettled],
    );
    return rows;
  }

  private async read(): Promise<void> {
    const rows = await this.query(this.client ?? (await this.connect()));
    const state = rows[0] as ReadRow;
    const newest = Number(state.newest ?? 0);
    if (newest < this.highest) {
      this.startOver(newest, 'event ids went back; starting over');
      return this.read();
    }
    const above = rows.filter((row) => Number(row.id ?? 0) > this.highest).length;
    if (newest - this.highest - above > START_WINDOW) {
      // Too many to look for one by one at every read.
      this.startOver(newest, 'event ids jumped; starting over');
      return this.read();
    }
    const late = await this.lateEvents(state);
    const events = rows.flatMap((row) =>
      row.id === null ? [] : [toEvent({ ...row, id: row.id })],
    );
    for (const { id } of events) {
      this.gaps.delete(id);
      for (let missing = this.highest + 1; missing < id; missing++) this.gaps.add(missing);
      this.highest = Math.max(this.highest, id);
    }
    const before = this.settled;
    this.settle(state);
    if (events.length === 0 && this.settled === before) return;
    for (const listener of this.listeners.keys()) listener([...late, ...events], this.settled);
  }

  private startBelow(newest: number): void {
    this.highest = Math.max(0, newest - START_WINDOW);
    this.skipped = this.highest > 0 ? { upTo: this.highest, xmin: undefined } : undefined;
  }

  /**
   * What the transactions open at the start recorded under the ids skipped
   * then, once they have ended and before the first position says that
   * nothing is missing below it. It goes through the whole table, so only
   * when there were any. Events of transactions that began later but ended
   * before the start come again: a snapshot lists no subtransactions, so
   * what was open cannot be told exactly.
   */
  private async lateEvents({ xmin, own }: ReadRow): Promise<EventPayload[]> {
    const { skipped, client } = this;
    if (!skipped || !client) return [];
    if (skipped.xmin === undefined) {
      if (own !== null && BigInt(xmin) < BigInt(own)) skipped.xmin = xmin;
      else this.skipped = undefined;
      return [];
    }
    if (!this.candidate || BigInt(xmin) < this.candidate.own) return [];
    this.skipped = undefined;
    try {
      const { rows } = await client.query<ReadRow & { id: string }>(
        `
        select id, annotation_id, document_id, kind, occurred_at::text as occurred_at
        from annotation_events
        where id <= $1 and age(xmin) <= age($2::xid8::xid)
        order by id`,
        [skipped.upTo, skipped.xmin],
      );
      return rows.map(toEvent);
    } catch (err) {
      // Not tried again, or a table too large to go through in time would hold everything up.
      for (const lost of [...this.listeners.values()]) lost();
      throw err;
    }
  }

  /**
   * Events are never deleted, so a newest id below one already read means that
   * the database was restored, or failed over to a server that lacked the last
   * events. Ids, and in another cluster transaction ids, are then used again.
   */
  private startOver(newest: number, reason: string): void {
    this.log.warn({ newest, highest: this.highest }, reason);
    this.startBelow(newest);
    this.gaps.clear();
    this.candidate = undefined;
    this.settled = undefined;
    for (const lost of [...this.listeners.values()]) lost();
  }

  /**
   * Moves the position on. An event's transaction has an id of its own
   * before the event gets one, since each writes something first, so all that
   * could hold an event id below the candidate are older than the read that
   * noted it. The snapshot's `xmax` would not do for that read's id: a
   * transaction still running can have it.
   */
  private settle({ xmin, own }: ReadRow): void {
    if (this.candidate && BigInt(xmin) >= this.candidate.own) {
      this.settled = this.candidate.id;
      this.candidate = undefined;
      for (const id of this.gaps) if (id <= this.settled) this.gaps.delete(id);
    }
    if (!this.candidate && own !== null && this.highest !== this.settled) {
      this.candidate = { id: this.highest, own: BigInt(own) };
    }
  }

  private async connect(): Promise<pg.Client> {
    const client = new pg.Client({
      connectionString: this.connectionString,
      application_name: 'anncur-events',
      connectionTimeoutMillis: this.readTimeoutMs,
      // A server that still answers cancels the statement itself; otherwise the client gives up.
      statement_timeout: this.readTimeoutMs,
      query_timeout: this.readTimeoutMs + 500,
    });
    client.on('notification', (msg) => {
      if (msg.channel === EVENT_CHANNEL) this.wake();
    });
    client.on('error', (err) => {
      this.log.error({ err }, 'event connection lost');
      this.drop(client);
    });
    client.on('end', () => this.drop(client));
    try {
      await client.connect();
      // Before the first read, which finds what was committed until then.
      await client.query(`listen ${EVENT_CHANNEL}`);
      await this.identify(client);
    } catch (err) {
      this.drop(client);
      throw err;
    }
    this.client = client;
    return client;
  }

  /** Gives a connection up; the next read opens another. */
  private drop(client: pg.Client): void {
    if (this.client === client) {
      this.client = undefined;
      this.wake();
    }
    void this.close(client);
  }

  private async close(client: pg.Client): Promise<void> {
    client.removeAllListeners();
    client.on('error', () => undefined);
    await client.end().catch(() => undefined);
  }
}
