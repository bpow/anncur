/**
 * Bulk operations (ADR 0042, ADR 0043): per-annotation permission checks
 * with skipped ids reported, group moves through revoke and grant, the
 * creator's permissions kept, term replacement, tags, ownership transfer,
 * export, and one event per annotation changed.
 */
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROFILE_BASE } from '@anncur/model';
import { PUBLIC_PRINCIPAL_ID } from '../db/index.js';
import { parseOboGraph } from '../ontologies/obographs.js';
import { importOntology } from '../ontologies/service.js';
import { ProfileService } from '../profiles/service.js';
import { hpoFixture } from '../test/hpo-fixture.js';
import {
  alice,
  annotationOn,
  bob,
  carol,
  createGroup,
  createTestContext,
  databaseUrl,
  root,
  type TestContext,
  type TestUser,
} from '../test/harness.js';

const PAGE = 'https://example.org/bulk';
const LD_JSON = { 'content-type': 'application/ld+json' };

interface BulkResult {
  done: string[];
  skipped: { id: string; reason: string }[];
}

describe.skipIf(!databaseUrl)('bulk operations', () => {
  let ctx: TestContext;
  let aliceId: string;
  let rootId: string;
  let bobId: string;
  let groupA: string;
  let groupB: string;

  async function create(
    user: TestUser,
    text = 'bulk',
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const res = await ctx.as(user, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, text, extra),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ id: string }>().id.split('/').pop() as string;
  }

  async function grant(user: TestUser, id: string, principal: string, permission: string) {
    const res = await ctx.as(user, {
      method: 'POST',
      url: `/x/annotations/${id}/acl`,
      payload: { principal, permission },
    });
    expect(res.statusCode).toBe(201);
  }

  async function bulk(user: TestUser | null, op: string, payload: object) {
    return ctx.as(user, { method: 'POST', url: `/x/annotations/bulk-${op}`, payload });
  }

  async function ok(user: TestUser, op: string, payload: object): Promise<BulkResult> {
    const res = await bulk(user, op, payload);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<BulkResult>();
  }

  async function status(user: TestUser, id: string): Promise<number> {
    return (await ctx.as(user, { method: 'GET', url: `/annotations/${id}` })).statusCode;
  }

  async function aclOf(id: string): Promise<string[]> {
    const rows = await ctx.db
      .selectFrom('acl')
      .select(['principal_id', 'permission'])
      .where('annotation_id', '=', id)
      .execute();
    return rows.map((r) => `${r.principal_id}/${r.permission}`).sort();
  }

  async function eventsFor(ids: string[]): Promise<string[]> {
    const rows = await ctx.db
      .selectFrom('annotation_events')
      .select(['annotation_id', 'kind'])
      .where('annotation_id', 'in', ids)
      .orderBy('id')
      .execute();
    return rows.map((r) => `${r.annotation_id}/${r.kind}`);
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    for (const user of [alice, bob, carol]) {
      expect((await ctx.as(user, { method: 'GET', url: '/x/me' })).statusCode).toBe(200);
    }
    aliceId = (await ctx.as(alice, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    bobId = (await ctx.as(bob, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    rootId = (await ctx.as(root, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    await ctx.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('subject', '=', root.sub)
      .execute();
    await importOntology(ctx.db, 'hp', parseOboGraph(hpoFixture, 'HP'));
    groupA = await createGroup(ctx, 'group-a', [alice, bob]);
    groupB = await createGroup(ctx, 'group-b', [alice, carol]);
  });
  afterAll(() => ctx.close());

  it('deletes and restores, skipping what the caller may not touch', async () => {
    const own = [await create(alice), await create(alice)];
    const readOnly = await create(bob);
    await grant(bob, readOnly, aliceId, 'read');
    const unreadable = await create(bob);
    const missing = randomUUID();
    const ids = [...own, readOnly, unreadable, missing];

    const deleted = await ok(alice, 'delete', { ids });
    expect(deleted.done).toEqual(own);
    expect(deleted.skipped).toEqual([
      { id: readOnly, reason: 'forbidden' },
      { id: unreadable, reason: 'not-found' },
      { id: missing, reason: 'not-found' },
    ]);
    for (const id of own) expect(await status(alice, id)).toBe(410);
    expect(await status(bob, readOnly)).toBe(200);
    expect(await status(bob, unreadable)).toBe(200);

    const again = await ok(alice, 'delete', { ids: own });
    expect(again.done).toEqual([]);
    expect(again.skipped.map((s) => s.reason)).toEqual(['deleted', 'deleted']);

    const restored = await ok(alice, 'restore', { ids: [...own, readOnly] });
    expect(restored.done).toEqual(own);
    expect(restored.skipped).toEqual([{ id: readOnly, reason: 'forbidden' }]);
    for (const id of own) expect(await status(alice, id)).toBe(200);

    const notDeleted = await ok(alice, 'restore', { ids: own });
    expect(notDeleted.skipped.map((s) => s.reason)).toEqual(['not-deleted', 'not-deleted']);

    expect(await eventsFor(own)).toEqual([
      `${own[0]}/created`,
      `${own[1]}/created`,
      `${own[0]}/deleted`,
      `${own[1]}/deleted`,
      `${own[0]}/updated`,
      `${own[1]}/updated`,
    ]);
  });

  it('moves annotations from one group to another and keeps the creator in control', async () => {
    const ids = [await create(alice), await create(alice)];
    for (const id of ids) {
      await grant(alice, id, groupA, 'read');
      await grant(alice, id, groupA, 'update');
    }
    const shared = await create(bob);
    await grant(bob, shared, groupA, 'read');
    const before = await aclOf(ids[0] as string);

    const moved = await ok(alice, 'acl', {
      ids: [...ids, shared],
      revoke: [{ principal: groupA }, { principal: aliceId }],
      grant: [{ principal: groupB, permission: 'read' }],
    });
    expect(moved.done).toEqual(ids);
    expect(moved.skipped).toEqual([{ id: shared, reason: 'forbidden' }]);

    for (const id of ids) {
      const acl = await aclOf(id);
      expect(acl.filter((e) => e.startsWith(groupA))).toEqual([]);
      expect(acl).toContain(`${groupB}/read`);
      expect(acl.filter((e) => e.startsWith(aliceId))).toEqual(
        before.filter((e) => e.startsWith(aliceId)),
      );
      expect(await status(bob, id)).toBe(404);
      expect(await status(carol, id)).toBe(200);
    }
    expect(await aclOf(shared)).toContain(`${groupA}/read`);
  });

  it('revokes one permission when one is named', async () => {
    const id = await create(alice);
    await grant(alice, id, groupA, 'read');
    await grant(alice, id, groupA, 'update');
    await ok(alice, 'acl', { ids: [id], revoke: [{ principal: groupA, permission: 'update' }] });
    expect((await aclOf(id)).filter((e) => e.startsWith(groupA))).toEqual([`${groupA}/read`]);
  });

  it('reports an ACL the request leaves as it was as unchanged, with no event', async () => {
    const id = await create(alice);
    await grant(alice, id, groupA, 'read');
    const again = await ok(alice, 'acl', {
      ids: [id],
      grant: [{ principal: groupA, permission: 'read' }],
      revoke: [{ principal: groupB }],
    });
    expect(again).toEqual({ done: [], skipped: [{ id, reason: 'unchanged' }] });
    expect(await eventsFor([id])).toEqual([`${id}/created`, `${id}/updated`]);
  });

  it('refuses bad requests as a whole', async () => {
    const id = await create(alice);
    const cases: [string, object, number][] = [
      ['delete', { ids: [] }, 400],
      ['delete', { ids: Array.from({ length: 501 }, () => randomUUID()) }, 400],
      ['delete', { ids: [id, id] }, 400],
      ['acl', { ids: [id] }, 400],
      ['acl', { ids: [id], grant: [] }, 400],
      ['acl', { ids: [id], grant: [{ principal: randomUUID(), permission: 'read' }] }, 400],
      [
        'acl',
        { ids: [id], grant: [{ principal: PUBLIC_PRINCIPAL_ID, permission: 'update' }] },
        422,
      ],
    ];
    for (const [op, payload, code] of cases) {
      expect((await bulk(alice, op, payload)).statusCode, JSON.stringify(payload)).toBe(code);
    }
    expect((await bulk(null, 'delete', { ids: [id] })).statusCode).toBe(401);
    expect(await aclOf(id)).toEqual(
      ['read', 'update', 'delete', 'share'].map((p) => `${aliceId}/${p}`).sort(),
    );
    expect(await status(alice, id)).toBe(200);
  });

  async function bodiesOf(user: TestUser, id: string): Promise<unknown[]> {
    const res = await ctx.as(user, { method: 'GET', url: `/annotations/${id}` });
    const body = res.json<{ body?: unknown }>().body;
    return Array.isArray(body) ? (body as unknown[]) : body === undefined ? [] : [body];
  }

  const individual = (hpos: unknown[]) => ({
    motivation: 'describing',
    body: {
      type: 'StructuredBody',
      profile: `${PROFILE_BASE}case-individual/1`,
      purpose: 'describing',
      value: {
        case: 'Patient 3',
        casePresentingHpos: hpos,
        variants: [{ geneName: 'MYH7', variant: 'c.1208G>A' }],
      },
    },
  });

  it('replaces a term, taking its label from the loaded ontology', async () => {
    const OLD = 'HP:0001638';
    const NEW = 'HP:0001639';
    const both = await create(
      alice,
      'both',
      individual([
        { id: OLD, label: 'Cardiomyopathy' },
        { id: NEW, label: 'HCM (older label)' },
      ]),
    );
    const one = await create(alice, 'one', individual([{ id: OLD, label: 'Cardiomyopathy' }]));
    const none = await create(alice, 'none', individual([{ label: 'free text' }]));
    const others = await create(bob, 'bob', individual([{ id: OLD, label: 'Cardiomyopathy' }]));
    await grant(bob, others, aliceId, 'read');

    const result = await ok(alice, 'replace-term', {
      ids: [both, one, none, others],
      from: OLD,
      to: { id: NEW },
    });
    expect(result.done).toEqual([both, one]);
    expect(result.skipped).toEqual([
      { id: others, reason: 'forbidden' },
      { id: none, reason: 'unchanged' },
    ]);
    const hpos = async (id: string) =>
      ((await bodiesOf(alice, id))[0] as { value: { casePresentingHpos: unknown[] } }).value
        .casePresentingHpos;
    // The term already in the list stays, with its label.
    expect(await hpos(both)).toEqual([{ id: NEW, label: 'HCM (older label)' }]);
    expect(await hpos(one)).toEqual([{ id: NEW, label: 'Hypertrophic cardiomyopathy' }]);
    expect(await eventsFor([one])).toEqual([`${one}/created`, `${one}/updated`]);

    const refusals: [object, number][] = [
      [{ ids: [one], from: NEW, to: { id: 'MONDO:0000001', label: 'x' } }, 400],
      [{ ids: [one], from: NEW, to: { id: 'HP:9999999' } }, 400],
      [{ ids: [one], from: NEW, to: { id: 'HP:12', label: 'Too short an id' } }, 422],
    ];
    for (const [payload, code] of refusals) {
      expect((await bulk(alice, 'replace-term', payload)).statusCode, JSON.stringify(payload)).toBe(
        code,
      );
    }
    expect(await hpos(one)).toEqual([{ id: NEW, label: 'Hypertrophic cardiomyopathy' }]);
  });

  it('replaces terms concurrently with a cold profile cache, past the pool size', async () => {
    const ids = [];
    for (let i = 0; i < 12; i++) {
      ids.push(
        await create(
          alice,
          `pool ${i}`,
          individual([{ id: 'HP:0001638', label: 'Cardiomyopathy' }]),
        ),
      );
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the instance below
    const load = ProfileService.prototype.registry;
    const cold = vi.spyOn(ProfileService.prototype, 'registry').mockImplementation(async function (
      this: ProfileService,
    ) {
      // Long enough for every request to be waiting on a load at once.
      await new Promise((resolve) => setTimeout(resolve, 300));
      this.invalidate();
      return load.call(this);
    });
    try {
      const results = await Promise.all(
        ids.map((id) =>
          ok(alice, 'replace-term', { ids: [id], from: 'HP:0001638', to: { id: 'HP:0001639' } }),
        ),
      );
      expect(results.map((r) => r.done)).toEqual(ids.map((id) => [id]));
    } finally {
      cold.mockRestore();
    }
  });

  it('adds and removes tags, leaving annotations that already match', async () => {
    const tagged = await create(alice, 'tagged', {
      body: [
        { type: 'TextualBody', value: 'comment', purpose: 'commenting' },
        { type: 'TextualBody', value: 'old', purpose: 'tagging' },
      ],
    });
    const plain = await create(alice, 'plain');
    const tags = async (id: string) =>
      (await bodiesOf(alice, id))
        .filter((b) => (b as { purpose?: string }).purpose === 'tagging')
        .map((b) => (b as { value: string }).value);

    const first = await ok(alice, 'tags', {
      ids: [tagged, plain],
      add: ['review'],
      remove: ['old'],
    });
    expect(first.done).toEqual([tagged, plain]);
    expect(await tags(tagged)).toEqual(['review']);
    expect(await tags(plain)).toEqual(['review']);
    expect((await bodiesOf(alice, tagged))[0]).toMatchObject({ value: 'comment' });

    const again = await ok(alice, 'tags', { ids: [tagged, plain], add: ['review'] });
    expect(again.skipped.map((s) => s.reason)).toEqual(['unchanged', 'unchanged']);
    const found = await ctx.as(alice, { method: 'GET', url: '/x/search?tag=review' });
    expect(found.json<{ total: number }>().total).toBe(2);

    expect((await bulk(alice, 'tags', { ids: [plain] })).statusCode).toBe(400);
    expect((await bulk(alice, 'tags', { ids: [plain], add: [' '] })).statusCode).toBe(400);
  });

  it('lets administrators alone transfer annotations, deleted ones included', async () => {
    const live = await create(alice, 'live');
    await grant(alice, live, bobId, 'read');
    const gone = await create(alice, 'gone');
    await ok(alice, 'delete', { ids: [gone] });
    const missing = randomUUID();

    expect((await bulk(alice, 'transfer', { ids: [live], to: bobId })).statusCode).toBe(403);
    expect((await bulk(root, 'transfer', { ids: [live], to: randomUUID() })).statusCode).toBe(400);

    const result = await ok(root, 'transfer', { ids: [live, gone, missing], to: bobId });
    expect(result.done).toEqual([live, gone]);
    expect(result.skipped).toEqual([{ id: missing, reason: 'not-found' }]);
    const owner = ['delete', 'read', 'share', 'update'];
    expect(await aclOf(live)).toEqual(owner.map((p) => `${bobId}/${p}`).sort());
    expect(await status(alice, live)).toBe(404);
    const read = await ctx.as(bob, { method: 'GET', url: `/annotations/${live}` });
    expect(read.json<{ creator: { id: string } }>().creator.id).toContain(bobId);
    expect((await ok(bob, 'restore', { ids: [gone] })).done).toEqual([gone]);
    const transfers = await ctx.db
      .selectFrom('annotation_events')
      .select(['annotation_id', 'actor_id', 'transferred_from', 'transferred_to'])
      .where('annotation_id', 'in', [live, gone])
      .where('transferred_to', 'is not', null)
      .orderBy('id')
      .execute();
    expect(transfers).toEqual(
      [live, gone].map((id) => ({
        annotation_id: id,
        actor_id: rootId,
        transferred_from: aliceId,
        transferred_to: bobId,
      })),
    );

    const again = await ok(root, 'transfer', { ids: [live], to: bobId });
    expect(again.skipped).toEqual([{ id: live, reason: 'unchanged' }]);
  });

  /**
   * Runs `edit` while a transfer of `id` to bob holds the annotation's row
   * lock, then commits the transfer and returns what the edit answered.
   */
  async function racingTransfer(id: string, edit: () => Promise<LightMyRequestResponse>) {
    const owner = ['delete', 'read', 'share', 'update'] as const;
    const { pending } = await ctx.db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('annotations')
        .select('id')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .execute();
      const pending = edit();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await trx
        .updateTable('annotations')
        .set({ created_by: bobId })
        .where('id', '=', id)
        .execute();
      await trx.deleteFrom('acl').where('annotation_id', '=', id).execute();
      await trx
        .insertInto('acl')
        .values(owner.map((permission) => ({ annotation_id: id, principal_id: bobId, permission })))
        .execute();
      // Wrapped, so that the transaction commits without waiting for the edit.
      return { pending };
    });
    return { response: await pending, owner: owner.map((p) => `${bobId}/${p}`) };
  }

  it('refuses an ACL edit that waited on a transfer away from its caller', async () => {
    const id = await create(alice, 'raced');
    const { response, owner } = await racingTransfer(id, () =>
      ctx.as(alice, {
        method: 'PUT',
        url: `/x/annotations/${id}/acl`,
        payload: [{ principal: PUBLIC_PRINCIPAL_ID, permission: 'read' }],
      }),
    );
    expect(response.statusCode).toBe(404);
    expect(await aclOf(id)).toEqual(owner);
  });

  it('skips a bulk ACL edit that waited on a transfer away from its caller', async () => {
    const id = await create(alice, 'raced in bulk');
    const { response, owner } = await racingTransfer(id, () =>
      bulk(alice, 'acl', {
        ids: [id],
        grant: [{ principal: PUBLIC_PRINCIPAL_ID, permission: 'read' }],
      }),
    );
    expect(response.json<BulkResult>().skipped).toEqual([{ id, reason: 'not-found' }]);
    expect(await aclOf(id)).toEqual(owner);
  });

  it('matches ids in either case and refuses ones that differ only in case', async () => {
    const id = await create(alice, 'upper');
    const upper = id.toUpperCase();
    const exported = await ctx.as(alice, {
      method: 'POST',
      url: '/x/annotations/export',
      payload: { ids: [upper], format: 'jsonld' },
    });
    expect(exported.json<{ total: number }>().total).toBe(1);
    expect(await ok(alice, 'delete', { ids: [upper] })).toEqual({ done: [id], skipped: [] });
    const twice = await bulk(alice, 'restore', { ids: [id, upper] });
    expect(twice.statusCode).toBe(400);
  });

  it("keeps the creator's permissions whatever the case of a revoked principal", async () => {
    const id = await create(alice, 'upper principal');
    await ok(alice, 'acl', { ids: [id], revoke: [{ principal: aliceId.toUpperCase() }] });
    expect(await aclOf(id)).toEqual(
      ['delete', 'read', 'share', 'update'].map((p) => `${aliceId}/${p}`),
    );
  });

  it('exports what the caller may read, as JSON-LD or TSV', async () => {
    const mine = await create(alice, 'exported', individual([{ id: 'HP:0001639', label: 'HCM' }]));
    const hidden = await create(bob, 'hidden');
    const exported = (format: string, user: TestUser | null = alice) =>
      ctx.as(user, {
        method: 'POST',
        url: '/x/annotations/export',
        payload: { ids: [mine, hidden], format },
      });

    const jsonld = await exported('jsonld');
    expect(jsonld.statusCode, jsonld.body).toBe(200);
    expect(jsonld.headers['content-type']).toContain('application/ld+json');
    const collection = jsonld.json<{ total: number; first: { items: { id: string }[] } }>();
    expect(collection.total).toBe(1);
    expect(collection.first.items[0]?.id).toContain(mine);

    const tsv = await exported('tsv');
    expect(tsv.headers['content-type']).toContain('text/tab-separated-values');
    const [header, row, extra] = tsv.body.trimEnd().split('\n');
    expect(header?.split('\t')).toEqual(expect.arrayContaining(['annotation', 'case']));
    expect(row).toContain('HP:0001639 HCM');
    expect(extra).toBeUndefined();

    const anonymous = await exported('jsonld', null);
    expect(anonymous.json<{ total: number }>().total).toBe(0);
  });

  it('creates a batch in order, all or none, and names the annotation at fault', async () => {
    const create = (annotations: unknown[]) =>
      ctx.as(alice, {
        method: 'POST',
        url: '/x/annotations/bulk-create',
        payload: { annotations },
      });
    const before = await ctx.db
      .selectFrom('annotations')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();

    const made = await create([annotationOn(PAGE, 'batch one'), annotationOn(PAGE, 'batch two')]);
    expect(made.statusCode, made.body).toBe(201);
    const { ids } = made.json<{ ids: string[] }>();
    expect(ids).toHaveLength(2);
    const texts = [];
    for (const id of ids) {
      const read = await ctx.as(alice, { method: 'GET', url: `/annotations/${id}` });
      texts.push(read.json<{ body: { value: string } }>().body.value);
    }
    expect(texts).toEqual(['batch one', 'batch two']);
    expect(await aclOf(ids[0] as string)).toEqual(
      ['delete', 'read', 'share', 'update'].map((p) => `${aliceId}/${p}`),
    );
    expect(await eventsFor(ids)).toEqual(ids.map((id) => `${id}/created`));

    const badProfile = await create([
      annotationOn(PAGE, 'fine'),
      annotationOn(PAGE, 'bad', individual([{ id: 'HP:12', label: 'short id' }])),
    ]);
    expect(badProfile.statusCode).toBe(422);
    expect(
      badProfile.json<{ errors: { instancePath: string }[] }>().errors[0]?.instancePath,
    ).toMatch(/^\/annotations\/1\/body\/0/);

    const badTarget = await create([{ ...annotationOn(PAGE, 'x'), target: 'not an iri' }]);
    expect(badTarget.statusCode).toBe(400);
    expect(badTarget.json<{ errors: { instancePath: string }[] }>().errors[0]?.instancePath).toBe(
      '/annotations/0/target',
    );

    const nested = await create([
      annotationOn(PAGE, 'fine'),
      { ...annotationOn(PAGE, 'x'), generator: { '@context': 'https://example.org/ctx' } },
    ]);
    expect(nested.statusCode).toBe(422);
    expect(nested.json<{ detail: string }>().detail).toMatch(/^\/annotations\/1\/generator/);

    const missingParent = await create([
      annotationOn(PAGE, 'fine'),
      {
        ...annotationOn(PAGE, 'reply'),
        motivation: 'replying',
        target: `https://annotations.test/annotations/${randomUUID()}`,
      },
    ]);
    expect(missingParent.statusCode).toBeGreaterThanOrEqual(400);
    expect(missingParent.json<{ detail: string }>().detail).toMatch(/^\/annotations\/1/);

    const after = await ctx.db
      .selectFrom('annotations')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(after.n)).toBe(Number(before.n) + 2);

    expect((await create([])).statusCode).toBe(400);
    const tooMany = Array.from({ length: 101 }, () => ({ type: 'Annotation', target: PAGE }));
    expect((await create(tooMany)).statusCode).toBe(400);
    const tooLarge = await create([annotationOn(PAGE, 'x'.repeat(1_100_000))]);
    expect(tooLarge.statusCode).toBe(413);
    expect(
      (
        await ctx.as(null, {
          method: 'POST',
          url: '/x/annotations/bulk-create',
          payload: { annotations: [annotationOn(PAGE)] },
        })
      ).statusCode,
    ).toBe(401);
  });
});
