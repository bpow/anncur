/**
 * Per-annotation access control (ADR 0006). Every operation needs the
 * `share` permission on the annotation; the creator's four permissions are
 * kept whatever the request says.
 */
import type { FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { components } from '@anncur/api-client';
import { PERMISSIONS, type Permission } from '@anncur/model';
import { requireUser } from '../auth/plugin.js';
import { AUTHENTICATED_PRINCIPAL_ID, PUBLIC_PRINCIPAL_ID, type Database } from '../db/index.js';
import { isoDate } from '../annotations/serialize.js';
import { hasPermission } from '../annotations/store.js';
import type { UserCaller } from '../auth/caller.js';
import { badRequest, forbidden, notFound, unprocessable } from '../problems.js';
import type { AppContext, Handlers } from './context.js';

type AclGrant = components['schemas']['AclGrant'];
type AclEntry = components['schemas']['AclEntry'];

export async function listAcl(db: Kysely<Database>, annotationId: string): Promise<AclEntry[]> {
  const rows = await db
    .selectFrom('acl')
    .innerJoin('principals', 'principals.id', 'acl.principal_id')
    .leftJoin('users', 'users.principal_id', 'acl.principal_id')
    .leftJoin('groups', 'groups.principal_id', 'acl.principal_id')
    .select([
      'acl.principal_id',
      'principals.kind',
      'users.display_name',
      'groups.name as group_name',
      'acl.permission',
      'acl.granted_by',
      'acl.granted_at',
    ])
    .where('acl.annotation_id', '=', annotationId)
    .orderBy('principals.kind')
    .orderBy('acl.principal_id')
    .orderBy('acl.permission')
    .execute();
  return rows.map((row) => {
    const name =
      row.kind === 'user' ? row.display_name : row.kind === 'group' ? row.group_name : row.kind;
    return {
      principal: { id: row.principal_id, kind: row.kind, ...(name ? { name } : {}) },
      permission: row.permission,
      ...(row.granted_by !== null ? { grantedBy: row.granted_by } : {}),
      grantedAt: isoDate(row.granted_at),
    };
  });
}

/**
 * A grant naming its principal as Postgres writes it. The schema accepts
 * uppercase UUIDs, which would otherwise slip past comparisons with stored
 * ids, such as the one keeping the creator's permissions.
 */
export function lowerPrincipal<T extends { principal: string }>(grant: T): T {
  return { ...grant, principal: grant.principal.toLowerCase() };
}

/** `public` and `authenticated` may be given `read` and nothing else: anyone would hold it. */
export function checkPseudoGrants(grants: { principal: string; permission: Permission }[]): void {
  for (const g of grants) {
    if (
      (g.principal === PUBLIC_PRINCIPAL_ID || g.principal === AUTHENTICATED_PRINCIPAL_ID) &&
      g.permission !== 'read'
    ) {
      throw unprocessable(`${g.permission} cannot be granted to everyone; only read can`);
    }
  }
}

export async function checkPrincipals(db: Kysely<Database>, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const found = await db.selectFrom('principals').select('id').where('id', 'in', ids).execute();
  const known = new Set(found.map((p) => p.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) throw badRequest(`unknown principal ${missing.join(', ')}`);
}

/** Records an ACL change as an `updated` event for each annotation, in the caller's transaction. */
export async function recordAclChanges(
  trx: Kysely<Database>,
  changes: { annotationId: string; documentId: string | null }[],
  actorId: string,
): Promise<void> {
  if (changes.length === 0) return;
  await trx
    .insertInto('annotation_events')
    .values(
      changes.map((c) => ({
        annotation_id: c.annotationId,
        document_id: c.documentId,
        kind: 'updated' as const,
        actor_id: actorId,
      })),
    )
    .execute();
}

export function aclHandlers(ctx: AppContext): Handlers {
  const { db, store } = ctx;

  async function loadShareable(request: FastifyRequest) {
    const caller = requireUser(request);
    const { id } = request.params as { id: string };
    const record = await store.get(id, caller);
    if (!record || record.deleted_at !== null) throw notFound();
    if (!record.permissions.includes('share')) throw forbidden('the share permission is required');
    return { caller, record };
  }

  interface Locked {
    id: string;
    document_id: string | null;
    created_by: string;
  }

  /**
   * Runs `change` in a transaction that holds the annotation's row lock, the
   * lock a bulk transfer also takes, so the creator it sees stays the creator
   * until it commits (ADR 0043).
   */
  async function withShareable<T>(
    request: FastifyRequest,
    change: (trx: Kysely<Database>, caller: UserCaller, row: Locked) => Promise<T>,
  ): Promise<T> {
    const caller = requireUser(request);
    const { id } = request.params as { id: string };
    return db.transaction().execute(async (trx) => {
      // Locked first and checked in a second statement: a check in the locking
      // statement would read the ACL as it was before waiting for the lock.
      await trx
        .selectFrom('annotations')
        .select('id')
        .where('id', '=', id)
        .forNoKeyUpdate()
        .execute();
      const row = await trx
        .selectFrom('annotations')
        .select([
          'id',
          'document_id',
          'created_by',
          'deleted_at',
          hasPermission(caller.principalIds, 'read').as('readable'),
          hasPermission(caller.principalIds, 'share').as('shareable'),
        ])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row?.readable || row.deleted_at !== null) throw notFound();
      if (!row.shareable) throw forbidden('the share permission is required');
      const result = await change(trx, caller, row);
      await recordAclChanges(
        trx,
        [{ annotationId: row.id, documentId: row.document_id }],
        caller.userId,
      );
      return result;
    });
  }

  return {
    async getAcl(request) {
      const { record } = await loadShareable(request);
      return listAcl(db, record.id);
    },

    async replaceAcl(request) {
      const grants = (request.body as AclGrant[]).map(lowerPrincipal);
      const id = await withShareable(request, async (trx, caller, record) => {
        checkPseudoGrants(grants);
        await checkPrincipals(trx, [...new Set(grants.map((g) => g.principal))]);
        await trx
          .deleteFrom('acl')
          .where('annotation_id', '=', record.id)
          .where('principal_id', '<>', record.created_by)
          .execute();
        const rows = new Map<string, { principal_id: string; permission: Permission }>();
        for (const g of grants) {
          if (g.principal === record.created_by) continue;
          rows.set(`${g.principal}/${g.permission}`, {
            principal_id: g.principal,
            permission: g.permission,
          });
        }
        if (rows.size > 0) {
          await trx
            .insertInto('acl')
            .values(
              [...rows.values()].map((r) => ({
                ...r,
                annotation_id: record.id,
                granted_by: caller.userId,
              })),
            )
            .execute();
        }
        await trx
          .insertInto('acl')
          .values(
            PERMISSIONS.map((permission) => ({
              annotation_id: record.id,
              principal_id: record.created_by,
              permission,
              granted_by: record.created_by,
            })),
          )
          .onConflict((oc) => oc.doNothing())
          .execute();
        return record.id;
      });
      return listAcl(db, id);
    },

    async grantPermission(request, reply) {
      const grant = lowerPrincipal(request.body as AclGrant);
      const id = await withShareable(request, async (trx, caller, record) => {
        checkPseudoGrants([grant]);
        await checkPrincipals(trx, [grant.principal]);
        await trx
          .insertInto('acl')
          .values({
            annotation_id: record.id,
            principal_id: grant.principal,
            permission: grant.permission,
            granted_by: caller.userId,
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
        return record.id;
      });
      const entries = await listAcl(db, id);
      const entry = entries.find(
        (e) => e.principal.id === grant.principal && e.permission === grant.permission,
      );
      reply.code(201);
      return entry;
    },

    async revokePermission(request, reply) {
      const { principalId: given, permission } = request.params as {
        principalId: string;
        permission: Permission;
      };
      const principalId = given.toLowerCase();
      await withShareable(request, async (trx, _caller, record) => {
        if (principalId === record.created_by) {
          throw forbidden("the creator's permissions cannot be revoked");
        }
        await trx
          .deleteFrom('acl')
          .where('annotation_id', '=', record.id)
          .where('principal_id', '=', principalId)
          .where('permission', '=', permission)
          .execute();
      });
      return reply.code(204).send();
    },
  };
}
