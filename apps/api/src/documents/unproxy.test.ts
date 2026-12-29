import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alice, createTestContext, databaseUrl, type TestContext } from '../test/harness.js';
import { recordUnproxied } from './unproxy.js';

describe.skipIf(!databaseUrl)('recording unproxied addresses', () => {
  let ctx: TestContext;
  const SUFFIXES = ['libproxy.example.edu', '*.hosted.example'];
  const register = async (uri: string, links: object[] = []) => {
    const response = await ctx.as(alice, {
      method: 'POST',
      url: '/x/documents',
      payload: { uri, links },
    });
    return response.json<{ id: string; preferred?: string }>();
  };
  const unproxied = (id: string) =>
    ctx.db
      .selectFrom('document_uris')
      .select(['uri', 'claimant_normalized'])
      .where('document_id', '=', id)
      .where('relation', '=', 'unproxied')
      .orderBy('uri')
      .execute();

  beforeAll(async () => {
    // No proxy is listed yet, so these are recorded as any other page.
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it('adds the address to its document, reports one held elsewhere, and can be repeated', async () => {
    const alone = await register(
      'http://www-journal-example.libproxy.example.edu/a/1?utm_source=x',
    );
    await register('https://www-journal-example.libproxy.example.edu/a/2', [
      { uri: 'https://www.journal.example/a/2', relation: 'canonical' },
    ]);
    const proxied = await register('https://www-journal-example.libproxy.example.edu/a/3');
    const direct = await register('https://www.journal.example/a/3');
    await register('https://my-blog.example.org/a/4');
    await register('https://www-journal-example.inst.hosted.example:8443/a/5');
    const first = await register('https://www-journal-example.libproxy.example.edu/a/6');
    const second = await register('https://www-journal-example.inst.hosted.example/a/6');
    expect(alone.preferred).toBe(
      'http://www-journal-example.libproxy.example.edu/a/1?utm_source=x',
    );

    const expected = {
      added: 3,
      known: 1,
      conflicts: [
        {
          documents: [proxied.id, direct.id],
          proxied: 'https://www-journal-example.libproxy.example.edu/a/3',
          unproxied: 'https://www.journal.example/a/3',
        },
        // Two proxies' pages of one article: the count foresees what the first would be given.
        {
          documents: [second.id, first.id],
          proxied: 'https://www-journal-example.inst.hosted.example/a/6',
          unproxied: 'https://www.journal.example/a/6',
        },
      ],
    };
    expect(await recordUnproxied(ctx.db, SUFFIXES, false)).toEqual(expected);
    expect(await unproxied(alone.id)).toEqual([]);

    expect(await recordUnproxied(ctx.db, SUFFIXES, true)).toEqual(expected);
    expect(await unproxied(alone.id)).toEqual([
      {
        uri: 'https://www.journal.example/a/1',
        claimant_normalized: 'https://www-journal-example.libproxy.example.edu/a/1',
      },
    ]);
    expect(await unproxied(proxied.id)).toEqual([]);
    const after = await ctx.as(alice, { method: 'GET', url: `/x/documents/${alone.id}` });
    expect(after.json<{ preferred: string }>().preferred).toBe('https://www.journal.example/a/1');

    expect(await recordUnproxied(ctx.db, SUFFIXES, true)).toEqual({
      ...expected,
      added: 0,
      known: 4,
    });
    expect(await recordUnproxied(ctx.db, [], true)).toEqual({ added: 0, known: 0, conflicts: [] });
  });
});
