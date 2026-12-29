/**
 * Evaluations (ADR 0050): who may read and make them follows `read` on the
 * annotation through every path that reports them, and staleness follows
 * the annotation's version. Their event has its test in events.test.ts.
 */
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
  root,
  type TestContext,
  type TestUser,
} from '../test/harness.js';

const PAGE = 'https://example.org/evaluated';
const LD_JSON = { 'content-type': 'application/ld+json' };

interface Created {
  id: string;
  iri: string;
}

interface Counts {
  agree: number;
  disagree: number;
}
interface Evaluation {
  evaluator: { id: string; displayName?: string };
  verdict: string;
  comment?: string;
  annotationVersion: number;
  stale: boolean;
  created: string;
  modified: string;
}
interface Summary {
  current: Counts;
  stale: Counts;
  mine?: Evaluation;
}

describe.skipIf(!databaseUrl)('evaluations', () => {
  let ctx: TestContext;
  let curators: string;
  let bobId: string;

  async function create(user: TestUser, text: string): Promise<Created> {
    const res = await ctx.as(user, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, text),
    });
    expect(res.statusCode).toBe(201);
    const iri = res.json<{ id: string }>().id;
    return { id: iri.split('/').pop() as string, iri };
  }

  async function grant(user: TestUser, ann: Created, principal: string, permission = 'read') {
    const res = await ctx.as(user, {
      method: 'POST',
      url: `/x/annotations/${ann.id}/acl`,
      payload: { principal, permission },
    });
    expect(res.statusCode).toBe(201);
  }

  /** An annotation of alice's that the curators (bob) and carol may read. */
  async function shared(text: string): Promise<Created> {
    const ann = await create(alice, text);
    await grant(alice, ann, curators);
    const carolId = (await ctx.as(carol, { method: 'GET', url: '/x/me' })).json<{ id: string }>()
      .id;
    await grant(alice, ann, carolId);
    return ann;
  }

  function evaluate(user: TestUser | null, ann: Created, payload: Record<string, unknown>) {
    return ctx.as(user, {
      method: 'PUT',
      url: `/x/annotations/${ann.id}/evaluations/mine`,
      payload,
    });
  }

  function list(user: TestUser | null, ann: Created) {
    return ctx.as(user, { method: 'GET', url: `/x/annotations/${ann.id}/evaluations` });
  }

  async function searched(user: TestUser | null, query = ''): Promise<Record<string, Summary>> {
    const res = await ctx.as(user, {
      method: 'GET',
      url: `/x/search?uri=${encodeURIComponent(PAGE)}&limit=200${query}`,
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ evaluations?: Record<string, Summary> }>().evaluations ?? {};
  }

  async function edit(user: TestUser, ann: Created, text: string) {
    const res = await ctx.as(user, {
      method: 'PUT',
      url: `/annotations/${ann.id}`,
      headers: { ...LD_JSON, 'if-match': '*' },
      payload: annotationOn(PAGE, text),
    });
    expect(res.statusCode).toBe(200);
  }

  beforeAll(async () => {
    ctx = await createTestContext();
    await ctx.as(alice, { method: 'GET', url: '/x/me' });
    bobId = (await ctx.as(bob, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    await ctx.as(carol, { method: 'GET', url: '/x/me' });
    curators = await createGroup(ctx, 'curators', [bob]);
    await ctx.as(root, { method: 'GET', url: '/x/me' });
    await ctx.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('subject', '=', root.sub)
      .execute();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('lets a reader through a group evaluate, and every reader see who did', async () => {
    const ann = await shared('group readable');
    const made = await evaluate(bob, ann, { verdict: 'disagree', comment: 'Wrong transcript.' });
    expect(made.statusCode).toBe(200);
    expect(made.json()).toMatchObject({
      evaluator: { id: bobId, displayName: 'Bob Reviewer' },
      verdict: 'disagree',
      comment: 'Wrong transcript.',
      annotationVersion: 1,
      stale: false,
    });

    for (const reader of [alice, bob, carol]) {
      const res = await list(reader, ann);
      expect(res.statusCode).toBe(200);
      const body = res.json<{ summary: Summary; items: Evaluation[] }>();
      expect(body.items).toHaveLength(1);
      expect(body.items[0]?.evaluator.displayName).toBe('Bob Reviewer');
      expect(body.summary.current).toEqual({ agree: 0, disagree: 1 });
      expect(body.summary.mine?.verdict).toBe(reader === bob ? 'disagree' : undefined);
    }
  });

  it('hides evaluations from, and refuses them by, whoever cannot read the annotation', async () => {
    const ann = await create(alice, 'private');
    expect((await list(bob, ann)).statusCode).toBe(404);
    expect((await list(null, ann)).statusCode).toBe(404);
    expect((await evaluate(bob, ann, { verdict: 'agree' })).statusCode).toBe(404);
    const withdrawn = await ctx.as(bob, {
      method: 'DELETE',
      url: `/x/annotations/${ann.id}/evaluations/mine`,
    });
    expect(withdrawn.statusCode).toBe(404);
  });

  it('shows the public the evaluations of a public annotation, and takes none from it', async () => {
    const ann = await shared('public');
    await grant(alice, ann, PUBLIC_PRINCIPAL_ID);
    expect((await evaluate(carol, ann, { verdict: 'agree' })).statusCode).toBe(200);
    const res = await list(null, ann);
    expect(res.statusCode).toBe(200);
    expect(res.json<{ summary: Summary }>().summary.current).toEqual({ agree: 1, disagree: 0 });
    expect((await evaluate(null, ann, { verdict: 'agree' })).statusCode).toBe(401);
    expect((await searched(null))[ann.iri]?.current).toEqual({ agree: 1, disagree: 0 });
  });

  it('follows the annotation when its sharing changes', async () => {
    const ann = await shared('unshared later');
    expect((await evaluate(bob, ann, { verdict: 'agree' })).statusCode).toBe(200);
    expect((await searched(carol))[ann.iri]?.current.agree).toBe(1);

    const revoked = await ctx.as(alice, {
      method: 'DELETE',
      url: `/x/annotations/${ann.id}/acl/${curators}/read`,
    });
    expect(revoked.statusCode).toBe(204);
    // Bob lost read: he sees nothing and can change nothing, and the others still see his verdict.
    expect((await list(bob, ann)).statusCode).toBe(404);
    expect((await searched(bob))[ann.iri]).toBeUndefined();
    expect((await evaluate(bob, ann, { verdict: 'disagree' })).statusCode).toBe(404);
    expect((await list(carol, ann)).json<{ items: Evaluation[] }>().items).toHaveLength(1);
  });

  it('refuses the creator, and bad input', async () => {
    const ann = await shared('own');
    const own = await evaluate(alice, ann, { verdict: 'agree' });
    expect(own.statusCode).toBe(403);
    expect((await evaluate(bob, ann, { verdict: 'maybe' })).statusCode).toBe(400);
    expect((await evaluate(bob, ann, { verdict: 'agree', comment: '' })).statusCode).toBe(400);
    expect((await evaluate(bob, ann, { verdict: 'agree', score: 5 })).statusCode).toBe(400);
    expect((await list(alice, ann)).json<{ items: Evaluation[] }>().items).toEqual([]);
  });

  it('replaces a verdict instead of adding one, and drops the comment with it', async () => {
    const ann = await shared('changed mind');
    await evaluate(bob, ann, { verdict: 'disagree', comment: 'Not convinced.' });
    const changed = await evaluate(bob, ann, { verdict: 'agree' });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).not.toHaveProperty('comment');
    const body = (await list(alice, ann)).json<{ summary: Summary; items: Evaluation[] }>();
    expect(body.items).toHaveLength(1);
    expect(body.summary.current).toEqual({ agree: 1, disagree: 0 });

    const withdrawn = await ctx.as(bob, {
      method: 'DELETE',
      url: `/x/annotations/${ann.id}/evaluations/mine`,
    });
    expect(withdrawn.statusCode).toBe(204);
    expect((await list(alice, ann)).json<{ items: Evaluation[] }>().items).toEqual([]);
    // Withdrawing again is a no-op.
    const again = await ctx.as(bob, {
      method: 'DELETE',
      url: `/x/annotations/${ann.id}/evaluations/mine`,
    });
    expect(again.statusCode).toBe(204);
  });

  it('marks evaluations stale when the annotation is edited, until they are renewed', async () => {
    const ann = await shared('v1');
    await evaluate(bob, ann, { verdict: 'agree' });
    await evaluate(carol, ann, { verdict: 'disagree' });
    await edit(alice, ann, 'v2');

    let summary = (await list(bob, ann)).json<{ summary: Summary }>().summary;
    expect(summary.current).toEqual({ agree: 0, disagree: 0 });
    expect(summary.stale).toEqual({ agree: 1, disagree: 1 });
    expect(summary.mine).toMatchObject({ stale: true, annotationVersion: 1 });
    expect((await searched(bob))[ann.iri]).toMatchObject({
      current: { agree: 0, disagree: 0 },
      stale: { agree: 1, disagree: 1 },
      mine: { verdict: 'agree', stale: true },
    });

    const renewed = await evaluate(bob, ann, { verdict: 'agree' });
    expect(renewed.json()).toMatchObject({ stale: false, annotationVersion: 2 });
    summary = (await list(carol, ann)).json<{ summary: Summary }>().summary;
    expect(summary.current).toEqual({ agree: 1, disagree: 0 });
    expect(summary.stale).toEqual({ agree: 0, disagree: 1 });
  });

  it('refuses a verdict on a version its evaluator did not see', async () => {
    const ann = await shared('seen');
    const modifiedNow = async () =>
      (await ctx.as(bob, { method: 'GET', url: `/annotations/${ann.id}` })).json<{
        modified: string;
      }>().modified;
    const seen = await modifiedNow();
    await edit(alice, ann, 'unseen');

    const refused = await evaluate(bob, ann, { verdict: 'agree', annotationModified: seen });
    expect(refused.statusCode).toBe(409);
    expect((await list(bob, ann)).json<{ items: Evaluation[] }>().items).toEqual([]);

    const accepted = await evaluate(bob, ann, {
      verdict: 'agree',
      annotationModified: await modifiedNow(),
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ stale: false, annotationVersion: 2 });
  });

  it('gives every write a later `modified`, so that it names one version', async () => {
    const ann = await shared('same instant');
    // The annotation as last written a minute from now: any write lands "before" it by the clock.
    const ahead = new Date(Date.now() + 60_000);
    await ctx.db
      .updateTable('annotations')
      .set({ updated_at: ahead })
      .where('id', '=', ann.id)
      .execute();
    const modifiedNow = async () =>
      (await ctx.as(bob, { method: 'GET', url: `/annotations/${ann.id}` })).json<{
        modified: string;
      }>().modified;
    const seen = await modifiedNow();
    expect(seen).toBe(ahead.toISOString());

    await edit(alice, ann, 'edited within the same instant');
    const afterEdit = await modifiedNow();
    expect(Date.parse(afterEdit)).toBeGreaterThan(Date.parse(seen));
    const refused = await evaluate(bob, ann, { verdict: 'agree', annotationModified: seen });
    expect(refused.statusCode).toBe(409);

    // A bulk change is a write too.
    const tagged = await ctx.as(alice, {
      method: 'POST',
      url: '/x/annotations/bulk-tags',
      payload: { ids: [ann.id], add: ['checked'] },
    });
    expect(tagged.statusCode).toBe(200);
    expect(Date.parse(await modifiedNow())).toBeGreaterThan(Date.parse(afterEdit));
  });

  it('leaves evaluations current when only the sharing changes', async () => {
    const ann = await shared('reshared');
    await evaluate(bob, ann, { verdict: 'agree' });
    await grant(alice, ann, PUBLIC_PRINCIPAL_ID);
    expect((await list(bob, ann)).json<{ summary: Summary }>().summary.mine?.stale).toBe(false);
  });

  it('does not change the annotation', async () => {
    const ann = await shared('untouched');
    const before = await ctx.as(alice, { method: 'GET', url: `/annotations/${ann.id}` });
    await evaluate(bob, ann, { verdict: 'disagree', comment: 'No.' });
    const after = await ctx.as(alice, { method: 'GET', url: `/annotations/${ann.id}` });
    expect(after.headers['etag']).toBe(before.headers['etag']);
    expect(after.json()).toEqual(before.json());
  });

  it('reports no summary in search for annotations nobody evaluated', async () => {
    const ann = await shared('quiet');
    expect((await searched(alice))[ann.iri]).toBeUndefined();
  });

  it('hides the evaluations of a deleted annotation and brings them back when it is restored', async () => {
    const ann = await shared('deleted');
    await evaluate(bob, ann, { verdict: 'agree' });
    const deleted = await ctx.as(alice, {
      method: 'DELETE',
      url: `/annotations/${ann.id}`,
      headers: { 'if-match': '*' },
    });
    expect(deleted.statusCode).toBe(204);
    expect((await list(alice, ann)).statusCode).toBe(404);
    expect((await evaluate(carol, ann, { verdict: 'agree' })).statusCode).toBe(404);
    expect(await searched(alice, '&deleted=true')).not.toHaveProperty(ann.iri);

    const restored = await ctx.as(alice, {
      method: 'POST',
      url: '/x/annotations/bulk-restore',
      payload: { ids: [ann.id] },
    });
    expect(restored.statusCode).toBe(200);
    const summary = (await list(alice, ann)).json<{ summary: Summary }>().summary;
    // Deleting and restoring each moved the version on, so the verdict is of an earlier one.
    expect(summary.stale).toEqual({ agree: 1, disagree: 0 });
  });

  it('stops counting a verdict by someone the annotation is transferred to', async () => {
    const ann = await shared('handed over');
    await evaluate(bob, ann, { verdict: 'agree' });
    const moved = await ctx.as(root, {
      method: 'POST',
      url: '/x/annotations/bulk-transfer',
      payload: { ids: [ann.id], to: bobId },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json<{ done: string[] }>().done).toEqual([ann.id]);
    expect((await list(carol, ann)).json<{ items: Evaluation[] }>().items).toEqual([]);
    expect((await evaluate(bob, ann, { verdict: 'agree' })).statusCode).toBe(403);
  });

  it('leaves current verdicts current, and stale ones stale, through a transfer', async () => {
    const ann = await shared('v1');
    await evaluate(bob, ann, { verdict: 'disagree' });
    await edit(alice, ann, 'v2');
    await evaluate(carol, ann, { verdict: 'agree' });
    const rootId = (await ctx.as(root, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    const moved = await ctx.as(root, {
      method: 'POST',
      url: '/x/annotations/bulk-transfer',
      payload: { ids: [ann.id], to: rootId },
    });
    expect(moved.json<{ done: string[] }>().done).toEqual([ann.id]);
    const summary = (await list(carol, ann)).json<{ summary: Summary }>().summary;
    expect(summary.current).toEqual({ agree: 1, disagree: 0 });
    expect(summary.stale).toEqual({ agree: 0, disagree: 1 });
  });

  it('refuses an access token, which no scope lets evaluate', async () => {
    const ann = await shared('token');
    const me = (await ctx.as(bob, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    const issued = await ctx.as(bob, {
      method: 'POST',
      url: `/x/users/${me}/tokens`,
      payload: { name: 'script', scopes: ['annotations:write'], expiresInDays: 1 },
    });
    expect(issued.statusCode).toBe(201);
    const authorization = `Bearer ${issued.json<{ token: string }>().token}`;
    const put = await ctx.app.inject({
      method: 'PUT',
      url: `/x/annotations/${ann.id}/evaluations/mine`,
      headers: { authorization },
      payload: { verdict: 'agree' },
    });
    expect(put.statusCode).toBe(403);
    const read = await ctx.app.inject({
      method: 'GET',
      url: `/x/annotations/${ann.id}/evaluations`,
      headers: { authorization },
    });
    expect(read.statusCode).toBe(200);
  });
});
