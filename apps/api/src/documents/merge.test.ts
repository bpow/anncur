import { sql } from 'kysely';
import { canonicalizeUri } from '@anncur/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  alice,
  annotationOn,
  createGroup,
  createTestContext,
  databaseUrl,
  type TestContext,
} from '../test/harness.js';
import {
  HANDLING,
  inspectGroup,
  mergeDocuments,
  parseConflicts,
  printable,
  runGroups,
  type Group,
} from './merge.js';

describe('parseConflicts', () => {
  it('groups ids by canonical DOI, in file order, once each', () => {
    const text = [
      'doi\tdocument_id\turi',
      '10.1093/NAR/gks1195\tA\thttps://pmc.example/1',
      '10.1093/nar/gks1195\tB\thttps://oup.example/1',
      '',
      '10.1234/x\tC\thttps://c.example/',
      '10.1234/x\tD\thttps://d.example/',
      '10.1234/x\tC\thttps://c.example/',
    ].join('\n');
    expect(parseConflicts(text)).toEqual([
      { doi: 'doi:10.1093/nar/gks1195', ids: ['A', 'B'] },
      { doi: 'doi:10.1234/x', ids: ['C', 'D'] },
    ]);
  });

  it('refuses a file without the columns it needs', () => {
    expect(() => parseConflicts('uri\nhttps://a.example/\n')).toThrow(/doi and document_id/);
  });
});

describe.skipIf(!databaseUrl)('merging documents', () => {
  let ctx: TestContext;
  let me = '';
  let group = '';
  let n = 0;

  beforeAll(async () => {
    ctx = await createTestContext();
    me = (await ctx.as(alice, { method: 'GET', url: '/x/me' })).json<{ id: string }>().id;
    group = await createGroup(ctx, 'curators', [alice]);
  });
  afterAll(() => ctx.close());

  /** A document with its own page and, optionally, a DOI. */
  async function doc(options: { title?: string; created: string; doi?: string }) {
    const page = `https://example.org/merge/${++n}`;
    const d = await ctx.db
      .insertInto('documents')
      .values({ title: options.title ?? null, created_at: options.created })
      .returning('id')
      .executeTakeFirstOrThrow();
    const uris: [string, 'self' | 'doi'][] = [[page, 'self']];
    if (options.doi) uris.push([`doi:${options.doi}`, 'doi']);
    await ctx.db
      .insertInto('document_uris')
      .values(
        uris.map(([uri, relation]) => ({
          document_id: d.id,
          uri,
          uri_normalized: canonicalizeUri(uri) as string,
          relation,
          claimant_normalized: null,
        })),
      )
      .execute();
    return { id: d.id, page };
  }
  async function annotate(page: string): Promise<string> {
    const res = await ctx.as(alice, {
      method: 'POST',
      url: '/annotations/',
      payload: annotationOn(page),
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ id: string }>().id.split('/').pop() as string;
  }
  async function remove(id: string): Promise<void> {
    const res = await ctx.as(alice, {
      method: 'DELETE',
      url: `/annotations/${id}`,
      headers: { 'if-match': '*' },
    });
    expect(res.statusCode).toBe(204);
  }
  const exists = async (id: string) =>
    (await ctx.db.selectFrom('documents').select('id').where('id', '=', id).executeTakeFirst()) !==
    undefined;
  const title = async (id: string) =>
    (
      await ctx.db
        .selectFrom('documents')
        .select('title')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).title;
  const merge = (survivor: string, others: string[]) =>
    ctx.db.transaction().execute((trx) => mergeDocuments(trx, survivor, others, null));

  it('accounts for every column that references documents', async () => {
    const rows = await sql<{ ref: string }>`
      select conrelid::regclass::text || '.' || a.attname as ref
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.contype = 'f' and c.confrelid = 'documents'::regclass`.execute(ctx.db);
    expect(rows.rows.map((r) => r.ref).sort()).toEqual(Object.keys(HANDLING).sort());
  });

  it('moves annotations, targets, URIs and batches, and announces only live annotations', async () => {
    const keep = await doc({ created: '2020-01-01' });
    const other = await doc({ created: '2021-01-01', doi: '10.1234/moves' });
    const live = await annotate(other.page);
    const gone = await annotate(other.page);
    await remove(gone);
    await ctx.db
      .insertInto('suggestion_batches')
      .values({
        group_id: group,
        document_id: other.id,
        engine_name: 'test',
        engine_version: '1',
        created_by: me,
      })
      .execute();
    const { max } = await ctx.db
      .selectFrom('annotation_events')
      .select((eb) => eb.fn.max('id').as('max'))
      .executeTakeFirstOrThrow();

    const result = await merge(keep.id, [other.id]);

    expect({ ...result, uris: result.uris.sort() }).toEqual({
      annotations: 2,
      events: 1,
      targets: 2,
      uris: ['doi:10.1234/moves', other.page],
      suggestionBatches: 1,
    });
    expect(await exists(other.id)).toBe(false);
    const annotations = await ctx.db
      .selectFrom('annotations')
      .select(['id', 'document_id'])
      .where('id', 'in', [live, gone])
      .execute();
    expect(annotations.map((a) => a.document_id)).toEqual([keep.id, keep.id]);
    const targets = await ctx.db
      .selectFrom('targets')
      .select('document_id')
      .where('annotation_id', 'in', [live, gone])
      .execute();
    expect(targets.map((t) => t.document_id)).toEqual([keep.id, keep.id]);
    const uris = await ctx.db
      .selectFrom('document_uris')
      .select('uri')
      .where('document_id', '=', keep.id)
      .orderBy('uri')
      .execute();
    expect(uris.map((u) => u.uri)).toEqual(['doi:10.1234/moves', keep.page, other.page].sort());
    const batch = await ctx.db
      .selectFrom('suggestion_batches')
      .select('document_id')
      .where('engine_name', '=', 'test')
      .executeTakeFirstOrThrow();
    expect(batch.document_id).toBe(keep.id);
    const events = await ctx.db
      .selectFrom('annotation_events')
      .select(['annotation_id', 'document_id', 'kind'])
      .where('id', '>', max ?? '0')
      .execute();
    expect(events).toEqual([{ annotation_id: live, document_id: keep.id, kind: 'updated' }]);
  });

  it('fills in a missing title and keeps an existing one', async () => {
    const untitled = await doc({ created: '2020-01-01' });
    const titled = await doc({ created: '2021-01-01', title: 'From the other' });
    await merge(untitled.id, [titled.id]);
    expect(await title(untitled.id)).toBe('From the other');

    const kept = await doc({ created: '2020-01-01', title: 'Kept' });
    const dropped = await doc({ created: '2021-01-01', title: 'Dropped' });
    await merge(kept.id, [dropped.id]);
    expect(await title(kept.id)).toBe('Kept');
  });

  it('merges documents without annotations', async () => {
    const a = await doc({ created: '2020-01-01' });
    const b = await doc({ created: '2021-01-01' });
    const result = await merge(a.id, [b.id]);
    expect(result).toEqual({
      annotations: 0,
      events: 0,
      targets: 0,
      uris: [b.page],
      suggestionBatches: 0,
    });
    expect(await exists(b.id)).toBe(false);
  });

  describe('inspecting a group', () => {
    it('drops an id that no longer exists', async () => {
      const a = await doc({ created: '2020-01-01', doi: '10.1234/missing' });
      const b = await doc({ created: '2021-01-01' });
      const gone = '00000000-0000-0000-0000-0000000000aa';
      const r = await inspectGroup(ctx.db, { doi: 'doi:10.1234/missing', ids: [gone, b.id, a.id] });
      expect(r.missing).toEqual([gone]);
      expect(r.documents.map((d) => d.id)).toEqual([a.id, b.id]);
      expect(r.skip).toBeUndefined();
    });

    it('skips a group whose DOI is held outside it', async () => {
      const holder = await doc({ created: '2020-01-01', doi: '10.1234/elsewhere' });
      const a = await doc({ created: '2021-01-01' });
      const b = await doc({ created: '2022-01-01' });
      const r = await inspectGroup(ctx.db, { doi: 'doi:10.1234/elsewhere', ids: [a.id, b.id] });
      expect(r.skip).toBe('the DOI is held outside the group');
      expect(r.holder).toBe(holder.id);
    });

    it('skips a group with one document left', async () => {
      const a = await doc({ created: '2020-01-01', doi: '10.1234/alone' });
      const r = await inspectGroup(ctx.db, {
        doi: 'doi:10.1234/alone',
        ids: [a.id, '00000000-0000-0000-0000-0000000000bb'],
      });
      expect(r.skip).toBe('fewer than two documents left');
    });

    it('puts the oldest document first, whichever holds the DOI, and flags differing titles', async () => {
      const newer = await doc({
        created: '2022-01-01',
        doi: '10.1234/oldest',
        title: 'An Article',
      });
      const older = await doc({ created: '2020-01-01', title: ' an article ' });
      const r = await inspectGroup(ctx.db, {
        doi: 'doi:10.1234/oldest',
        ids: [newer.id, older.id],
      });
      expect(r.documents.map((d) => d.id)).toEqual([older.id, newer.id]);
      expect(r.titlesDiffer).toBe(false);

      const third = await doc({ created: '2023-01-01', title: 'Something else' });
      const flagged = await inspectGroup(ctx.db, { ids: [older.id, third.id] });
      expect(flagged.titlesDiffer).toBe(true);
    });
  });

  it('changes nothing on a dry run, and counts deleted annotations apart', async () => {
    const a = await doc({ created: '2020-01-01', doi: '10.1234/dry' });
    const b = await doc({ created: '2021-01-01' });
    await annotate(b.page);
    await remove(await annotate(b.page));
    const lines: string[] = [];
    const summary = await runGroups(ctx.db, [{ doi: 'doi:10.1234/dry', ids: [a.id, b.id] }], {
      apply: false,
      print: (l) => lines.push(l),
    });
    expect(summary).toEqual({ merged: 1, removed: 1, skipped: {} });
    expect(await exists(b.id)).toBe(true);
    expect(lines.find((l) => l.includes(b.id))).toMatch(/1 annotations \(\+1 deleted\)/);
  });

  it('keeps earlier groups merged when a later one fails, and stops there', async () => {
    const make = async (doi: string): Promise<Group> => {
      const a = await doc({ created: '2020-01-01', doi });
      const b = await doc({ created: '2021-01-01' });
      return { doi: `doi:${doi}`, ids: [a.id, b.id] };
    };
    const first = await make('10.1234/first');
    const failing = await make('10.1234/failing');
    const last = await make('10.1234/last');
    const blocked = failing.ids[1] as string;
    await sql
      .raw(
        `create function refuse_delete() returns trigger language plpgsql as $$
         begin
           if old.id = '${blocked}' then raise exception 'refused'; end if;
           return old;
         end $$;
         create trigger refuse_delete before delete on documents
           for each row execute function refuse_delete();`,
      )
      .execute(ctx.db);
    try {
      const summary = await runGroups(ctx.db, [first, failing, last], {
        apply: true,
        print: () => undefined,
      });
      expect(summary.merged).toBe(1);
      expect(summary.failed?.group).toBe(failing);
    } finally {
      await sql
        .raw('drop trigger refuse_delete on documents; drop function refuse_delete();')
        .execute(ctx.db);
    }
    expect(await exists(first.ids[1] as string)).toBe(false);
    expect(await exists(blocked)).toBe(true);
    expect(await exists(last.ids[1] as string)).toBe(true);
  });

  it('announces more live annotations than one statement has parameters for', async () => {
    const a = await doc({ created: '2020-01-01' });
    const b = await doc({ created: '2021-01-01' });
    const many = 16_400;
    await sql`insert into annotations (document_id, created_by)
              select ${b.id}::uuid, ${me}::uuid from generate_series(1, ${many})`.execute(ctx.db);
    const result = await merge(a.id, [b.id]);
    expect(result.annotations).toBe(many);
    expect(result.events).toBe(many);
  });

  it('reports a merge only once it has committed', async () => {
    const a = await doc({ created: '2020-01-01', doi: '10.1234/commit' });
    const b = await doc({ created: '2021-01-01' });
    await sql
      .raw(
        `create function refuse_commit() returns trigger language plpgsql as $$
         begin raise exception 'refused at commit'; end $$;
         create constraint trigger refuse_commit after delete on documents
           deferrable initially deferred for each row execute function refuse_commit();`,
      )
      .execute(ctx.db);
    const logged: unknown[] = [];
    const lines: string[] = [];
    try {
      const summary = await runGroups(ctx.db, [{ doi: 'doi:10.1234/commit', ids: [a.id, b.id] }], {
        apply: true,
        print: (l) => lines.push(l),
        log: { info: (obj) => logged.push(obj) },
      });
      expect(summary).toMatchObject({ merged: 0, removed: 0 });
      expect(summary.failed).toBeDefined();
    } finally {
      await sql
        .raw('drop trigger refuse_commit on documents; drop function refuse_commit();')
        .execute(ctx.db);
    }
    expect(logged).toEqual([]);
    expect(lines.some((l) => l.startsWith('  merged:'))).toBe(false);
    expect(await exists(b.id)).toBe(true);
  });

  it('follows a document merged by an earlier group, in a dry run as when applied', async () => {
    const a = await doc({ created: '2020-01-01', doi: '10.1234/overlap-1' });
    const b = await doc({ created: '2021-01-01', doi: '10.1234/overlap-2' });
    const c = await doc({ created: '2022-01-01' });
    const groups = [
      { doi: 'doi:10.1234/overlap-1', ids: [a.id, b.id] },
      { doi: 'doi:10.1234/overlap-2', ids: [b.id, c.id] },
    ];
    const dry: string[] = [];
    const planned = await runGroups(ctx.db, groups, { apply: false, print: (l) => dry.push(l) });
    expect(planned).toEqual({ merged: 2, removed: 2, skipped: {} });
    expect(dry).toContain(`  ! overlaps an earlier group: ${b.id} was merged into ${a.id}`);

    const done = await runGroups(ctx.db, groups, { apply: true, print: () => undefined });
    expect(done).toEqual(planned);
    expect(await exists(a.id)).toBe(true);
    expect(await exists(b.id)).toBe(false);
    expect(await exists(c.id)).toBe(false);
  });

  it('previews a later group with what an earlier one would merge into its survivor', async () => {
    const a = await doc({ created: '2020-01-01', doi: '10.1234/carry-1' });
    const b = await doc({ created: '2021-01-01', doi: '10.1234/carry-2', title: 'First article' });
    const c = await doc({ created: '2022-01-01', title: 'Unrelated article' });
    await annotate(b.page);
    const groups = [
      { doi: 'doi:10.1234/carry-1', ids: [a.id, b.id] },
      { doi: 'doi:10.1234/carry-2', ids: [b.id, c.id] },
    ];
    const preview = async (apply: boolean) => {
      const lines: string[] = [];
      await runGroups(ctx.db, groups, { apply, print: (l) => lines.push(l) });
      const second = lines.slice(lines.indexOf('doi:10.1234/carry-2'));
      return second.filter((l) => !l.startsWith('  merged:') && !l.startsWith('  would merge'));
    };
    const dry = await preview(false);
    expect(dry.find((l) => l.startsWith(`  keep  ${a.id}`))).toMatch(
      /1 annotations {2}"First article"/,
    );
    expect(dry).toContain(`          doi             doi:10.1234/carry-2`);
    expect(dry).toContain('  ! the titles differ: check that these are one article');
    expect(await preview(true)).toEqual(dry);
  });

  it('prints control characters from pages as escapes', async () => {
    const a = await doc({ created: '2020-01-01', title: 'Title\u009b2J' });
    const b = await doc({ created: '2021-01-01' });
    await ctx.db
      .insertInto('document_uris')
      .values({
        document_id: b.id,
        uri: 'doi:10.1234/\u001b[2J\u001b[H',
        uri_normalized: 'doi:10.1234/escape',
        relation: 'doi',
        claimant_normalized: null,
      })
      .execute();
    const lines: string[] = [];
    await runGroups(ctx.db, [{ ids: [a.id, b.id] }], { apply: false, print: (l) => lines.push(l) });
    const out = lines.join('\n');
    expect(out.includes('\u001b') || out.includes('\u009b')).toBe(false);
    expect(out).toContain('doi:10.1234/\\u001b[2J\\u001b[H');
    expect(out).toContain('Title\\u009b2J');
    expect(printable('a\tb\u007fc')).toBe('a\\u0009b\\u007fc');
  });
});
