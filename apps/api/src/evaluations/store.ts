/**
 * Evaluations: a reader's agree or disagree verdict on an annotation (ADR
 * 0050). They carry no ACL of their own. Every query here joins the
 * annotation and filters on the caller's `read` permission (ADR 0006), so
 * whoever may read an annotation may read its evaluations and nobody else.
 * A verdict by the annotation's creator is never reported: none can be
 * made, and one made before an ownership transfer (ADR 0043) stops counting.
 */
import { sql, type Kysely } from 'kysely';
import type { components } from '@anncur/api-client';
import type { Caller, UserCaller } from '../auth/caller.js';
import type { Database, Verdict } from '../db/index.js';
import { isoDate } from '../annotations/serialize.js';
import { hasPermission } from '../annotations/store.js';
import { conflict, forbidden, notFound } from '../problems.js';

export type Evaluation = components['schemas']['Evaluation'];
export type EvaluationSummary = components['schemas']['EvaluationSummary'];
export type EvaluationInput = components['schemas']['EvaluationInput'];

/** The summary of an annotation nobody has evaluated. */
export const emptySummary = (): EvaluationSummary => ({
  current: { agree: 0, disagree: 0 },
  stale: { agree: 0, disagree: 0 },
});

interface Row {
  annotation_id: string;
  user_id: string;
  display_name: string | null;
  verdict: Verdict;
  comment: string | null;
  annotation_version: number;
  stale: boolean;
  created_at: Date;
  updated_at: Date;
}

function toEvaluation(row: Row): Evaluation {
  return {
    evaluator: {
      id: row.user_id,
      ...(row.display_name ? { displayName: row.display_name } : {}),
    },
    verdict: row.verdict,
    ...(row.comment !== null ? { comment: row.comment } : {}),
    annotationVersion: row.annotation_version,
    stale: row.stale,
    created: isoDate(row.created_at),
    modified: isoDate(row.updated_at),
  };
}

export class EvaluationStore {
  constructor(private readonly db: Kysely<Database>) {}

  /** Evaluations of live annotations the caller may read, with whether each is stale. */
  private visible(db: Kysely<Database>, caller: Caller) {
    return db
      .selectFrom('evaluations')
      .innerJoin('annotations', 'annotations.id', 'evaluations.annotation_id')
      .where('annotations.deleted_at', 'is', null)
      .where(hasPermission(caller.principalIds, 'read'))
      .whereRef('evaluations.user_id', '<>', 'annotations.created_by');
  }

  private rows(db: Kysely<Database>, caller: Caller) {
    return this.visible(db, caller)
      .leftJoin('users', 'users.principal_id', 'evaluations.user_id')
      .select([
        'evaluations.annotation_id',
        'evaluations.user_id',
        'users.display_name',
        'evaluations.verdict',
        'evaluations.comment',
        'evaluations.annotation_version',
        sql<boolean>`evaluations.annotation_version < annotations.version`.as('stale'),
        'evaluations.created_at',
        'evaluations.updated_at',
      ]);
  }

  /** Whether the caller may read the annotation and it is not deleted. */
  private async readable(db: Kysely<Database>, id: string, caller: Caller): Promise<boolean> {
    const row = await db
      .selectFrom('annotations')
      .select('annotations.id')
      .where('annotations.id', '=', id)
      .where('annotations.deleted_at', 'is', null)
      .where(hasPermission(caller.principalIds, 'read'))
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The annotation's evaluations, latest change first; undefined when the caller may not read it. */
  async list(
    id: string,
    caller: Caller,
  ): Promise<{ summary: EvaluationSummary; items: Evaluation[] } | undefined> {
    if (!(await this.readable(this.db, id, caller))) return undefined;
    const rows = await this.rows(this.db, caller)
      .where('evaluations.annotation_id', '=', id)
      .orderBy('evaluations.updated_at', 'desc')
      .orderBy('evaluations.user_id')
      .execute();
    const summary = emptySummary();
    for (const row of rows) {
      summary[row.stale ? 'stale' : 'current'][row.verdict] += 1;
      if (caller.kind === 'user' && row.user_id === caller.userId) {
        summary.mine = toEvaluation(row);
      }
    }
    return { summary, items: rows.map(toEvaluation) };
  }

  /**
   * Summaries for those of `ids` that the caller may read and that have
   * evaluations, by annotation id: the counts in one grouped query and the
   * caller's own evaluations in another.
   */
  async summaries(ids: string[], caller: Caller): Promise<Map<string, EvaluationSummary>> {
    const result = new Map<string, EvaluationSummary>();
    if (ids.length === 0) return result;
    const stale = sql<boolean>`evaluations.annotation_version < annotations.version`;
    const counts = await this.visible(this.db, caller)
      .where('evaluations.annotation_id', 'in', ids)
      .select((eb) => [
        'evaluations.annotation_id',
        'evaluations.verdict',
        stale.as('stale'),
        eb.fn.countAll<string>().as('count'),
      ])
      .groupBy(['evaluations.annotation_id', 'evaluations.verdict', stale])
      .execute();
    for (const row of counts) {
      const summary = result.get(row.annotation_id) ?? emptySummary();
      summary[row.stale ? 'stale' : 'current'][row.verdict] = Number(row.count);
      result.set(row.annotation_id, summary);
    }
    if (caller.kind === 'user' && result.size > 0) {
      const mine = await this.rows(this.db, caller)
        .where('evaluations.annotation_id', 'in', [...result.keys()])
        .where('evaluations.user_id', '=', caller.userId)
        .execute();
      for (const row of mine) {
        const summary = result.get(row.annotation_id);
        if (summary) summary.mine = toEvaluation(row);
      }
    }
    return result;
  }

  /** The summary for one annotation, with zero counts when it has no evaluations the caller may see. */
  async summary(id: string, caller: Caller): Promise<EvaluationSummary> {
    return (await this.summaries([id], caller)).get(id) ?? emptySummary();
  }

  /**
   * Make or replace the caller's evaluation, at the annotation's current
   * version. The annotation's row is locked against writes first, so the
   * version recorded is the one the annotation still has at commit.
   */
  async put(id: string, input: EvaluationInput, caller: UserCaller): Promise<Evaluation> {
    return this.db.transaction().execute(async (trx) => {
      const annotation = await this.lock(trx, id, caller);
      if (annotation.created_by === caller.userId) {
        throw forbidden('you cannot evaluate your own annotation');
      }
      // `modified` is what clients hold. Every write moves it on by at least a millisecond
      // (`nextModified`), the precision they hold it at, so it names one version.
      if (
        input.annotationModified !== undefined &&
        Date.parse(input.annotationModified) !== new Date(annotation.updated_at).getTime()
      ) {
        throw conflict('the annotation has changed since you saw it; review it and try again');
      }
      await trx
        .insertInto('evaluations')
        .values({
          annotation_id: id,
          user_id: caller.userId,
          verdict: input.verdict,
          comment: input.comment ?? null,
          annotation_version: annotation.version,
        })
        .onConflict((oc) =>
          oc.columns(['annotation_id', 'user_id']).doUpdateSet({
            verdict: input.verdict,
            comment: input.comment ?? null,
            annotation_version: annotation.version,
            updated_at: sql`now()`,
          }),
        )
        .execute();
      await this.record(trx, annotation, caller);
      const row = await this.rows(trx, caller)
        .where('evaluations.annotation_id', '=', id)
        .where('evaluations.user_id', '=', caller.userId)
        .executeTakeFirstOrThrow();
      return toEvaluation(row);
    });
  }

  /** Withdraw the caller's evaluation, if there is one. */
  async remove(id: string, caller: UserCaller): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const annotation = await this.lock(trx, id, caller);
      const result = await trx
        .deleteFrom('evaluations')
        .where('annotation_id', '=', id)
        .where('user_id', '=', caller.userId)
        .executeTakeFirst();
      if (result.numDeletedRows > 0n) await this.record(trx, annotation, caller);
    });
  }

  /**
   * Locks the annotation's row against updates and returns it; 404 when it
   * is deleted or the caller may not read it. Locked first and checked in a
   * second statement, which then sees the row as the lock left it.
   */
  private async lock(trx: Kysely<Database>, id: string, caller: Caller) {
    await trx.selectFrom('annotations').select('id').where('id', '=', id).forShare().execute();
    const row = await trx
      .selectFrom('annotations')
      .select([
        'annotations.id',
        'annotations.document_id',
        'annotations.created_by',
        'annotations.version',
        'annotations.updated_at',
      ])
      .where('annotations.id', '=', id)
      .where('annotations.deleted_at', 'is', null)
      .where(hasPermission(caller.principalIds, 'read'))
      .executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  private async record(
    trx: Kysely<Database>,
    annotation: { id: string; document_id: string | null },
    caller: UserCaller,
  ): Promise<void> {
    await trx
      .insertInto('annotation_events')
      .values({
        annotation_id: annotation.id,
        document_id: annotation.document_id,
        kind: 'evaluated',
        actor_id: caller.userId,
      })
      .execute();
  }
}
