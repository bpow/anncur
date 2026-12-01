/**
 * Bulk delete, restore and ACL changes (ADR 0042): per-annotation permission
 * checks with skipped ids reported, group moves through revoke and grant,
 * the creator's permissions kept, and one event per annotation changed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUBLIC_PRINCIPAL_ID } from '../db/index.js';
import {
  alice,
  annotationOn,
  bob,
  carol,
  createGroup,
  createTestContext,
  databaseUrl,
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
  let groupA: string;
  let groupB: string;

  async function create(user: TestUser, text = 'bulk'): Promise<string> {
    const res = await ctx.as(user, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, text),
    });
    expect(res.statusCode).toBe(201);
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
});
