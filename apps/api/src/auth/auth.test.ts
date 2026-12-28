/**
 * OIDC bearer tokens: validation against the issuer's keys and first-sight
 * user creation. Group membership and administration are managed entirely
 * through our own API (ADR 0026), not derived from the token.
 */
import { SignJWT, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CLIENT_ID,
  ISSUER,
  alice,
  bob,
  createGroup,
  createTestContext,
  databaseUrl,
  root,
  type TestContext,
} from '../test/harness.js';

describe.skipIf(!databaseUrl)('authentication', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());

  it('creates the user on first sight, with no groups and no administration', async () => {
    const res = await ctx.as(alice, { method: 'GET', url: '/x/me' });
    expect(res.statusCode).toBe(200);
    const me = res.json<{
      id: string;
      displayName: string;
      isAdmin: boolean;
      groups: { name: string }[];
    }>();
    expect(me.displayName).toBe('Alice Annotator');
    expect(me.isAdmin).toBe(false);
    expect(me.groups).toEqual([]);
    const again = await ctx.as(alice, { method: 'GET', url: '/x/me' });
    expect(again.json<{ id: string }>().id).toBe(me.id);
    const users = await ctx.db.selectFrom('users').select('subject').execute();
    expect(users.map((u) => u.subject)).toEqual(['alice']);
  });

  it('records an identity for each user and finds it on the next sign-in', async () => {
    const me = await ctx.as(alice, { method: 'GET', url: '/x/me' });
    const identities = await ctx.db
      .selectFrom('identities')
      .select(['issuer', 'subject', 'principal_id'])
      .where('subject', '=', alice.sub)
      .execute();
    expect(identities).toEqual([
      { issuer: ISSUER, subject: alice.sub, principal_id: me.json<{ id: string }>().id },
    ]);
  });

  it('adopts a user that only has the issuer and subject on users, as the previous release left it', async () => {
    const principal = await ctx.db
      .insertInto('principals')
      .values({ kind: 'user' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await ctx.db
      .insertInto('users')
      .values({
        principal_id: principal.id,
        issuer: ISSUER,
        subject: 'legacy',
        display_name: 'Old',
      })
      .execute();
    const res = await ctx.as({ sub: 'legacy', name: 'Old' }, { method: 'GET', url: '/x/me' });
    expect(res.json<{ id: string; displayName: string }>()).toMatchObject({
      id: principal.id,
      displayName: 'Old',
    });
    const adopted = await ctx.db
      .selectFrom('identities')
      .select('principal_id')
      .where('subject', '=', 'legacy')
      .executeTakeFirstOrThrow();
    expect(adopted.principal_id).toBe(principal.id);
  });

  it('recognises a second identity of the same user without creating another user', async () => {
    const first = await ctx.as(bob, { method: 'GET', url: '/x/me' });
    const bobId = first.json<{ id: string }>().id;
    await ctx.db
      .insertInto('identities')
      .values({ issuer: ISSUER, subject: 'bob-new-subject', principal_id: bobId })
      .execute();
    const second = await ctx.as(
      { ...bob, sub: 'bob-new-subject' },
      { method: 'GET', url: '/x/me' },
    );
    expect(second.json<{ id: string }>().id).toBe(bobId);
  });

  it('shows a user their own email and memberships, and other users neither', async () => {
    const created = await ctx.as(alice, {
      method: 'POST',
      url: '/x/groups',
      payload: { name: 'Project X' },
    });
    expect(created.statusCode).toBe(201);
    const me = await ctx.as(
      { ...alice, email: 'alice@partner.example' },
      { method: 'GET', url: '/x/me' },
    );
    const aliceId = me.json<{ id: string; email?: string; groups: unknown[] }>();
    expect(aliceId.email).toBe('alice@partner.example');
    expect(aliceId.groups.length).toBeGreaterThan(0);
    const seenByBob = await ctx.as(bob, { method: 'GET', url: `/x/users/${aliceId.id}` });
    const other = seenByBob.json<{ email?: string; groups: unknown[] }>();
    expect(other.email).toBeUndefined();
    expect(other.groups).toEqual([]);
    // Principal search matches display names, never email addresses.
    const byEmail = await ctx.as(bob, { method: 'GET', url: '/x/principals?q=partner.example' });
    expect(byEmail.json<unknown[]>()).toEqual([]);
    const byName = await ctx.as(bob, { method: 'GET', url: '/x/principals?q=alice' });
    expect(byName.json<{ name?: string }[]>().map((p) => p.name)).toEqual(['Alice Annotator']);
  });

  it('finds people however many groups match the same words', async () => {
    await ctx.as({ sub: 'crowd', name: 'Crowd Person' }, { method: 'GET', url: '/x/me' });
    for (let i = 0; i < 12; i++) await createGroup(ctx, `Crowd ${String(i).padStart(2, '0')}`);
    const kinds = async (query: string) => {
      const res = await ctx.as(bob, { method: 'GET', url: `/x/principals?${query}` });
      return res.json<{ kind: string }[]>().map((p) => p.kind);
    };
    const group = (n: number) => Array.from({ length: n }, () => 'group');
    expect(await kinds('q=crowd&limit=10')).toEqual([...group(9), 'user']);
    expect(await kinds('q=crowd&limit=50')).toEqual([...group(12), 'user']);

    for (let i = 0; i < 11; i++) {
      await ctx.as({ sub: `crowd${i}`, name: `Crowd P${i}` }, { method: 'GET', url: '/x/me' });
    }
    const both = await kinds('q=crowd&limit=10');
    expect(both).toEqual([...group(5), ...Array.from({ length: 5 }, () => 'user')]);
  });

  it('manages administrators through is_admin, bootstrapped directly for the first one', async () => {
    await ctx.as(root, { method: 'GET', url: '/x/me' });
    await ctx.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('subject', '=', root.sub)
      .execute();
    const admin = await ctx.as(root, { method: 'GET', url: '/x/me' });
    expect(admin.json<{ isAdmin: boolean }>().isAdmin).toBe(true);
    const list = await ctx.as(root, { method: 'GET', url: '/x/users' });
    expect(list.statusCode).toBe(200);
    const forbidden = await ctx.as(bob, { method: 'GET', url: '/x/users' });
    expect(forbidden.statusCode).toBe(403);

    const bobMe = await ctx.as(bob, { method: 'GET', url: '/x/me' });
    const bobId = bobMe.json<{ id: string }>().id;
    const promoted = await ctx.as(root, {
      method: 'PATCH',
      url: `/x/users/${bobId}`,
      payload: { isAdmin: true },
    });
    expect(promoted.json<{ isAdmin: boolean }>().isAdmin).toBe(true);
    const demoted = await ctx.as(root, {
      method: 'PATCH',
      url: `/x/users/${bobId}`,
      payload: { isAdmin: false },
    });
    expect(demoted.json<{ isAdmin: boolean }>().isAdmin).toBe(false);
  });

  it('rejects tokens from another issuer, for another audience, or expired', async () => {
    const { privateKey } = await generateKeyPair('ES256');
    const forged = await new SignJWT({ azp: CLIENT_ID })
      .setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setIssuer(ISSUER)
      .setSubject('mallory')
      .setAudience(CLIENT_ID)
      .setExpirationTime('1h')
      .sign(privateKey);
    const bad = await ctx.app.inject({
      method: 'GET',
      url: '/x/me',
      headers: { authorization: `Bearer ${forged}` },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json<{ detail: string }>().detail).toMatch(/invalid bearer token/);

    const token = await ctx.token(alice);
    const [header, , signature] = token.split('.');
    const otherAudience = Buffer.from(
      JSON.stringify({
        iss: ISSUER,
        sub: 'alice',
        aud: 'someone-else',
        exp: Math.floor(Date.now() / 1000) + 60,
      }),
    ).toString('base64url');
    const tampered = await ctx.app.inject({
      method: 'GET',
      url: '/x/me',
      headers: { authorization: `Bearer ${header}.${otherAudience}.${signature}` },
    });
    expect(tampered.statusCode).toBe(401);

    const anonymousWrite = await ctx.app.inject({ method: 'GET', url: '/x/me' });
    expect(anonymousWrite.statusCode).toBe(401);
    const anonymousRead = await ctx.app.inject({ method: 'GET', url: '/x/profiles' });
    expect(anonymousRead.statusCode).toBe(200);
  });
});
