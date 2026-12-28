/**
 * Applies the migrations to a fresh database and exercises the schema.
 * Needs a Postgres reachable through DATABASE_URL (the compose stack, or
 * the service container in CI); skipped otherwise.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, listMigrations, migrate, PUBLIC_PRINCIPAL_ID } from './index.js';
import { dropDatabase } from '../test/harness.js';

const adminUrl = process.env['DATABASE_URL'];
const dbName = `anncur_test_${Date.now().toString(36)}`;

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.href;
}

describe.skipIf(!adminUrl)('migrations', () => {
  const url = adminUrl ?? '';
  let testUrl = '';
  let admin: pg.Client;

  beforeAll(async () => {
    testUrl = withDatabase(url, dbName);
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`create database ${dbName}`);
  });

  afterAll(async () => {
    await dropDatabase(admin, dbName);
    await admin.end();
  });

  it('apply to a fresh database and are idempotent', async () => {
    const first = await migrate(testUrl);
    expect(first.applied).toEqual(listMigrations().map((m) => m.name));
    const second = await migrate(testUrl);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(first.applied);
  });

  it('apply once when several servers start together on an empty database', async () => {
    const name = `${dbName}_race`;
    await admin.query(`create database ${name}`);
    try {
      const runs = await Promise.all(
        Array.from({ length: 8 }, () => migrate(withDatabase(url, name))),
      );
      const applied = runs.flatMap((r) => r.applied);
      expect(applied).toEqual(listMigrations().map((m) => m.name));
    } finally {
      await dropDatabase(admin, name);
    }
  });

  it('store an annotation with generated search columns and ACL rows', async () => {
    const db = createDb(testUrl);
    try {
      const principal = await db
        .insertInto('principals')
        .values({ kind: 'user' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('users')
        .values({ principal_id: principal.id, issuer: 'https://idp.example', subject: 'alice' })
        .execute();
      const doc = await db
        .insertInto('documents')
        .values({ title: 'A page' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('document_uris')
        .values({
          document_id: doc.id,
          uri: 'https://example.org/page?utm_source=x',
          uri_normalized: 'https://example.org/page',
          relation: 'self',
        })
        .execute();
      const ann = await db
        .insertInto('annotations')
        .values({ document_id: doc.id, created_by: principal.id, motivation: ['commenting'] })
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow();
      expect(ann.version).toBe(1);
      await db
        .insertInto('targets')
        .values({
          annotation_id: ann.id,
          position: 0,
          source: 'https://example.org/page',
          document_id: doc.id,
          selectors: JSON.stringify([
            {
              type: 'CssSelector',
              value: 'main',
              refinedBy: { type: 'TextQuoteSelector', exact: 'quoted words' },
            },
            { type: 'TextPositionSelector', start: 1, end: 13 },
          ]),
        })
        .execute();
      await db
        .insertInto('bodies')
        .values({
          annotation_id: ann.id,
          position: 0,
          body: JSON.stringify({
            type: 'TextualBody',
            value: 'Searchable comment',
            purpose: 'commenting',
          }),
        })
        .execute();
      await db
        .insertInto('acl')
        .values([
          { annotation_id: ann.id, principal_id: principal.id, permission: 'read' },
          { annotation_id: ann.id, principal_id: PUBLIC_PRINCIPAL_ID, permission: 'read' },
        ])
        .execute();

      const target = await db
        .selectFrom('targets')
        .select(['quote', 'anchoring_state'])
        .executeTakeFirstOrThrow();
      expect(target.quote).toBe('quoted words');
      expect(target.anchoring_state).toBe('anchored');

      const body = await db
        .selectFrom('bodies')
        .select(['body_type', 'text_value', 'profile'])
        .executeTakeFirstOrThrow();
      expect(body).toEqual({
        body_type: 'TextualBody',
        text_value: 'Searchable comment',
        profile: null,
      });

      const client = new pg.Client({ connectionString: testUrl });
      await client.connect();
      try {
        const hit = await client.query(
          `select a.id from annotations a
             join bodies b on b.annotation_id = a.id
             join acl on acl.annotation_id = a.id and acl.permission = 'read' and acl.principal_id = $1
            where b.text_search @@ plainto_tsquery('english', 'searchable')`,
          [PUBLIC_PRINCIPAL_ID],
        );
        expect(hit.rows.map((r: { id: string }) => r.id)).toEqual([ann.id]);

        // A structured body is indexed by its strings (0027), up to the
        // length a textual body may have.
        await client.query(
          `insert into bodies (annotation_id, position, body) values ($1, 1, $2)`,
          [
            ann.id,
            JSON.stringify({
              type: 'StructuredBody',
              profile: 'https://example.org/profile/1',
              value: {
                link: 'https://example.org/linked',
                nested: [{ label: 'Seizure' }, 'early '.repeat(20_000), 'beyond'],
                count: 7,
              },
            }),
          ],
        );
        const matches = async (word: string) =>
          (
            await client.query(
              `select 1 from bodies where position = 1 and text_search @@ plainto_tsquery('english', $1)`,
              [word],
            )
          ).rowCount;
        expect(await matches('seizures')).toBe(1);
        expect(await matches('early')).toBe(1);
        expect(await matches('beyond')).toBe(0);
        expect(await matches('example.org')).toBe(0);
        expect(await matches('linked')).toBe(0);
        await expect(
          client.query(
            `insert into targets (annotation_id, position, source, anchoring_state) values ($1, 1, 'x', 'repaired')`,
            [ann.id],
          ),
        ).rejects.toThrow(/check constraint/);
      } finally {
        await client.end();
      }
    } finally {
      await db.destroy();
    }
  });

  it('give every existing user an identity from its issuer and subject (0012)', async () => {
    const name = `${dbName}_b`;
    await admin.query(`create database ${name}`);
    const oldDir = mkdtempSync(path.join(tmpdir(), 'migrations-'));
    try {
      for (const m of listMigrations().filter((m) => m.name < '0012')) {
        writeFileSync(path.join(oldDir, m.name), m.sql);
      }
      const url = withDatabase(adminUrl ?? '', name);
      await migrate(`${url}`, `${oldDir}/`);
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        const principal = await client.query<{ id: string }>(
          `insert into principals (kind) values ('user') returning id`,
        );
        const id = principal.rows[0]?.id;
        await client.query(
          `insert into users (principal_id, issuer, subject) values ($1, 'https://idp.example', 'alice')`,
          [id],
        );
        const result = await migrate(url);
        expect(result.applied).toContain('0012_identities.sql');
        const identities = await client.query(
          'select issuer, subject, principal_id from identities',
        );
        expect(identities.rows).toEqual([
          { issuer: 'https://idp.example', subject: 'alice', principal_id: id },
        ]);
      } finally {
        await client.end();
      }
    } finally {
      rmSync(oldDir, { recursive: true, force: true });
      await dropDatabase(admin, name);
    }
  });
});
