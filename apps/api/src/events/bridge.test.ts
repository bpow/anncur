/** The event reader over a connection that stops answering without closing (ADR 0053). */
import net from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alice, annotationOn, createTestContext, databaseUrl } from '../test/harness.js';
import type { TestContext } from '../test/harness.js';
import { EventBridge, type EventPayload } from './bridge.js';

/** Passes connections on to the database until told to leave them hanging. */
async function startProxy(target: URL) {
  const connections: { frozen: boolean; sockets: net.Socket[] }[] = [];
  const server = net.createServer((client) => {
    const upstream = net.connect(
      Number(target.port || process.env.PGPORT || 5432),
      target.hostname,
    );
    const connection = { frozen: false, sockets: [client, upstream] };
    connections.push(connection);
    client.on('data', (data) => {
      if (!connection.frozen) upstream.write(data);
    });
    upstream.on('data', (data) => {
      if (!connection.frozen) client.write(data);
    });
    for (const [socket, peer] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      socket.on('error', () => undefined);
      socket.on('close', () => peer.destroy());
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);
  const open = () => connections.filter((c) => !c.sockets[0]?.destroyed);
  return {
    url: url.href,
    /** Leaves the open connections without an answer; returns how many. */
    freeze(): number {
      const frozen = open();
      for (const c of frozen) c.frozen = true;
      return frozen.length;
    },
    /** Closes those connections, as when the database goes away. */
    drop(): void {
      for (const c of open()) for (const socket of c.sockets) socket.destroy();
    },
    close(): void {
      for (const c of connections) for (const socket of c.sockets) socket.destroy();
      server.close();
    },
  };
}

describe.skipIf(!databaseUrl)('EventBridge', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it('gives up a read that is never answered, and reads again on a new connection', async () => {
    const proxy = await startProxy(new URL(ctx.config.databaseUrl));
    const failures: unknown[] = [];
    const bridge = new EventBridge({
      connectionString: proxy.url,
      log: {
        info: () => undefined,
        warn: () => undefined,
        error: (obj) => failures.push(obj),
      },
      retryMs: 20,
      // The notification hangs as well: the next idle read is what finds out.
      idleMs: 100,
      readTimeoutMs: 200,
    });
    try {
      await bridge.start();
      await expect.poll(() => bridge.position, { timeout: 10_000 }).toBeDefined();
      const seen: EventPayload[] = [];
      bridge.subscribe(
        (events) => seen.push(...events),
        () => undefined,
      );
      expect(proxy.freeze()).toBe(1);
      const created = await ctx.as(alice, {
        method: 'POST',
        url: '/annotations/',
        headers: { 'content-type': 'application/ld+json' },
        payload: annotationOn('https://example.org/slow', 'read in the end'),
      });
      const id = created.json<{ id: string }>().id.split('/').pop();
      await expect.poll(() => seen.map((e) => e.annotation_id), { timeout: 5000 }).toEqual([id]);
      expect(failures).toHaveLength(1);
    } finally {
      await bridge.stop();
      proxy.close();
    }
  });

  it('hands on what was open at its start, however many ids are above it', async () => {
    const created = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: { 'content-type': 'application/ld+json' },
      payload: annotationOn('https://example.org/long', 'edited for a long time'),
    });
    const id = created.json<{ id: string }>().id.split('/').pop() as string;
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const bridge = new EventBridge({
      connectionString: ctx.config.databaseUrl,
      log: quiet,
      retryMs: 20,
    });
    const seen: { id: number; position: number | undefined }[] = [];
    let late = 0;
    try {
      await ctx.db.transaction().execute(async (trx) => {
        await sql`update annotations set updated_at = now() where id = ${id}`.execute(trx);
        const { rows } = await sql<{ id: string }>`
          insert into annotation_events (annotation_id, kind)
          values (${id}, 'updated') returning id`.execute(trx);
        late = Number(rows[0]?.id);
        await sql`
          insert into annotation_events (annotation_id, kind)
          select ${id}, 'updated' from generate_series(1, 10001)`.execute(ctx.db);
        await bridge.start();
        bridge.subscribe(
          (events, position) => seen.push(...events.map((e) => ({ id: e.id, position }))),
          () => undefined,
        );
        expect(bridge.position).toBeUndefined();
      });
      await expect.poll(() => bridge.position, { timeout: 10_000 }).toBeDefined();
      // With the first position and not after it. Others may be repeated.
      expect(seen).toContainEqual({ id: late, position: bridge.position });
    } finally {
      await bridge.stop();
    }
  }, 20_000);

  describe('in another cluster', () => {
    /** A bridge that takes what `body` returns for the cluster's identifier. */
    async function bridgeWith(body: string) {
      await sql
        .raw(
          `create schema if not exists fake;
           create or replace function fake.pg_control_system(out system_identifier bigint)
           language plpgsql as $$ begin ${body} end $$;`,
        )
        .execute(ctx.db);
      const url = new URL(ctx.config.databaseUrl);
      url.searchParams.set('options', '-c search_path=fake,pg_catalog,public');
      const proxy = await startProxy(url);
      const warnings: unknown[] = [];
      const bridge = new EventBridge({
        connectionString: proxy.url,
        log: {
          info: () => undefined,
          warn: (_, msg) => warnings.push(msg),
          error: () => undefined,
        },
        retryMs: 20,
      });
      await bridge.start();
      await expect.poll(() => bridge.position, { timeout: 10_000 }).toBeDefined();
      const seen: string[] = [];
      let lost = 0;
      bridge.subscribe(
        (events) => seen.push(...events.map((e) => e.annotation_id)),
        () => lost++,
      );
      return {
        bridge,
        proxy,
        seen,
        warnings,
        lost: () => lost,
        async stop() {
          await bridge.stop();
          proxy.close();
        },
      };
    }
    async function create(text: string): Promise<string> {
      const res = await ctx.as(alice, {
        method: 'POST',
        url: '/annotations/',
        headers: { 'content-type': 'application/ld+json' },
        payload: annotationOn('https://example.org/moved', text),
      });
      return res.json<{ id: string }>().id.split('/').pop() as string;
    }

    it('starts over, though event ids have not gone back', async () => {
      await sql`create table cluster (id bigint)`.execute(ctx.db);
      await sql`insert into cluster values (1)`.execute(ctx.db);
      const t = await bridgeWith('select id into system_identifier from public.cluster;');
      try {
        t.proxy.drop();
        const same = await create('the same cluster on a new connection');
        await expect.poll(() => t.seen, { timeout: 5000 }).toContain(same);
        expect(t.lost()).toBe(0);

        await sql`update cluster set id = 2`.execute(ctx.db);
        t.proxy.drop();
        await create('in the other cluster');
        await expect.poll(t.lost, { timeout: 5000 }).toBe(1);
        await expect.poll(() => t.bridge.position, { timeout: 5000 }).toBeDefined();
      } finally {
        await t.stop();
      }
    });

    it.each(['insufficient_privilege', 'feature_not_supported'])(
      'goes on without the check where the server answers %s',
      async (error) => {
        const t = await bridgeWith(`raise ${error} using message = 'no';`);
        try {
          const id = await create('all the same');
          await expect.poll(() => t.seen, { timeout: 5000 }).toContain(id);
          expect(t.warnings).toContain('cannot tell which database cluster this is');
        } finally {
          await t.stop();
        }
      },
    );

    // Last: the ids stay where this puts them.
    it('starts over when ids jump further than it can look for one by one', async () => {
      const t = await bridgeWith('system_identifier := 1;');
      try {
        await sql`
          select setval(pg_get_serial_sequence('annotation_events', 'id'), 30000000)`.execute(
          ctx.db,
        );
        await create('after the jump');
        await expect.poll(t.lost, { timeout: 5000 }).toBe(1);
        await expect.poll(() => t.bridge.position, { timeout: 5000 }).toBeGreaterThan(30_000_000);
        const next = await create('and one more');
        await expect.poll(() => t.seen, { timeout: 5000 }).toContain(next);
        expect(t.lost()).toBe(1);
      } finally {
        await t.stop();
      }
    });
  });
});
