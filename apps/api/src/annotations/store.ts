/**
 * Annotation persistence. Every query that returns annotations carries the
 * ACL filter for the caller's principals (ADR 0006); nothing here reads an
 * annotation without it. Writes record an `annotation_events` row in the
 * same transaction so that the event stream sees exactly what was committed.
 */
import {
  sql,
  type Kysely,
  type SelectQueryBuilder,
  type UpdateQueryBuilder,
  type UpdateResult,
} from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { stableStringify, type AnchoringState, type Permission } from '@anncur/model';
import type { Caller, UserCaller } from '../auth/caller.js';
import { PUBLIC_PRINCIPAL_ID, type Database } from '../db/index.js';
import { documentForSource } from '../documents/service.js';
import { preconditionFailed, unprocessable } from '../problems.js';
import type { Cursor } from './cursor.js';
import type { ParsedAnnotation } from './input.js';
import { annotationIdFromIri, type AnnotationRecord } from './serialize.js';

export interface SearchFilters {
  documentId?: string | undefined;
  text?: string | undefined;
  title?: string | undefined;
  motivation?: string | undefined;
  purpose?: string | undefined;
  profile?: string | undefined;
  creator?: string | undefined;
  state?: AnchoringState | undefined;
  parent?: string | undefined;
  /** Readable by this principal; the route only accepts the caller's own. */
  principal?: string | undefined;
  tag?: string | undefined;
  tagIgnoreCase?: boolean | undefined;
  tagSubstring?: boolean | undefined;
  term?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
}

export interface ListOptions extends SearchFilters {
  /** Deleted annotations the caller may delete, instead of live ones. */
  deleted?: boolean | undefined;
  sort?: 'created' | 'modified' | undefined;
  order?: 'asc' | 'desc' | undefined;
  /** Only what comes after this in the ordering; `total` still counts everything. */
  after?: Cursor | undefined;
  limit: number;
  offset: number;
}

export interface DocumentGroups {
  total: number;
  items: { documentId: string | null; count: number; latest: Date }[];
}

export interface ListResult {
  total: number;
  modified: Date | null;
  items: AnnotationRecord[];
  /** The last place on this page, when there is more after it. */
  next?: Cursor;
}

type AnnotationQuery = SelectQueryBuilder<Database, 'annotations', object>;

const principalArray = (ids: string[]) => sql`${ids}::uuid[]`;

/** `true` when one of the principals holds `permission` on the annotation row aliased `annotations`. */
export function hasPermission(ids: string[], permission: Permission) {
  return sql<boolean>`exists (select 1 from acl where acl.annotation_id = annotations.id and acl.permission = ${permission} and acl.principal_id = any(${principalArray(ids)}))`;
}

/**
 * `true` when one of the principals already held `permission` no later than
 * `asOf`. Pins the check to a point in time instead of whatever the ACL
 * holds when the check happens to run, so a grant racing a live event's
 * delivery cannot make an earlier event visible that was not at the time it
 * occurred (events.ts). `asOf` is Postgres's own text rendering of a
 * timestamptz (microsecond precision): a `Date` here would round down to
 * millisecond precision, coarser than the column, and wrongly exclude a
 * grant made in the very same transaction as the event.
 */
function hasHeldPermission(ids: string[], permission: Permission, asOf: string) {
  return sql<boolean>`exists (select 1 from acl where acl.annotation_id = annotations.id and acl.permission = ${permission} and acl.principal_id = any(${principalArray(ids)}) and acl.granted_at <= ${asOf}::timestamptz)`;
}

/**
 * The `updated_at` of an annotation being written: now, or a millisecond past
 * the last one when that is no earlier. Clients hold `modified` at
 * millisecond precision and send it back as the version they saw (ADR 0050),
 * so no two writes may leave an annotation with the same one.
 */
export const nextModified = sql<Date>`greatest(now(), date_trunc('milliseconds', annotations.updated_at) + interval '1 millisecond')`;

export class AnnotationStore {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly publicUrl: string,
    private readonly proxySuffixes: readonly string[] = [],
  ) {}

  /** Annotations the caller may read, deleted ones included; callers decide how to answer for those. */
  private visible(db: Kysely<Database>, caller: Caller): AnnotationQuery {
    return db.selectFrom('annotations').where(hasPermission(caller.principalIds, 'read'));
  }

  private withRecord(query: AnnotationQuery, caller: Caller) {
    return query
      .leftJoin('users', 'users.principal_id', 'annotations.created_by')
      .select((eb) => [
        'annotations.id',
        'annotations.document_id',
        'annotations.parent_id',
        'annotations.created_by',
        'users.display_name as creator_name',
        'annotations.created_at',
        'annotations.updated_at',
        'annotations.version',
        'annotations.motivation',
        'annotations.data',
        'annotations.deleted_at',
        jsonArrayFrom(
          eb
            .selectFrom('bodies')
            .select(['bodies.position', 'bodies.body'])
            .whereRef('bodies.annotation_id', '=', 'annotations.id')
            .orderBy('bodies.position'),
        ).as('bodies'),
        jsonArrayFrom(
          eb
            .selectFrom('targets')
            .select([
              'targets.position',
              'targets.source',
              'targets.selectors',
              'targets.anchoring_state',
              'targets.repair',
              'targets.data',
            ])
            .whereRef('targets.annotation_id', '=', 'annotations.id')
            .orderBy('targets.position'),
        ).as('targets'),
        sql<
          Permission[]
        >`coalesce((select array_agg(distinct acl.permission order by acl.permission) from acl where acl.annotation_id = annotations.id and acl.principal_id = any(${principalArray(caller.principalIds)})), '{}')`.as(
          'permissions',
        ),
        sql<boolean>`exists (select 1 from acl where acl.annotation_id = annotations.id and acl.principal_id = ${PUBLIC_PRINCIPAL_ID} and acl.permission = 'read')`.as(
          'public',
        ),
        sql<boolean>`exists (select 1 from evaluations where evaluations.annotation_id = annotations.id)`.as(
          'evaluated',
        ),
      ]);
  }

  async get(id: string, caller: Caller): Promise<AnnotationRecord | undefined> {
    const row = await this.withRecord(this.visible(this.db, caller), caller)
      .where('annotations.id', '=', id)
      .executeTakeFirst();
    return row;
  }

  /**
   * The queries behind `list`. `page` computes the filtered set once, in a
   * materialized CTE, and returns its size, its latest modification and the
   * ids of the requested page in order, and one more if there is one;
   * `records` loads those annotations.
   * Counting and paging in two statements paid the ACL join twice, and the
   * paging statement built every row before the offset only to discard it
   * (docs/performance.md).
   */
  listQueries(caller: Caller, options: ListOptions) {
    const column = options.sort === 'modified' ? 'updated_at' : 'created_at';
    const order = options.order ?? 'desc';
    const { after } = options;
    const page = this.db
      .with(
        (cte) => cte('matched').materialized(),
        () => this.matched(caller, options),
      )
      .selectNoFrom((eb) => [
        eb
          .selectFrom('matched')
          .select((e) => e.fn.countAll<string>().as('total'))
          .as('total'),
        eb
          .selectFrom('matched')
          .select((e) => e.fn.max('matched.updated_at').as('modified'))
          .as('modified'),
        jsonArrayFrom(
          eb
            .selectFrom('matched')
            .select([
              'matched.id',
              sql<string>`to_char(${sql.ref(`matched.${column}`)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
                'at',
              ),
            ])
            .$if(after !== undefined, (qb) =>
              qb.where(
                sql<boolean>`(${sql.ref(`matched.${column}`)}, matched.id) ${sql.raw(order === 'asc' ? '>' : '<')} (${after?.at}::timestamptz, ${after?.id}::uuid)`,
              ),
            )
            .orderBy(column, order)
            .orderBy('matched.id', order)
            .limit(options.limit + 1)
            .offset(options.offset),
        ).as('ids'),
      ]);
    const records = (ids: string[]) =>
      this.byIds(ids, caller).where(
        'annotations.deleted_at',
        options.deleted ? 'is not' : 'is',
        null,
      );
    return { page, records };
  }

  /** The annotations a listing or grouping covers: the caller's, filtered. */
  private matched(caller: Caller, options: ListOptions) {
    const base = options.deleted
      ? this.visible(this.db, caller)
          .where('annotations.deleted_at', 'is not', null)
          .where(hasPermission(caller.principalIds, 'delete'))
      : this.visible(this.db, caller).where('annotations.deleted_at', 'is', null);
    return applyFilters(base, options).select([
      'annotations.id',
      'annotations.document_id',
      'annotations.created_at',
      'annotations.updated_at',
    ]);
  }

  /**
   * The matching annotations grouped by document (ADR 0045): the number of
   * groups and a page of them, each with its count and latest annotation,
   * ordered by that. Annotations without a document form one group.
   */
  async groupByDocument(caller: Caller, options: ListOptions): Promise<DocumentGroups> {
    const column = options.sort === 'modified' ? 'updated_at' : 'created_at';
    const order = options.order ?? 'desc';
    const row = await this.db
      .with(
        (cte) => cte('matched').materialized(),
        () => this.matched(caller, options),
      )
      .with('groups', (db) =>
        db
          .selectFrom('matched')
          .select((e) => [
            'matched.document_id',
            e.fn.countAll<string>().as('count'),
            e.fn.max(`matched.${column}`).as('latest'),
          ])
          .groupBy('matched.document_id'),
      )
      .selectNoFrom((eb) => [
        eb
          .selectFrom('groups')
          .select((e) => e.fn.countAll<string>().as('total'))
          .as('total'),
        jsonArrayFrom(
          eb
            .selectFrom('groups')
            .selectAll()
            .orderBy('latest', order)
            .orderBy(sql`document_id ${sql.raw(order)} nulls last`)
            .limit(options.limit)
            .offset(options.offset),
        ).as('groups'),
      ])
      .executeTakeFirstOrThrow();
    return {
      total: Number(row.total ?? 0),
      items: row.groups.map((g) => ({
        documentId: g.document_id,
        count: Number(g.count),
        latest: new Date(g.latest),
      })),
    };
  }

  /** The annotations among `ids` the caller may read, deleted ones included, by id. */
  async getMany(ids: string[], caller: Caller): Promise<Map<string, AnnotationRecord>> {
    if (ids.length === 0) return new Map();
    const rows = await this.byIds(ids, caller).execute();
    return new Map(rows.map((row) => [row.id, row]));
  }

  private byIds(ids: string[], caller: Caller) {
    return this.withRecord(this.visible(this.db, caller), caller).where(
      'annotations.id',
      'in',
      ids,
    );
  }

  /** Readable, undeleted annotations matching the filters, with the total and the latest modification. */
  async list(caller: Caller, options: ListOptions): Promise<ListResult> {
    const queries = this.listQueries(caller, options);
    const page = await queries.page.executeTakeFirstOrThrow();
    const rows = page.ids.slice(0, options.limit);
    const ids = rows.map((row) => row.id);
    const last = page.ids.length > options.limit ? rows.at(-1) : undefined;
    const records = ids.length === 0 ? [] : await queries.records(ids).execute();
    const byId = new Map(records.map((record) => [record.id, record]));
    return {
      total: Number(page.total ?? 0),
      modified: page.modified ?? null,
      items: ids.flatMap((id) => byId.get(id) ?? []),
      ...(last
        ? { next: { sort: options.sort ?? 'created', order: options.order ?? 'desc', ...last } }
        : {}),
    };
  }

  async create(parsed: ParsedAnnotation, caller: UserCaller): Promise<string> {
    return this.db.transaction().execute((trx) => this.createIn(trx, parsed, caller));
  }

  /** `create` within a transaction the caller holds, so that other writes commit with it. */
  async createIn(
    trx: Kysely<Database>,
    parsed: ParsedAnnotation,
    caller: UserCaller,
  ): Promise<string> {
    const { parentId, documentIds } = await this.resolveReferences(trx, parsed, caller);
    let documentId = documentIds.find((d) => d !== undefined) ?? null;
    if (documentId === null && parentId) {
      const parent = await trx
        .selectFrom('annotations')
        .select('document_id')
        .where('id', '=', parentId)
        .executeTakeFirst();
      documentId = parent?.document_id ?? null;
    }
    const annotation = await trx
      .insertInto('annotations')
      .values({
        document_id: documentId,
        parent_id: parentId,
        created_by: caller.userId,
        motivation: parsed.motivation,
        data: JSON.stringify(parsed.data),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.writeParts(trx, annotation.id, parsed, documentIds);
    await trx
      .insertInto('acl')
      .values(
        (['read', 'update', 'delete', 'share'] as Permission[]).map((permission) => ({
          annotation_id: annotation.id,
          principal_id: caller.userId,
          permission,
          granted_by: caller.userId,
        })),
      )
      .execute();
    await trx
      .insertInto('annotation_events')
      .values({
        annotation_id: annotation.id,
        document_id: documentId,
        kind: 'created',
        actor_id: caller.userId,
      })
      .execute();
    return annotation.id;
  }

  /**
   * Replace an annotation's content. The caller has already been checked
   * for the permission; `expected` is the version `If-Match` named (`null`
   * for `*`), checked again by the write itself so that a concurrent write
   * between the read and this one fails with 412 instead of being lost.
   */
  async replace(
    current: AnnotationRecord,
    parsed: ParsedAnnotation,
    caller: UserCaller,
    expected: number | null,
  ): Promise<void> {
    for (const target of parsed.targets) {
      const before = current.targets.find((t) => t.position === parsed.targets.indexOf(target));
      if (
        before &&
        before.selectors !== null &&
        stableStringify(before.selectors) !== stableStringify(target.selectors)
      ) {
        throw unprocessable(
          `/target/${before.position}/selector is immutable (ADR 0010); record a repair in anchoring.repair instead`,
        );
      }
    }
    await this.db.transaction().execute(async (trx) => {
      const { parentId, documentIds } = await this.resolveReferences(trx, parsed, caller);
      const documentId = documentIds.find((d) => d !== undefined) ?? current.document_id;
      await this.claimVersion(
        trx
          .updateTable('annotations')
          .set({
            document_id: documentId,
            parent_id: parentId,
            motivation: parsed.motivation,
            data: JSON.stringify(parsed.data),
            version: sql`version + 1`,
            updated_at: nextModified,
          })
          .where('id', '=', current.id),
        expected,
      );
      await trx.deleteFrom('bodies').where('annotation_id', '=', current.id).execute();
      await trx.deleteFrom('targets').where('annotation_id', '=', current.id).execute();
      await this.writeParts(trx, current.id, parsed, documentIds);
      await trx
        .insertInto('annotation_events')
        .values({
          annotation_id: current.id,
          document_id: documentId,
          kind: 'updated',
          actor_id: caller.userId,
        })
        .execute();
    });
  }

  /** Soft-delete an annotation; `expected` as for `replace`. */
  async softDelete(
    current: AnnotationRecord,
    caller: UserCaller,
    expected: number | null,
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.claimVersion(
        trx
          .updateTable('annotations')
          .set({ deleted_at: sql`now()`, updated_at: nextModified, version: sql`version + 1` })
          .where('id', '=', current.id),
        expected,
      );
      await trx
        .insertInto('annotation_events')
        .values({
          annotation_id: current.id,
          document_id: current.document_id,
          kind: 'deleted',
          actor_id: caller.userId,
        })
        .execute();
    });
  }

  /** Whether the caller may currently read the annotation (deleted or not); `db` is the transaction to ask in. */
  async canRead(db: Kysely<Database>, id: string, caller: Caller): Promise<boolean> {
    const row = await this.visible(db, caller)
      .select('annotations.id')
      .where('annotations.id', '=', id)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Whether the caller already held read, no later than `asOf` (events.ts, live delivery). */
  async couldHaveRead(id: string, caller: Caller, asOf: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('annotations')
      .where('annotations.id', '=', id)
      .where(hasHeldPermission(caller.principalIds, 'read', asOf))
      .select('annotations.id')
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Run the update of the annotation row that a write starts with, only if
   * the annotation is not deleted and, unless `expected` is null, is still
   * at that version. The row stays locked until the transaction ends, so of
   * two writes that read the same version one fails here with 412.
   */
  private async claimVersion(
    update: UpdateQueryBuilder<Database, 'annotations', 'annotations', UpdateResult>,
    expected: number | null,
  ): Promise<void> {
    let query = update.where('deleted_at', 'is', null);
    if (expected !== null) query = query.where('version', '=', expected);
    const result = await query.executeTakeFirst();
    if (result.numUpdatedRows === 0n) throw preconditionFailed();
  }

  private async resolveReferences(
    trx: Kysely<Database>,
    parsed: ParsedAnnotation,
    caller: UserCaller,
  ): Promise<{ parentId: string | null; documentIds: (string | undefined)[] }> {
    let parentId: string | null = null;
    const documentIds: (string | undefined)[] = [];
    for (const [i, target] of parsed.targets.entries()) {
      const annotationId = annotationIdFromIri(this.publicUrl, target.source);
      if (annotationId !== undefined) {
        const parent = await this.visible(trx, caller)
          .select('annotations.id')
          .where('annotations.id', '=', annotationId)
          .where('annotations.deleted_at', 'is', null)
          .executeTakeFirst();
        if (!parent) throw unprocessable(`/target/${i}: no such annotation ${target.source}`);
        parentId ??= annotationId;
        documentIds.push(undefined);
      } else {
        documentIds.push(
          await documentForSource(trx, target.source, caller.userId, this.proxySuffixes),
        );
      }
    }
    return { parentId, documentIds };
  }

  private async writeParts(
    trx: Kysely<Database>,
    annotationId: string,
    parsed: ParsedAnnotation,
    documentIds: (string | undefined)[],
  ): Promise<void> {
    if (parsed.targets.length > 0) {
      await trx
        .insertInto('targets')
        .values(
          parsed.targets.map((t, position) => ({
            annotation_id: annotationId,
            position,
            source: t.source,
            document_id: documentIds[position] ?? null,
            selectors: t.selectors === null ? null : JSON.stringify(t.selectors),
            anchoring_state: t.anchoringState,
            repair: t.repair === null ? null : JSON.stringify(t.repair),
            data: JSON.stringify(t.data),
          })),
        )
        .execute();
    }
    if (parsed.bodies.length > 0) {
      await trx
        .insertInto('bodies')
        .values(
          parsed.bodies.map((body, position) => ({
            annotation_id: annotationId,
            position,
            body: JSON.stringify(body),
          })),
        )
        .execute();
    }
  }
}

function applyFilters(query: AnnotationQuery, f: SearchFilters): AnnotationQuery {
  let q = query;
  if (f.documentId !== undefined) q = q.where('annotations.document_id', '=', f.documentId);
  if (f.creator !== undefined) q = q.where('annotations.created_by', '=', f.creator);
  if (f.parent !== undefined) q = q.where('annotations.parent_id', '=', f.parent);
  if (f.principal !== undefined) q = q.where(hasPermission([f.principal], 'read'));
  if (f.tag !== undefined) {
    const tag = f.tag;
    const pattern = f.tagSubstring ? `%${tag.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    const match =
      pattern !== undefined
        ? f.tagIgnoreCase
          ? sql<boolean>`bodies.text_value ilike ${pattern}`
          : sql<boolean>`bodies.text_value like ${pattern}`
        : f.tagIgnoreCase
          ? sql<boolean>`lower(bodies.text_value) = lower(${tag})`
          : sql<boolean>`bodies.text_value = ${tag}`;
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('bodies')
          .select('bodies.id')
          .whereRef('bodies.annotation_id', '=', 'annotations.id')
          .where(match)
          .where(sql<boolean>`bodies.body -> 'purpose' @> '"tagging"'::jsonb`),
      ),
    );
  }
  if (f.term !== undefined) {
    const term = f.term;
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('bodies')
          .select('bodies.id')
          .whereRef('bodies.annotation_id', '=', 'annotations.id')
          .where('bodies.body_type', '=', 'StructuredBody')
          .where(
            sql<boolean>`jsonb_path_exists(bodies.body, '$.value.** ? (@.id == $term)', jsonb_build_object('term', ${term}::text))`,
          ),
      ),
    );
  }
  if (f.motivation !== undefined) {
    q = q.where(sql<boolean>`${f.motivation} = any(annotations.motivation)`);
  }
  if (f.since !== undefined) q = q.where('annotations.updated_at', '>=', new Date(f.since));
  if (f.until !== undefined) q = q.where('annotations.updated_at', '<', new Date(f.until));
  if (f.state !== undefined) {
    q = q.where((eb) =>
      eb.exists(
        eb
          .selectFrom('targets')
          .select('targets.id')
          .whereRef('targets.annotation_id', '=', 'annotations.id')
          .where('targets.anchoring_state', '=', f.state as AnchoringState),
      ),
    );
  }
  if (f.purpose !== undefined || f.profile !== undefined) {
    q = q.where((eb) => {
      let bodies = eb
        .selectFrom('bodies')
        .select('bodies.id')
        .whereRef('bodies.annotation_id', '=', 'annotations.id');
      if (f.purpose !== undefined) {
        bodies = bodies.where(
          sql<boolean>`bodies.body -> 'purpose' @> to_jsonb(${f.purpose}::text)`,
        );
      }
      if (f.profile !== undefined) bodies = bodies.where('bodies.profile', '=', f.profile);
      return eb.exists(bodies);
    });
  }
  if (f.text !== undefined && f.text.trim() !== '') {
    const tsquery = sql`websearch_to_tsquery('english', ${f.text})`;
    // The matching ids come from the two GIN indexes as one set. Written as
    // an OR of correlated EXISTS clauses the condition was evaluated per
    // annotation and used neither index (docs/performance.md).
    q = q.where('annotations.id', 'in', (eb) =>
      eb
        .selectFrom('bodies')
        .select('bodies.annotation_id')
        .where(sql<boolean>`bodies.text_search @@ ${tsquery}`)
        .union(
          eb
            .selectFrom('targets')
            .select('targets.annotation_id')
            .where(sql<boolean>`targets.quote_search @@ ${tsquery}`),
        ),
    );
  }
  if (f.title !== undefined && f.title.trim() !== '') {
    const tsquery = sql`websearch_to_tsquery('english', ${f.title})`;
    q = q.where('annotations.document_id', 'in', (eb) =>
      eb
        .selectFrom('documents')
        .select('documents.id')
        .where(sql<boolean>`documents.title_search @@ ${tsquery}`),
    );
  }
  return q;
}
