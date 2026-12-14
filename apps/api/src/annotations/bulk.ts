/**
 * The shared part of bulk operations (ADR 0042, ADR 0043): lock the listed
 * annotations, check each against the caller's permissions in SQL, pass on
 * those that qualify, and report the rest as skipped.
 */
import { sql, type Kysely } from 'kysely';
import type { Permission } from '@anncur/model';
import type { UserCaller } from '../auth/caller.js';
import type { AnnotationEventKind, Database } from '../db/index.js';
import { badRequest } from '../problems.js';
import { hasPermission, nextModified } from './store.js';

export type BulkSkipReason = 'not-found' | 'forbidden' | 'deleted' | 'not-deleted' | 'unchanged';

export interface BulkTarget {
  id: string;
  document_id: string | null;
  created_by: string;
}

export interface BulkOutcome {
  done: string[];
  skipped: { id: string; reason: BulkSkipReason }[];
}

export interface BulkCheck {
  /** What the caller must hold on each annotation; `admin` skips the ACL and needs an administrator. */
  permission: Permission | 'admin';
  /** Which annotations qualify: live ones, deleted ones, or either. */
  deleted: boolean | 'any';
}

/**
 * Runs `apply` in one transaction on the listed annotations that pass
 * `check`. `apply` returns the ids it changed; the others it was given are
 * reported `unchanged`. An annotation the caller cannot read is `not-found`,
 * as it would be on its own.
 */
/**
 * Ids as Postgres writes them, lowercase, in the order given. The schema
 * accepts either case, so two ids that differ only in case are refused here.
 */
export function canonicalIds(ids: string[]): string[] {
  const lower = ids.map((id) => id.toLowerCase());
  if (new Set(lower).size !== lower.length) throw badRequest('ids must be unique');
  return lower;
}

export async function runBulk(
  db: Kysely<Database>,
  ids: string[],
  caller: UserCaller,
  check: BulkCheck,
  apply: (trx: Kysely<Database>, targets: BulkTarget[]) => Promise<Iterable<string>>,
): Promise<BulkOutcome> {
  const admin = check.permission === 'admin';
  ids = canonicalIds(ids);
  return db.transaction().execute(async (trx) => {
    // Locked first and checked in a second statement: a check in the locking
    // statement would read the ACL as it was before waiting for the lock.
    // NO KEY, so that rows referencing these, such as replies and ACL
    // entries, can still be written by others meanwhile.
    await trx
      .selectFrom('annotations')
      .select('id')
      .where('id', 'in', ids)
      .orderBy('id')
      .forNoKeyUpdate()
      .execute();
    const rows = await trx
      .selectFrom('annotations')
      .select([
        'annotations.id',
        'annotations.document_id',
        'annotations.created_by',
        'annotations.deleted_at',
        (admin ? sql<boolean>`true` : hasPermission(caller.principalIds, 'read')).as('readable'),
        (admin
          ? sql<boolean>`true`
          : hasPermission(caller.principalIds, check.permission as Permission)
        ).as('permitted'),
      ])
      .where('annotations.id', 'in', ids)
      .execute();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const skipped: BulkOutcome['skipped'] = [];
    const targets: BulkTarget[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row?.readable) {
        skipped.push({ id, reason: 'not-found' });
      } else if (!row.permitted) {
        skipped.push({ id, reason: 'forbidden' });
      } else if (check.deleted !== 'any' && (row.deleted_at !== null) !== check.deleted) {
        skipped.push({ id, reason: check.deleted ? 'not-deleted' : 'deleted' });
      } else {
        targets.push({ id, document_id: row.document_id, created_by: row.created_by });
      }
    }
    const changed = new Set(targets.length > 0 ? await apply(trx, targets) : []);
    const done: string[] = [];
    for (const t of targets) {
      if (changed.has(t.id)) done.push(t.id);
      else skipped.push({ id: t.id, reason: 'unchanged' });
    }
    return { done, skipped };
  });
}

/** Bumps the version of each changed annotation and records one event for it. */
export async function touch(
  trx: Kysely<Database>,
  targets: BulkTarget[],
  kind: AnnotationEventKind,
  actorId: string,
  change: { deleted?: boolean; createdBy?: string } = {},
): Promise<string[]> {
  if (targets.length === 0) return [];
  const ids = targets.map((t) => t.id);
  await trx
    .updateTable('annotations')
    .set({
      ...(change.deleted !== undefined
        ? { deleted_at: change.deleted ? sql<Date>`now()` : null }
        : {}),
      ...(change.createdBy !== undefined ? { created_by: change.createdBy } : {}),
      updated_at: nextModified,
      version: sql`version + 1`,
    })
    .where('id', 'in', ids)
    .execute();
  await trx
    .insertInto('annotation_events')
    .values(
      targets.map((t) => ({
        annotation_id: t.id,
        document_id: t.document_id,
        kind,
        actor_id: actorId,
        ...(change.createdBy !== undefined
          ? { transferred_from: t.created_by, transferred_to: change.createdBy }
          : {}),
      })),
    )
    .execute();
  return ids;
}
