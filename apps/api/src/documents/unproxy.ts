/**
 * Unproxied addresses for URIs recorded before their proxy was listed
 * (ADR 0049). Pages registered since get them from `normalizeLinks`.
 */
import type { Kysely } from 'kysely';
import { canonicalizeUri, unproxyCandidates } from '@anncur/model';
import type { Database } from '../db/index.js';
import { likeliestAddress } from './service.js';

export interface UnproxyConflict {
  /** The document holding the proxied URI, and the other one holding the address it stands for. */
  documents: [string, string];
  proxied: string;
  unproxied: string;
}

export interface UnproxySummary {
  /** Proxied URIs whose address was (or would be) recorded. */
  added: number;
  /** Those whose address their document already holds. */
  known: number;
  conflicts: UnproxyConflict[];
}

/**
 * Records, for every URI under one of `suffixes`, the address it stands for
 * on the same document. An address another document holds is reported, not
 * moved: merging is the operator's decision (docs/document-identity.md, section 6).
 */
export async function recordUnproxied(
  db: Kysely<Database>,
  suffixes: readonly string[],
  apply: boolean,
): Promise<UnproxySummary> {
  const summary: UnproxySummary = { added: 0, known: 0, conflicts: [] };
  if (suffixes.length === 0) return summary;
  const proxied = await db
    .selectFrom('document_uris')
    .select(['document_id', 'uri_normalized'])
    .where((eb) =>
      eb.or(
        suffixes.flatMap((s) => {
          const host = `https://%.${s.replace(/^\*\./, '').replace(/[\\%_]/g, '\\$&')}`;
          return [
            eb('uri_normalized', 'like', `${host}/%`),
            eb('uri_normalized', 'like', `${host}:%`),
          ];
        }),
      ),
    )
    .orderBy('created_at')
    .orderBy('uri_normalized')
    .execute();
  // What this run has given a document, so that counting says what recording would do.
  const given = new Map<string, string>();
  for (const row of proxied) {
    // The normalized form, since a link is stored as reported and may be relative.
    const address = await likeliestAddress(db, unproxyCandidates(row.uri_normalized, { suffixes }));
    const normalized = address && canonicalizeUri(address);
    if (!address || !normalized) continue;
    const stored = await db
      .selectFrom('document_uris')
      .select('document_id')
      .where('uri_normalized', '=', normalized)
      .executeTakeFirst();
    const holder = stored?.document_id ?? given.get(normalized);
    if (holder === row.document_id) {
      summary.known += 1;
    } else if (holder !== undefined) {
      summary.conflicts.push({
        documents: [row.document_id, holder],
        proxied: row.uri_normalized,
        unproxied: normalized,
      });
    } else {
      if (apply) {
        await db
          .insertInto('document_uris')
          .values({
            document_id: row.document_id,
            uri: address,
            uri_normalized: normalized,
            relation: 'unproxied',
            claimant_normalized: row.uri_normalized,
          })
          .onConflict((oc) => oc.column('uri_normalized').doNothing())
          .execute();
      }
      given.set(normalized, row.document_id);
      summary.added += 1;
    }
  }
  return summary;
}
