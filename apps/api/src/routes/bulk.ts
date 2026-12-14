/**
 * Bulk operations over a list of up to 500 annotations (ADR 0042, ADR 0043).
 * Each annotation is checked against its own ACL, and those the caller
 * cannot act on, or that would not change, are reported as skipped.
 */
import { sql } from 'kysely';
import type { components } from '@anncur/api-client';
import {
  PERMISSIONS,
  annotationsToTsv,
  replaceTerm,
  termPrefix,
  type AnnotationInput,
  type Body,
  type Permission,
  type StructuredBody,
} from '@anncur/model';
import { canonicalIds, runBulk, touch } from '../annotations/bulk.js';
import { parseAnnotationInput, type ParsedAnnotation } from '../annotations/input.js';
import { toAnnotation } from '../annotations/serialize.js';
import { requireAdmin, requireUser } from '../auth/plugin.js';
import { Problem, badRequest } from '../problems.js';
import { checkPrincipals, checkPseudoGrants, lowerPrincipal, recordAclChanges } from './acl.js';
import type { AppContext, Handlers } from './context.js';
import { ANNOTATION_PROFILE } from './protocol.js';

type BulkIds = components['schemas']['BulkIds'];
type BulkAclRequest = components['schemas']['BulkAclRequest'];
type BulkTermRequest = components['schemas']['BulkTermRequest'];
type BulkTagsRequest = components['schemas']['BulkTagsRequest'];
type BulkTransferRequest = components['schemas']['BulkTransferRequest'];
type ExportRequest = components['schemas']['ExportRequest'];

const LIVE = { deleted: false } as const;

/** Runs `step` for the batch's `index`th annotation, placing any problem it reports there. */
async function forItem<T>(index: number, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (!(err instanceof Problem)) throw err;
    const at = `/annotations/${index}`;
    const detail = err.detail ?? err.title;
    throw new Problem(
      err.status,
      err.title,
      detail.startsWith('/') ? `${at}${detail}` : `${at}: ${detail}`,
      err.errors?.map((e) => ({ ...e, instancePath: `${at}${e.instancePath}` })),
      err.headers,
    );
  }
}

export function bulkHandlers(ctx: AppContext): Handlers {
  const { db, store, profiles, config } = ctx;

  /** The label of a loaded ontology's term, if its ontology is loaded and has it. */
  async function labelOf(id: string): Promise<string | undefined> {
    const row = await db
      .selectFrom('ontology_terms')
      .select('label')
      .where('ontology', '=', termPrefix(id).toLowerCase())
      .where('id', '=', id)
      .executeTakeFirst();
    return row?.label;
  }

  return {
    async bulkCreateAnnotations(request, reply) {
      const caller = requireUser(request);
      const { annotations } = request.body as { annotations: AnnotationInput[] };
      const parsed: ParsedAnnotation[] = [];
      for (const [i, input] of annotations.entries()) {
        const one = await forItem(i, () => parseAnnotationInput(input));
        await forItem(i, () => profiles.validateBodies(one.bodies));
        parsed.push(one);
      }
      const ids = await db.transaction().execute(async (trx) => {
        const created: string[] = [];
        for (const [i, one] of parsed.entries()) {
          created.push(await forItem(i, () => store.createIn(trx, one, caller)));
        }
        return created;
      });
      reply.code(201);
      return { ids };
    },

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
      const body = request.body as BulkAclRequest;
      const { ids } = body;
      const revoke = (body.revoke ?? []).map(lowerPrincipal);
      const grant = (body.grant ?? []).map(lowerPrincipal);
      checkPseudoGrants(grant);
      await checkPrincipals(db, [...new Set([...revoke, ...grant].map((g) => g.principal))]);
      return runBulk(db, ids, caller, { permission: 'share', ...LIVE }, async (trx, targets) => {
        const changed = new Set<string>();
        for (const r of revoke) {
          // The creator keeps their own permissions, as in replaceAcl.
          const from = targets.filter((t) => t.created_by !== r.principal).map((t) => t.id);
          if (from.length === 0) continue;
          let query = trx
            .deleteFrom('acl')
            .where('annotation_id', 'in', from)
            .where('principal_id', '=', r.principal);
          if (r.permission !== undefined) query = query.where('permission', '=', r.permission);
          for (const row of await query.returning('annotation_id').execute()) {
            changed.add(row.annotation_id);
          }
        }
        const rows = new Map<string, { principal_id: string; permission: Permission }>();
        for (const g of grant) {
          rows.set(`${g.principal}/${g.permission}`, {
            principal_id: g.principal,
            permission: g.permission,
          });
        }
        if (rows.size > 0) {
          const inserted = await trx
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
            .returning('annotation_id')
            .execute();
          for (const row of inserted) changed.add(row.annotation_id);
        }
        await recordAclChanges(
          trx,
          targets
            .filter((t) => changed.has(t.id))
            .map((t) => ({ annotationId: t.id, documentId: t.document_id })),
          caller.userId,
        );
        return changed;
      });
    },

    async bulkReplaceTerm(request) {
      const caller = requireUser(request);
      const { ids, from, to } = request.body as BulkTermRequest;
      if (termPrefix(from) !== termPrefix(to.id)) {
        throw badRequest(`${to.id} is not in the same ontology as ${from}`);
      }
      if (from === to.id && to.label === undefined) {
        throw badRequest('the replacement is the same term');
      }
      const label = to.label ?? (await labelOf(to.id));
      if (label === undefined) {
        throw badRequest(`${to.id} is not a loaded term; give its label`);
      }
      const registry = await profiles.registry();
      return runBulk(db, ids, caller, { permission: 'update', ...LIVE }, async (trx, targets) => {
        const rows = await trx
          .selectFrom('bodies')
          .select(['id', 'annotation_id', 'body'])
          .where(
            'annotation_id',
            'in',
            targets.map((t) => t.id),
          )
          .where('body_type', '=', 'StructuredBody')
          .execute();
        const updates: { id: string; annotationId: string; body: StructuredBody }[] = [];
        for (const row of rows) {
          const body = row.body as unknown as StructuredBody;
          const result = replaceTerm(body.value, from, { id: to.id, label });
          if (result.changed) {
            updates.push({
              id: row.id,
              annotationId: row.annotation_id,
              body: { ...body, value: result.value },
            });
          }
        }
        await profiles.validateBodies(
          updates.map((u) => u.body as Body),
          registry,
        );
        for (const u of updates) {
          await trx
            .updateTable('bodies')
            .set({ body: JSON.stringify(u.body) })
            .where('id', '=', u.id)
            .execute();
        }
        const changed = new Set(updates.map((u) => u.annotationId));
        return touch(
          trx,
          targets.filter((t) => changed.has(t.id)),
          'updated',
          caller.userId,
        );
      });
    },

    async bulkUpdateTags(request) {
      const caller = requireUser(request);
      const { ids, add = [], remove = [] } = request.body as BulkTagsRequest;
      const adding = [...new Set(add)].filter((t) => !remove.includes(t));
      return runBulk(db, ids, caller, { permission: 'update', ...LIVE }, async (trx, targets) => {
        const targetIds = targets.map((t) => t.id);
        const changed = new Set<string>();
        const isTag = sql<boolean>`body -> 'purpose' @> '"tagging"'::jsonb`;
        if (remove.length > 0) {
          const removed = await trx
            .deleteFrom('bodies')
            .where('annotation_id', 'in', targetIds)
            .where('text_value', 'in', remove)
            .where(isTag)
            .returning('annotation_id')
            .execute();
          for (const r of removed) changed.add(r.annotation_id);
        }
        if (adding.length > 0) {
          const existing = await trx
            .selectFrom('bodies')
            .select(['annotation_id', 'text_value'])
            .where('annotation_id', 'in', targetIds)
            .where('text_value', 'in', adding)
            .where(isTag)
            .execute();
          const has = new Set(existing.map((e) => `${e.annotation_id}\n${e.text_value}`));
          const last = await trx
            .selectFrom('bodies')
            .select(['annotation_id', (eb) => eb.fn.max('position').as('position')])
            .where('annotation_id', 'in', targetIds)
            .groupBy('annotation_id')
            .execute();
          const next = new Map(last.map((l) => [l.annotation_id, Number(l.position) + 1]));
          const values = targetIds.flatMap((id) => {
            let position = next.get(id) ?? 0;
            return adding
              .filter((tag) => !has.has(`${id}\n${tag}`))
              .map((tag) => ({
                annotation_id: id,
                position: position++,
                body: JSON.stringify({ type: 'TextualBody', value: tag, purpose: 'tagging' }),
              }));
          });
          if (values.length > 0) {
            await trx.insertInto('bodies').values(values).execute();
            for (const v of values) changed.add(v.annotation_id);
          }
        }
        return touch(
          trx,
          targets.filter((t) => changed.has(t.id)),
          'updated',
          caller.userId,
        );
      });
    },

    async bulkTransferAnnotations(request) {
      const caller = requireAdmin(request);
      const { ids, to: requested } = request.body as BulkTransferRequest;
      const to = requested.toLowerCase();
      const user = await db
        .selectFrom('users')
        .select('principal_id')
        .where('principal_id', '=', to)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!user) throw badRequest(`${to} is not an active user`);
      return runBulk(
        db,
        ids,
        caller,
        { permission: 'admin', deleted: 'any' },
        async (trx, targets) => {
          const moving = targets.filter((t) => t.created_by !== to);
          if (moving.length === 0) return [];
          for (const t of moving) {
            await trx
              .deleteFrom('acl')
              .where('annotation_id', '=', t.id)
              .where('principal_id', '=', t.created_by)
              .execute();
          }
          await trx
            .insertInto('acl')
            .values(
              moving.flatMap((t) =>
                PERMISSIONS.map((permission) => ({
                  annotation_id: t.id,
                  principal_id: to,
                  permission,
                  granted_by: caller.userId,
                })),
              ),
            )
            .onConflict((oc) => oc.doNothing())
            .execute();
          // A transfer moves the version on but not the content: the evaluations move with it,
          // so that none becomes stale, or current, by it (ADR 0050).
          await trx
            .updateTable('evaluations')
            .set({ annotation_version: sql`annotation_version + 1` })
            .where(
              'annotation_id',
              'in',
              moving.map((t) => t.id),
            )
            .execute();
          return touch(trx, moving, 'updated', caller.userId, { createdBy: to });
        },
      );
    },

    async exportAnnotations(request, reply) {
      const { format } = request.body as ExportRequest;
      const ids = canonicalIds((request.body as ExportRequest).ids);
      const records = await store.getMany(ids, request.caller);
      const annotations = ids.flatMap((id) => {
        const record = records.get(id);
        return record && record.deleted_at === null ? [toAnnotation(record, config.publicUrl)] : [];
      });
      if (format === 'tsv') {
        return reply
          .type('text/tab-separated-values; charset=utf-8')
          .header('content-disposition', 'attachment; filename="annotations.tsv"')
          .send(annotationsToTsv(annotations));
      }
      return reply
        .type('application/ld+json')
        .header('content-disposition', 'attachment; filename="annotations.jsonld"')
        .send({
          '@context': ANNOTATION_PROFILE,
          type: 'AnnotationCollection',
          total: annotations.length,
          first: { type: 'AnnotationPage', startIndex: 0, items: annotations },
        });
    },
  };
}
