/**
 * `/x/search`: document identity including equivalent URIs, full text over
 * bodies and quotes, the filters the OpenAPI document defines, paging and
 * totals. Permission filtering is covered in acl.test.ts.
 */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROFILE_BASE } from '@anncur/model';
import {
  alice,
  annotationOn,
  bob,
  createTestContext,
  databaseUrl,
  type TestContext,
} from '../test/harness.js';

const PAGE = 'https://journal.example/article/42?utm_campaign=x';
const LD_JSON = { 'content-type': 'application/ld+json' };

describe.skipIf(!databaseUrl)('search', () => {
  let ctx: TestContext;
  let documentId: string;
  const ids: string[] = [];

  const search = async (query: string) => {
    const res = await ctx.as(alice, { method: 'GET', url: `/x/search?${query}` });
    expect(res.statusCode).toBe(200);
    return res.json<{ total: number; items: { id: string; body?: { value?: string } }[] }>();
  };

  beforeAll(async () => {
    ctx = await createTestContext();
    const registered = await ctx.as(alice, {
      method: 'POST',
      url: '/x/documents',
      payload: {
        uri: PAGE,
        title: 'Article 42',
        links: [
          { uri: 'https://doi.org/10.1000/xyz42', relation: 'canonical' },
          { uri: '10.1000/XYZ42', relation: 'doi' },
        ],
      },
    });
    expect(registered.statusCode).toBe(201);
    documentId = registered.json<{ id: string }>().id;

    const inputs = [
      annotationOn(PAGE, 'The mitochondria is the powerhouse of the cell'),
      annotationOn(PAGE, 'Segregation analysis supports pathogenicity', {
        motivation: 'classifying',
        body: {
          type: 'StructuredBody',
          profile: `${PROFILE_BASE}evidence-excerpt/1`,
          purpose: 'classifying',
          value: { kind: 'segregation' },
        },
      }),
      annotationOn(PAGE, 'tagged', {
        motivation: 'tagging',
        body: { type: 'TextualBody', value: 'review', purpose: 'tagging' },
      }),
      annotationOn('https://elsewhere.example/other', 'unrelated powerhouse talk'),
    ];
    for (const [i, input] of inputs.entries()) {
      const res = await ctx.as(i === 3 ? bob : alice, {
        method: 'POST',
        url: '/annotations/',
        headers: LD_JSON,
        payload: input,
      });
      expect(res.statusCode).toBe(201);
      ids.push(res.json<{ id: string }>().id);
      await ctx.as(i === 3 ? bob : alice, {
        method: 'POST',
        url: `/x/annotations/${ids[i]?.split('/').pop()}/acl`,
        payload: { principal: '00000000-0000-0000-0000-000000000001', permission: 'read' },
      });
    }
    const orphaned = annotationOn(PAGE, 'lost its anchor');
    (orphaned.target as Record<string, unknown>)['anchoring'] = { state: 'orphaned' };
    const res = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: orphaned,
    });
    expect(res.statusCode).toBe(201);
    ids.push(res.json<{ id: string }>().id);
  });
  afterAll(() => ctx.close());

  it('finds a document by any of its equivalent URIs', async () => {
    for (const uri of [
      PAGE,
      'http://journal.example/article/42',
      'https://doi.org/10.1000/xyz42',
      'doi:10.1000/xyz42',
    ]) {
      const result = await search(`uri=${encodeURIComponent(uri)}`);
      expect(result.total, uri).toBe(4);
    }
    expect((await search(`document=${documentId}`)).total).toBe(4);
    expect((await search(`uri=${encodeURIComponent('https://nowhere.example/')}`)).total).toBe(0);
  });

  it('searches bodies and quotes with Postgres full text', async () => {
    const bodies = await search('text=powerhouse');
    expect(bodies.total).toBe(2);
    const scoped = await search(`text=powerhouse&uri=${encodeURIComponent(PAGE)}`);
    expect(scoped.total).toBe(1);
    expect(scoped.items[0]?.body?.value).toMatch(/mitochondria/);
    const stemmed = await search('text=powerhouses');
    expect(stemmed.total).toBe(2);
    const quotes = await search('text=quoted');
    expect(quotes.total).toBe(5);
    const phrase = await search(`text=${encodeURIComponent('"powerhouse of the cell"')}`);
    expect(phrase.total).toBe(1);
  });

  it("searches the annotated document's title", async () => {
    const onPage = (await search(`document=${documentId}`)).total;
    expect((await search('title=article')).total).toBe(onPage);
    expect((await search('title=ARTICLE')).total).toBe(onPage);
    expect((await search('title=articles')).total).toBe(onPage);
    expect((await search('title=elsewhere')).total).toBe(0);
    const combined = await search('title=article&text=powerhouse');
    expect(combined.total).toBe(1);
    expect(combined.items[0]?.body?.value).toMatch(/mitochondria/);
  });

  it('applies the documented filters', async () => {
    expect((await search('motivation=tagging')).total).toBe(1);
    expect((await search('purpose=classifying')).total).toBe(1);
    expect(
      (await search(`profile=${encodeURIComponent(`${PROFILE_BASE}evidence-excerpt/1`)}`)).total,
    ).toBe(1);
    expect((await search('state=orphaned')).total).toBe(1);
    const me = await ctx.as(bob, { method: 'GET', url: '/x/me' });
    expect((await search(`creator=${me.json<{ id: string }>().id}`)).total).toBe(1);
    const future = new Date(Date.now() + 60_000).toISOString();
    expect((await search(`since=${encodeURIComponent(future)}`)).total).toBe(0);
    expect((await search(`until=${encodeURIComponent(future)}`)).total).toBe(5);
    expect((await search('tag=review')).total).toBe(1);
    expect((await search('tag=powerhouse')).total).toBe(0);
    expect((await search('tag=Review')).total).toBe(0);
    expect((await search('tag=Review&tagIgnoreCase=true')).total).toBe(1);
    expect((await search('tag=evi&tagSubstring=true')).total).toBe(1);
    expect((await search('tag=EVI&tagSubstring=true')).total).toBe(0);
    expect((await search('tag=EVI&tagSubstring=true&tagIgnoreCase=true')).total).toBe(1);
    expect((await search('tag=r_view&tagSubstring=true')).total).toBe(0);
    expect((await search('tag=%25&tagSubstring=true')).total).toBe(0);
  });

  it('groups matching annotations by document', async () => {
    const groups = async (query: string) => {
      const res = await ctx.as(alice, { method: 'GET', url: `/x/search/documents?${query}` });
      expect(res.statusCode).toBe(200);
      return res.json<{
        total: number;
        items: { document?: { id: string; title?: string }; count: number; latest: string }[];
      }>();
    };
    const all = await groups('');
    expect(all.total).toBe(2);
    expect(all.items.map((g) => g.count)).toEqual([4, 1]);
    expect(all.items[0]?.document).toMatchObject({ id: documentId, title: 'Article 42' });
    expect(all.items.map((g) => g.latest)).toEqual(
      [...all.items.map((g) => g.latest)].sort().reverse(),
    );
    const oldest = await groups('order=asc');
    expect(oldest.items.map((g) => g.count)).toEqual([1, 4]);
    const powerhouse = await groups('text=powerhouse');
    expect(powerhouse.items.map((g) => g.count)).toEqual([1, 1]);
    const paged = await groups('limit=1&offset=1');
    expect(paged.total).toBe(2);
    expect(paged.items.map((g) => g.count)).toEqual([1]);
    expect((await groups(`uri=${encodeURIComponent('https://nowhere.example/')}`)).total).toBe(0);
  });

  it('pages with offset and a total, in either order', async () => {
    const page = await search('limit=2&offset=1&sort=created&order=asc');
    expect(page.total).toBe(5);
    expect(page.items.map((i) => i.id)).toEqual(ids.slice(1, 3));
    const desc = await search('limit=1');
    expect(desc.items[0]?.id).toBe(ids[4]);
    const bad = await ctx.as(alice, { method: 'GET', url: '/x/search?limit=0' });
    expect(bad.statusCode).toBe(400);
  });

  describe('following next', () => {
    const SAME = 'https://journal.example/same-time';
    const get = (query: string) =>
      ctx.as(alice, { method: 'GET', url: `/x/search?uri=${encodeURIComponent(SAME)}&${query}` });
    const make = async () => {
      const res = await ctx.as(alice, {
        method: 'POST',
        url: '/annotations/',
        headers: LD_JSON,
        payload: annotationOn(SAME, 'one of several'),
      });
      expect(res.statusCode).toBe(201);
      return res.json<{ id: string }>().id;
    };
    const uuid = (iri: string) => iri.split('/').at(-1) ?? '';
    interface Page {
      total: number;
      items: { id: string }[];
      next?: string;
    }

    it.each(['asc', 'desc'])(
      'reads every annotation once, %s, whatever is added or deleted',
      async (order) => {
        const made: string[] = [];
        for (let i = 0; i < 7; i++) made.push(await make());
        // Pairs a microsecond apart, and two at the same time.
        for (const [i, iri] of made.entries()) {
          await ctx.db
            .updateTable('annotations')
            .set({
              created_at: sql`'2020-01-01T00:00:00Z'::timestamptz + ${Math.min(i, 5)} * interval '1 microsecond'`,
            })
            .where('id', '=', uuid(iri))
            .execute();
        }
        const all = (await get(`order=${order}`)).json<Page>();
        expect(all.next).toBeUndefined();
        const expected = all.items.map((a) => a.id);

        const seen: string[] = [];
        let after = '';
        for (let page = 0; page < 10; page++) {
          const res = (await get(`order=${order}&limit=2${after}`)).json<Page>();
          seen.push(...res.items.map((a) => a.id));
          if (res.next === undefined) break;
          after = `&after=${res.next}`;
          if (page === 0) {
            await ctx.db
              .updateTable('annotations')
              .set({ deleted_at: new Date() })
              .where('id', '=', uuid(seen[1] ?? ''))
              .execute();
          }
        }
        expect(seen).toEqual(expected);
        await ctx.db
          .updateTable('annotations')
          .set({ deleted_at: new Date() })
          .where('id', 'in', made.map(uuid))
          .execute();
      },
    );

    it('counts everything on every page', async () => {
      const made = [await make(), await make(), await make()];
      const first = (await get('limit=2')).json<Page>();
      const second = (await get(`limit=2&after=${first.next}`)).json<Page>();
      expect([first.total, second.total]).toEqual([3, 3]);
      expect(second.items.map((a) => a.id)).toEqual([made[0]]);
      expect(second.next).toBeUndefined();
    });

    it('refuses a cursor it did not give, or one of another ordering', async () => {
      const { next } = (await get('limit=1')).json<Page>();
      expect((await get(`limit=1&after=${next}&order=asc`)).statusCode).toBe(400);
      expect((await get(`limit=1&after=${next}&sort=modified`)).statusCode).toBe(400);
      const id = '00000000-0000-4000-8000-000000000000';
      for (const text of ['', 'nonsense', `created desc 2026-02-30T00:00:00.000000Z ${id}`]) {
        const after = Buffer.from(text).toString('base64url');
        expect((await get(`after=${after}`)).statusCode).toBe(400);
      }
    });
  });

  it('finds structured bodies by an ontology term they name', async () => {
    const res = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn('https://elsewhere.example/terms', 'Patient 3', {
        motivation: 'describing',
        body: {
          type: 'StructuredBody',
          profile: `${PROFILE_BASE}case-individual/1`,
          purpose: 'describing',
          value: {
            case: 'Patient 3',
            casePresentingHpos: [{ id: 'HP:0001639', label: 'Hypertrophic cardiomyopathy' }],
            variants: [{ geneName: 'MYH7', variant: 'c.1208G>A' }],
          },
        },
      }),
    });
    expect(res.statusCode, res.body).toBe(201);
    expect((await search('term=HP:0001639')).items.map((i) => i.id)).toEqual([
      res.json<{ id: string }>().id,
    ]);
    expect((await search('term=HP:0000001')).total).toBe(0);
    const bad = await ctx.as(alice, { method: 'GET', url: '/x/search?term=not a curie' });
    expect(bad.statusCode).toBe(400);
  });

  // Last, like the test before it: both add annotations that the counts above do not expect.
  it('searches the text inside structured bodies', async () => {
    const individual = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, 'the proband', {
        motivation: 'classifying',
        body: {
          type: 'StructuredBody',
          profile: `${PROFILE_BASE}individual/1`,
          purpose: 'classifying',
          value: { case: 'Patient II-3' },
        },
      }),
    });
    expect(individual.statusCode).toBe(201);
    const individualIri = individual.json<{ id: string }>().id;
    const fact = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      headers: LD_JSON,
      payload: annotationOn(PAGE, 'had fits from infancy', {
        motivation: 'classifying',
        body: {
          type: 'StructuredBody',
          profile: `${PROFILE_BASE}case-phenotypes/1`,
          purpose: 'classifying',
          value: {
            individuals: [individualIri],
            casePresentingHpos: [
              { id: 'HP:0001250', label: 'Seizure' },
              { label: 'Progressive muscle weakness' },
            ],
          },
        },
      }),
    });
    expect(fact.statusCode).toBe(201);
    const factIri = fact.json<{ id: string }>().id;

    const found = async (text: string) =>
      (await search(`text=${encodeURIComponent(text)}`)).items.map((item) => item.id);
    // Stemmed like any other text, at any depth of the value.
    expect(await found('seizures')).toEqual([factIri]);
    expect(await found('"muscle weakness"')).toEqual([factIri]);
    expect(await found('HP:0001250')).toEqual([factIri]);
    expect(await found('II-3')).toEqual([individualIri]);
    // A link to another annotation is not text: the host in the
    // individual's IRI finds nothing.
    expect(await found(new URL(individualIri).hostname)).toEqual([]);
  });
});
