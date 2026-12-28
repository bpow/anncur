/**
 * Limits on guessing, shared by every replica because the counts live in
 * Postgres (`auth_events`). A throttle names what it counts by a keyed hash,
 * so the table holds no login names or addresses, and a dump does not say
 * who was attacked. Limits are per login and per client address: the first
 * stops a guessing run against one account from anywhere, the second stops
 * one machine from trying many accounts. The address comes from the proxy's
 * forwarding header, which an attacker reaching the server directly could
 * forge; the per-login limit does not depend on it.
 */
import { createHmac } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.js';
import { Problem } from '../../problems.js';

export interface Limit {
  /** What is counted: `login-failed`, `reset-requested`, … */
  kind: string;
  max: number;
  windowMs: number;
}

/** A limit and the key it is counted under. */
export type Count = [limit: Limit, key: string];

/** Namespace of the advisory locks on throttle keys. */
const THROTTLE_LOCK = 7245017;

export const LIMITS = {
  loginPerLogin: { kind: 'login-failed', max: 10, windowMs: 15 * 60_000 },
  loginPerAddress: { kind: 'login-failed', max: 40, windowMs: 15 * 60_000 },
  resetPerEmail: { kind: 'reset-requested', max: 3, windowMs: 60 * 60_000 },
  resetPerAddress: { kind: 'reset-requested', max: 10, windowMs: 60 * 60_000 },
  verifyPerUser: { kind: 'verify-requested', max: 5, windowMs: 60 * 60_000 },
  tokenPerAddress: { kind: 'token-failed', max: 20, windowMs: 60 * 60_000 },
  signupPerAddress: { kind: 'signup', max: 5, windowMs: 60 * 60_000 },
  signupPerEmail: { kind: 'signup-email', max: 3, windowMs: 60 * 60_000 },
  passwordPerUser: { kind: 'password-failed', max: 10, windowMs: 15 * 60_000 },
} satisfies Record<string, Limit>;

export const RETENTION_MS = 90 * 24 * 3600_000;

export class Throttle {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly secret: string,
  ) {}

  /** The keyed hash stored in place of `value`. */
  key(scope: string, value: string): string {
    return createHmac('sha256', this.secret)
      .update(`throttle\0${scope}\0${value.trim().toLowerCase()}`)
      .digest('base64url');
  }

  /**
   * Counts one event against each limit, or throws 429 and counts nothing
   * when one is already reached. Checking and counting are one step, under a
   * lock on each key, so requests arriving together, at any replica, cannot
   * all pass on the same count. Returns the ids of the events counted.
   */
  async take(counts: Count[], extra: { principalId?: string } = {}): Promise<number[]> {
    return this.db.transaction().execute(async (trx) => {
      // In one order everywhere, so that two requests never wait for each other.
      for (const key of counts.map(([, key]) => key).sort()) {
        await sql`select pg_advisory_xact_lock(${THROTTLE_LOCK}, hashtext(${key}))`.execute(trx);
      }
      for (const [limit, key] of counts) await check(trx, limit, key);
      const rows = await trx
        .insertInto('auth_events')
        .values(
          counts.map(([limit, key]) => ({
            kind: limit.kind,
            key,
            principal_id: extra.principalId ?? null,
          })),
        )
        .returning('id')
        .execute();
      return rows.map((r) => r.id);
    });
  }

  /**
   * Runs `attempt`, a guess that finds something or does not, and counts it
   * against each limit only if it does not. It is counted while it runs, so
   * guesses made at once are held to the limit too; one that throws says
   * nothing about the guess and is not counted.
   */
  async guess<T>(
    counts: Count[],
    attempt: () => Promise<T>,
    extra: { principalId?: string } = {},
  ): Promise<T> {
    const events = await this.take(counts, extra);
    const forget = () => this.db.deleteFrom('auth_events').where('id', 'in', events).execute();
    let found: T;
    try {
      found = await attempt();
    } catch (err) {
      await forget();
      throw err;
    }
    if (found) await forget();
    return found;
  }

  /** An event with nothing to count, kept as a record (a sign-in, a reset). */
  async note(kind: string, principalId: string | undefined, detail?: string): Promise<void> {
    await this.db
      .insertInto('auth_events')
      .values({ kind, principal_id: principalId ?? null, key: null, detail: detail ?? null })
      .execute();
  }
}

/** Throws 429 when `key` is already at `limit`. */
async function check(db: Kysely<Database>, limit: Limit, key: string): Promise<void> {
  const row = await db
    .selectFrom('auth_events')
    .select(sql<string>`count(*)`.as('n'))
    .where('kind', '=', limit.kind)
    .where('key', '=', key)
    .where('at', '>', new Date(Date.now() - limit.windowMs))
    .executeTakeFirstOrThrow();
  if (Number(row.n) < limit.max) return;
  throw new Problem(
    429,
    'Too Many Requests',
    'Too many attempts. Wait a while before trying again.',
    undefined,
    { 'retry-after': String(Math.ceil(limit.windowMs / 1000)) },
  );
}

export async function purgeEvents(db: Kysely<Database>): Promise<number> {
  const result = await db
    .deleteFrom('auth_events')
    .where('at', '<', new Date(Date.now() - RETENTION_MS))
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
