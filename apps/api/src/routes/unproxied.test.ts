import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  alice,
  annotationOn,
  createTestContext,
  databaseUrl,
  type TestContext,
} from '../test/harness.js';

interface Doc {
  id: string;
  uris: { uri: string; relation: string }[];
  preferred?: string;
}

/** ADR 0049: proxied pages and the preferred address. */
describe.skipIf(!databaseUrl)('proxied documents', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext({ config: { proxySuffixes: ['libproxy.example.edu'] } });
  });
  afterAll(() => ctx.close());

  const register = (payload: object) =>
    ctx.as(alice, { method: 'POST', url: '/x/documents', payload });

  it('files a page under a listed proxy with the page it stands for', async () => {
    const direct = await register({ uri: 'https://www.journal.example/articles/a1', links: [] });
    expect(direct.statusCode).toBe(201);
    const proxied = await register({
      uri: 'https://www-journal-example.libproxy.example.edu/articles/a1',
      links: [],
    });
    expect(proxied.statusCode).toBe(200);
    const doc = proxied.json<Doc>();
    expect(doc.id).toBe(direct.json<Doc>().id);
    expect(doc.uris).toEqual([
      { uri: 'https://www.journal.example/articles/a1', relation: 'self' },
      { uri: 'https://www-journal-example.libproxy.example.edu/articles/a1', relation: 'self' },
    ]);
    expect(doc.preferred).toBe('https://www.journal.example/articles/a1');
  });

  it('records the unproxied address of a page first seen through the proxy', async () => {
    const proxied = await register({
      uri: 'http://www-journal-example.libproxy.example.edu:2048/articles/a2',
      links: [{ uri: '/articles/a2/full', relation: 'canonical' }],
    });
    expect(proxied.statusCode).toBe(201);
    const doc = proxied.json<Doc>();
    expect(doc.uris.filter((u) => u.relation === 'unproxied').map((u) => u.uri)).toEqual([
      'https://www.journal.example/articles/a2',
      'https://www.journal.example/articles/a2/full',
    ]);
    expect(doc.preferred).toBe('https://www.journal.example/articles/a2');

    const direct = await ctx.as(alice, {
      method: 'GET',
      url: `/x/documents?uri=${encodeURIComponent('https://www.journal.example/articles/a2/full')}`,
    });
    expect(direct.json<Doc>().id).toBe(doc.id);
  });

  it('reads the hyphens of a proxied host by the hosts documents are known at', async () => {
    const unproxied = (doc: Doc) =>
      doc.uris.filter((u) => u.relation === 'unproxied').map((u) => u.uri);
    const proxied = 'https://www-hyphen-press-example.libproxy.example.edu/p';
    const unknown = await register({ uri: `${proxied}/1`, links: [] });
    expect(unproxied(unknown.json<Doc>())).toEqual(['https://www.hyphen.press.example/p/1']);

    await register({ uri: 'https://www.hyphen-press.example/p/0', links: [] });
    const known = await register({ uri: `${proxied}/2`, links: [] });
    expect(unproxied(known.json<Doc>())).toEqual(['https://www.hyphen-press.example/p/2']);
  });

  it('unproxies the dotted form', async () => {
    const dotted = await register({
      uri: 'https://www.dotted.example.libproxy.example.edu/d/1',
      links: [],
    });
    expect(dotted.json<Doc>().preferred).toBe('https://www.dotted.example/d/1');
  });

  it('recognises an unlisted proxy by the canonical link it leaves alone', async () => {
    const proxied = await register({
      uri: 'https://www-journal-example.ezproxy.other.example/articles/a3?casa_token=t',
      links: [{ uri: 'https://www.journal.example/articles/a3', relation: 'canonical' }],
    });
    const doc = proxied.json<Doc>();
    expect(doc.uris.map((u) => u.relation).sort()).toEqual(['canonical', 'self', 'unproxied']);
    expect(doc.preferred).toBe('https://www.journal.example/articles/a3');
  });

  it('takes no evidence from a link the guards discard', async () => {
    await register({ uri: 'https://www.guarded.example/articles/g1', links: [] });
    const page = 'https://www-guarded-example.unlisted.example/articles/g1';
    const response = await register({
      uri: page,
      links: [{ uri: 'https://www.guarded.example/', relation: 'canonical' }],
    });
    expect(response.statusCode).toBe(201);
    expect(response.json<Doc>().uris).toEqual([{ uri: page, relation: 'self' }]);
  });

  it("reads a rewritten link's host as the page's canonical link names it", async () => {
    const response = await register({
      uri: 'https://review-press-example.libproxy.example.edu/r/1',
      links: [
        { uri: 'https://review-press.example/r/1', relation: 'canonical' },
        { uri: '/r/1.pdf', relation: 'pdf_url' },
      ],
    });
    expect(
      response
        .json<Doc>()
        .uris.filter((u) => u.relation === 'unproxied')
        .map((u) => u.uri),
    ).toEqual(['https://review-press.example/r/1.pdf']);
  });

  it('prefers the DOI to a listed proxy whose publisher page is not on the document', async () => {
    const created = await register({
      uri: 'https://placeholder.example/s/1',
      links: [{ uri: '10.1000/s1', relation: 'doi' }],
    });
    const { id } = created.json<Doc>();
    // As when the publisher's page is another document, so that no unproxied link was recorded.
    const proxied = 'https://www-separate-example.libproxy.example.edu/s/1';
    await ctx.db
      .updateTable('document_uris')
      .set({ uri: proxied, uri_normalized: proxied })
      .where('document_id', '=', id)
      .where('relation', '=', 'self')
      .execute();
    const doc = await ctx.as(alice, { method: 'GET', url: `/x/documents/${id}` });
    expect(doc.json<Doc>().preferred).toBe('https://doi.org/10.1000/s1');
    const grouped = await ctx.as(alice, {
      method: 'GET',
      url: `/x/documents?uri=${encodeURIComponent(proxied)}`,
    });
    expect(grouped.json<Doc>().preferred).toBe('https://doi.org/10.1000/s1');
  });

  it('takes the shape of a host alone as no evidence, nor the word of a client', async () => {
    const page = 'https://www-journal-example.ezproxy.other.example/articles/a4';
    const response = await register({
      uri: page,
      links: [{ uri: 'https://www.journal.example/articles/a1', relation: 'unproxied' }],
    });
    expect(response.statusCode).toBe(201);
    expect(response.json<Doc>().uris).toEqual([{ uri: page, relation: 'self' }]);
  });

  it('files an annotation made through a listed proxy with the page it stands for', async () => {
    const direct = await register({ uri: 'https://www.journal.example/articles/a5', links: [] });
    const created = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: { 'content-type': 'application/ld+json' },
      payload: annotationOn('https://www-journal-example.libproxy.example.edu/articles/a5'),
    });
    expect(created.statusCode).toBe(201);
    const found = await ctx.as(alice, {
      method: 'GET',
      url: `/x/search?uri=${encodeURIComponent('https://www.journal.example/articles/a5')}`,
    });
    expect(found.json<{ total: number }>().total).toBe(1);
    const doc = await ctx.as(alice, {
      method: 'GET',
      url: `/x/documents/${direct.json<Doc>().id}`,
    });
    expect(doc.json<Doc>().preferred).toBe('https://www.journal.example/articles/a5');
  });

  it('prefers an open copy to the publisher and the proxy', async () => {
    const doi = { uri: '10.1000/a6', relation: 'doi' };
    const proxied = await register({
      uri: 'https://www-journal-example.libproxy.example.edu/articles/a6',
      links: [doi],
    });
    expect(proxied.json<Doc>().preferred).toBe('https://www.journal.example/articles/a6');
    const open = await register({
      uri: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000006/',
      links: [doi],
    });
    expect(open.json<Doc>().id).toBe(proxied.json<Doc>().id);
    expect(open.json<Doc>().preferred).toBe('https://pmc.ncbi.nlm.nih.gov/articles/PMC0000006/');
  });
});
