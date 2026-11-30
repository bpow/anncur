/**
 * Folding documents that are one into one (docs/document-identity.md,
 * section 6), for an operator who has established that they are the same.
 * Not reachable from the API; `merge-cli.ts` drives it.
 */
import { sql, type Kysely } from 'kysely';
import { canonicalizeDoi } from '@anncur/model';
import type { Database } from '../db/index.js';
import { findDocumentIdByUri } from './service.js';

/**
 * Every column that references `documents`, and what a merge does with it.
 * A test compares this with the database's foreign keys, so a table added
 * later that points at documents fails the build until it is handled here.
 */
export const HANDLING: Record<string, 'moved'> = {
  'annotations.document_id': 'moved',
  'targets.document_id': 'moved',
  'document_uris.document_id': 'moved',
  'suggestion_batches.document_id': 'moved',
};

export interface MergeResult {
  /** Live and deleted annotations moved. */
  annotations: number;
  /** `updated` events written, one per live annotation moved. */
  events: number;
  targets: number;
  /** The others' URIs, normalized, now the survivor's. */
  uris: string[];
  suggestionBatches: number;
}

export interface InfoLogger {
  info(obj: unknown, msg?: string): void;
}

/**
 * Moves everything of `others` to `survivor` and deletes `others`. Run inside
 * a transaction. The survivor keeps its title; when it has none it takes the
 * oldest of the others' titles.
 */
export async function mergeDocuments(
  trx: Kysely<Database>,
  survivor: string,
  others: string[],
  actorId: string | null,
): Promise<MergeResult> {
  if (others.includes(survivor)) throw new Error('A document cannot be merged into itself');
  const none = { annotations: 0, events: 0, targets: 0, uris: [], suggestionBatches: 0 };
  if (others.length === 0) return none;
  // A concurrent write that references one of the others waits for this
  // lock and then fails its foreign key check, rather than committing after
  // the moves below and being lost to the delete's cascade.
  await trx
    .selectFrom('documents')
    .select('id')
    .where('id', 'in', [survivor, ...others])
    .forUpdate()
    .execute();

  const titled = await trx
    .selectFrom('documents')
    .select('title')
    .where('id', 'in', others)
    .where('title', 'is not', null)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .executeTakeFirst();
  if (titled) {
    await trx
      .updateTable('documents')
      .set({ title: titled.title })
      .where('id', '=', survivor)
      .where('title', 'is', null)
      .execute();
  }

  // One `updated` event per live annotation, written in one statement
  // whatever their number, while the others still pick them out. Deleted
  // annotations move too but are not announced.
  const events = await trx
    .insertInto('annotation_events')
    .columns(['annotation_id', 'document_id', 'kind', 'actor_id'])
    .expression(
      trx
        .selectFrom('annotations')
        .select([
          'id',
          sql<string>`${survivor}::uuid`.as('document_id'),
          sql<'updated'>`'updated'`.as('kind'),
          sql<string | null>`${actorId}::uuid`.as('actor_id'),
        ])
        .where('document_id', 'in', others)
        .where('deleted_at', 'is', null),
    )
    .executeTakeFirst();
  const moved = await trx
    .updateTable('annotations')
    .set({ document_id: survivor })
    .where('document_id', 'in', others)
    .executeTakeFirst();
  const targets = await trx
    .updateTable('targets')
    .set({ document_id: survivor })
    .where('document_id', 'in', others)
    .executeTakeFirst();
  const uris = await trx
    .updateTable('document_uris')
    .set({ document_id: survivor })
    .where('document_id', 'in', others)
    .returning('uri_normalized')
    .execute();
  const batches = await trx
    .updateTable('suggestion_batches')
    .set({ document_id: survivor })
    .where('document_id', 'in', others)
    .executeTakeFirst();
  await trx.deleteFrom('documents').where('id', 'in', others).execute();
  await trx
    .updateTable('documents')
    .set({ updated_at: new Date() })
    .where('id', '=', survivor)
    .execute();

  return {
    annotations: Number(moved.numUpdatedRows),
    events: Number(events.numInsertedOrUpdatedRows ?? 0),
    targets: Number(targets.numUpdatedRows),
    uris: uris.map((u) => u.uri_normalized),
    suggestionBatches: Number(batches.numUpdatedRows),
  };
}

/** Documents to fold together: a DOI's group from `document-conflicts.tsv`, or a set named by hand. */
export interface Group {
  /** Canonical, `doi:` and lower case. */
  doi?: string;
  ids: string[];
}

/**
 * The groups in hypis2anncur's `document-conflicts.tsv`, in the order they
 * first appear. Only the `doi` and `document_id` columns are read.
 */
export function parseConflicts(text: string): Group[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = (lines.shift() ?? '').split('\t');
  const doiCol = header.indexOf('doi');
  const idCol = header.indexOf('document_id');
  if (doiCol < 0 || idCol < 0)
    throw new Error('Expected a header with doi and document_id columns');
  const groups = new Map<string, Group>();
  for (const line of lines) {
    const cells = line.split('\t');
    const doi = canonicalizeDoi(cells[doiCol] ?? '');
    const id = cells[idCol]?.trim();
    if (!doi || !id) throw new Error(`Unreadable line: ${line}`);
    let group = groups.get(doi);
    if (!group) groups.set(doi, (group = { doi, ids: [] }));
    if (!group.ids.includes(id)) group.ids.push(id);
  }
  return [...groups.values()];
}

export interface DocumentSummary {
  id: string;
  title: string | null;
  created: Date;
  uris: { uri: string; relation: string }[];
  live: number;
  deleted: number;
}

export interface Inspection {
  /** Existing documents, oldest first: the first is the survivor. */
  documents: DocumentSummary[];
  /** Ids that no longer exist, perhaps merged by an earlier run. */
  missing: string[];
  /** Set when the group is not to be merged. */
  skip?: string;
  /** The document holding the group's DOI now, when that is not one of the group's. */
  holder?: string;
  titlesDiffer: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The group as the database has it now, which may differ from when the file
 * was written. `resolve` maps a document merged earlier in the same run to
 * the one it went into, which a dry run has not actually merged.
 */
export async function inspectGroup(
  db: Kysely<Database>,
  group: Group,
  resolve: (id: string) => string = (id) => id,
): Promise<Inspection> {
  const ids = group.ids.filter((id) => UUID.test(id));
  const rows =
    ids.length === 0
      ? []
      : await db
          .selectFrom('documents')
          .select(['id', 'title', 'created_at'])
          .where('id', 'in', ids)
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .execute();
  const found = rows.map((r) => r.id);
  const uris =
    found.length === 0
      ? []
      : await db
          .selectFrom('document_uris')
          .select(['document_id', 'uri', 'relation'])
          .where('document_id', 'in', found)
          .orderBy('created_at', 'asc')
          .orderBy('uri_normalized', 'asc')
          .execute();
  const counts =
    found.length === 0
      ? []
      : await db
          .selectFrom('annotations')
          .select((eb) => [
            'document_id',
            eb.fn.countAll<string>().filterWhere('deleted_at', 'is', null).as('live'),
            eb.fn.countAll<string>().filterWhere('deleted_at', 'is not', null).as('deleted'),
          ])
          .where('document_id', 'in', found)
          .groupBy('document_id')
          .execute();
  const documents = rows.map((r) => {
    const n = counts.find((c) => c.document_id === r.id);
    return {
      id: r.id,
      title: r.title,
      created: new Date(r.created_at),
      uris: uris
        .filter((u) => u.document_id === r.id)
        .map((u) => ({ uri: u.uri, relation: u.relation })),
      live: Number(n?.live ?? 0),
      deleted: Number(n?.deleted ?? 0),
    };
  });
  const missing = group.ids.filter((id) => !found.includes(id));
  const result: Inspection = { documents, missing, titlesDiffer: titlesDiffer(documents) };

  if (group.doi) {
    const held = await findDocumentIdByUri(db, group.doi);
    const holder = held && resolve(held);
    if (!holder) result.skip = 'no document holds the DOI now';
    else if (!found.includes(holder)) {
      result.skip = 'the DOI is held outside the group';
      result.holder = holder;
    }
  }
  if (!result.skip && documents.length < 2) result.skip = 'fewer than two documents left';
  return result;
}

function titlesDiffer(documents: DocumentSummary[]): boolean {
  const titles = new Set(documents.flatMap((d) => (d.title ? [d.title.trim().toLowerCase()] : [])));
  return titles.size > 1;
}

/** The survivor as `mergeDocuments` would leave it, given the group's documents oldest first. */
function combined([survivor, ...others]: [DocumentSummary, ...DocumentSummary[]]): DocumentSummary {
  const all = [survivor, ...others];
  return {
    ...survivor,
    title: survivor.title ?? others.find((d) => d.title !== null)?.title ?? null,
    uris: all.flatMap((d) => d.uris),
    live: all.reduce((n, d) => n + d.live, 0),
    deleted: all.reduce((n, d) => n + d.deleted, 0),
  };
}

export interface RunSummary {
  merged: number;
  removed: number;
  skipped: Record<string, number>;
  /** The error that stopped the run; groups after it were not tried. */
  failed?: { group: Group; error: unknown };
}

/**
 * Describes each group and, with `apply`, merges it in its own transaction,
 * so a failure leaves earlier groups merged and later ones untouched. Groups
 * may overlap: a document merged by an earlier group stands for the one it
 * went into in later ones, in a dry run as in a real one, so that the two
 * agree.
 */
export async function runGroups(
  db: Kysely<Database>,
  groups: Group[],
  options: { apply: boolean; print: (line: string) => void; log?: InfoLogger },
): Promise<RunSummary> {
  const { apply } = options;
  // Everything printed may come from pages or the file: keep it inert.
  const print = (line: string) => options.print(printable(line));
  const summary: RunSummary = { merged: 0, removed: 0, skipped: {} };
  const mergedInto = new Map<string, string>();
  const planned = new Map<string, DocumentSummary>();
  const resolve = (id: string): string => {
    let at = id;
    for (let next = mergedInto.get(at); next !== undefined; next = mergedInto.get(at)) at = next;
    return at;
  };
  const skip = ({ skip: reason, holder }: Inspection) => {
    if (!reason) return;
    print(`  skipped: ${reason}${holder ? ` (by ${holder})` : ''}`);
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1;
  };
  const merged = (survivor: string, others: string[]) => {
    for (const id of others) mergedInto.set(id, survivor);
    summary.merged++;
    summary.removed += others.length;
  };
  for (const original of groups) {
    print('');
    print(original.doi ?? `documents ${original.ids.join(', ')}`);
    for (const id of original.ids) {
      const now = resolve(id);
      if (now !== id) print(`  ! overlaps an earlier group: ${id} was merged into ${now}`);
    }
    const group = { ...original, ids: [...new Set(original.ids.map(resolve))] };
    if (!apply) {
      // Nothing is merged, so a survivor of an earlier group is shown as that merge would leave it.
      const read = await inspectGroup(db, group, resolve);
      const documents = read.documents.map((d) => planned.get(d.id) ?? d);
      const inspection = { ...read, documents, titlesDiffer: titlesDiffer(documents) };
      describe(inspection, print);
      if (inspection.skip) skip(inspection);
      else {
        const survivor = combined(documents as [DocumentSummary, ...DocumentSummary[]]);
        planned.set(survivor.id, survivor);
        print(`  would merge ${documents.length - 1} into the first`);
        merged(
          survivor.id,
          documents.slice(1).map((d) => d.id),
        );
      }
      continue;
    }
    try {
      const outcome = await db.transaction().execute(async (trx) => {
        const ids = group.ids.filter((id) => UUID.test(id));
        if (ids.length > 0) {
          // Hold the group still between the checks and the merge.
          await trx
            .selectFrom('documents')
            .select('id')
            .where('id', 'in', ids)
            .forUpdate()
            .execute();
        }
        const inspection = await inspectGroup(trx, group, resolve);
        describe(inspection, print);
        if (inspection.skip) return { skipped: inspection };
        const [survivor, ...others] = inspection.documents.map((d) => d.id) as [
          string,
          ...string[],
        ];
        return { survivor, others, result: await mergeDocuments(trx, survivor, others, null) };
      });
      // Reported only once committed.
      if ('skipped' in outcome) {
        skip(outcome.skipped);
        continue;
      }
      const { survivor, others, result: r } = outcome;
      // Merges cannot be undone; this line is how a bad one is diagnosed.
      options.log?.info({ survivor, others, uris: r.uris }, 'documents merged');
      print(
        `  merged: ${r.annotations} annotations (${r.events} live), ${r.targets} targets, ` +
          `${r.uris.length} URIs and ${r.suggestionBatches} suggestion batches moved`,
      );
      merged(survivor, others);
    } catch (error) {
      print(`  failed: ${error instanceof Error ? error.message : String(error)}`);
      summary.failed = { group: original, error };
      break;
    }
  }
  return summary;
}

/** `text` with C0 and C1 control characters (terminal escapes among them) written as `\uXXXX`. */
export function printable(text: string): string {
  return text.replace(CONTROL, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
// eslint-disable-next-line no-control-regex -- matching them is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

function describe(inspection: Inspection, print: (line: string) => void): void {
  inspection.documents.forEach((d, i) => {
    const title = d.title === null ? '(no title)' : JSON.stringify(d.title);
    const deleted = d.deleted > 0 ? ` (+${d.deleted} deleted)` : '';
    print(
      `  ${i === 0 ? 'keep ' : 'merge'} ${d.id}  created ${d.created.toISOString().slice(0, 10)}  ` +
        `${d.live} annotations${deleted}  ${title}`,
    );
    for (const u of d.uris) print(`          ${u.relation.padEnd(15)} ${u.uri}`);
  });
  for (const id of inspection.missing) print(`  gone  ${id} (merged or deleted since)`);
  if (inspection.titlesDiffer) print('  ! the titles differ: check that these are one article');
}
