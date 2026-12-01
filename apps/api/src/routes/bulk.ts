/**
 * Bulk delete, restore and ACL changes (ADR 0042). Each request lists up to
 * 500 annotations; each is checked against its own ACL, and those the
 * caller cannot act on are reported as skipped.
 */
import type { components } from '@anncur/api-client';
import type { Permission } from '@anncur/model';
import { runBulk, touch } from '../annotations/bulk.js';
import { requireUser } from '../auth/plugin.js';
import { checkPrincipals, checkPseudoGrants, recordAclChanges } from './acl.js';
import type { AppContext, Handlers } from './context.js';

type BulkIds = components['schemas']['BulkIds'];
type BulkAclRequest = components['schemas']['BulkAclRequest'];

const LIVE = { deleted: false } as const;

export function bulkHandlers(ctx: AppContext): Handlers {
  const { db } = ctx;

  return {
    async bulkDeleteAnnotations(request) {
      const caller = requireUser(request);
      const { ids } = request.body as BulkIds;
      return runBulk(db, ids, caller, { permission: 'delete', deleted: false }, (trx, targets) =>
        touch(trx, targets, 'deleted', caller.userId, { deleted: true }),
      );
    },

    async bulkRestoreAnnotations(request) {
      const caller = requireUser(request);
      const { ids } = request.body as BulkIds;
      return runBulk(db, ids, caller, { permission: 'delete', deleted: true }, (trx, targets) =>
        touch(trx, targets, 'updated', caller.userId, { deleted: false }),
      );
    },

    async bulkUpdateAcl(request) {
      const caller = requireUser(request);
      const { ids, revoke = [], grant = [] } = request.body as BulkAclRequest;
      checkPseudoGrants(grant);
      await checkPrincipals(db, [...new Set([...revoke, ...grant].map((g) => g.principal))]);
      return runBulk(db, ids, caller, { permission: 'share', ...LIVE }, async (trx, targets) => {
        for (const r of revoke) {
          // The creator keeps their own permissions, as in replaceAcl.
          const from = targets.filter((t) => t.created_by !== r.principal).map((t) => t.id);
          if (from.length === 0) continue;
          let query = trx
            .deleteFrom('acl')
            .where('annotation_id', 'in', from)
            .where('principal_id', '=', r.principal);
          if (r.permission !== undefined) query = query.where('permission', '=', r.permission);
          await query.execute();
        }
        const rows = new Map<string, { principal_id: string; permission: Permission }>();
        for (const g of grant) {
          rows.set(`${g.principal}/${g.permission}`, {
            principal_id: g.principal,
            permission: g.permission,
          });
        }
        if (rows.size > 0) {
          await trx
            .insertInto('acl')
            .values(
              targets.flatMap((t) =>
                [...rows.values()].map((r) => ({
                  ...r,
                  annotation_id: t.id,
                  granted_by: caller.userId,
                })),
              ),
            )
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
        await recordAclChanges(
          trx,
          targets.map((t) => ({ annotationId: t.id, documentId: t.document_id })),
          caller.userId,
        );
        return targets.map((t) => t.id);
      });
    },
  };
}
