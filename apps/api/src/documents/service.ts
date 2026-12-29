/**
 * Document identity (docs/document-identity.md, ADR 0014): resolving the
 * URIs a page reports to one document and finding the document a target
 * source belongs to. Merging is in merge.ts.
 */
import type { Kysely } from 'kysely';
import {
  canonicalizeDoi,
  canonicalizeUri,
  dcIdentifierUri,
  pdfFingerprintUri,
  preferredAddress,
  rankDocumentUris,
  resolveLink,
  unproxyCandidates,
  type DocumentUri,
  type DocumentUriRelation,
} from '@anncur/model';
import type { components } from '@anncur/api-client';
import type { Database } from '../db/index.js';
import { isoDate } from '../annotations/serialize.js';

export type DocumentMetadata = components['schemas']['DocumentMetadata'];
export type DocumentJson = components['schemas']['Document'];

/**
 * Apply the normalization and guards of docs/document-identity.md to reported
 * links, and add the addresses that proxied ones stand for (ADR 0049).
 * `proxySuffixes` are the listed proxy hosts.
 */
export async function normalizeLinks(
  db: Kysely<Database>,
  metadata: DocumentMetadata,
  proxySuffixes: readonly string[] = [],
): Promise<DocumentUri[]> {
  const candidates: DocumentUri[] = [];
  const add = (uri: string, relation: DocumentUriRelation, normalized: string | null): void => {
    if (normalized) candidates.push({ uri, normalized, relation });
  };
  add(metadata.uri, 'self', canonicalizeUri(metadata.uri));
  for (const link of metadata.links) {
    switch (link.relation) {
      case 'self':
        add(link.uri, 'self', canonicalizeUri(link.uri));
        break;
      case 'canonical':
      case 'og_url':
      case 'shortlink':
      case 'pdf_url':
        add(link.uri, link.relation, resolveLink(link.uri, metadata.uri));
        break;
      case 'doi':
        add(link.uri, 'doi', canonicalizeDoi(link.uri));
        break;
      case 'dc_identifier':
        add(
          link.uri,
          'dc_identifier',
          link.uri.startsWith('urn:x-dc:') ? link.uri : dcIdentifierUri(link.uri),
        );
        break;
      case 'pdf_fingerprint':
        add(
          link.uri,
          'pdf_fingerprint',
          link.uri.startsWith('urn:x-pdf:') ? link.uri.toLowerCase() : pdfFingerprintUri(link.uri),
        );
        break;
      case 'alternate':
        // Reserved: feeds, AMP copies and translations are not the same document.
        break;
      case 'unproxied':
        // Derived here, never taken from a client: a page could name any address.
        break;
    }
  }
  candidates.push(...(await unproxiedLinks(db, metadata, proxySuffixes)));
  return rankDocumentUris(candidates);
}

const REWRITABLE: ReadonlySet<DocumentUriRelation> = new Set([
  'canonical',
  'og_url',
  'shortlink',
  'pdf_url',
]);

async function unproxiedLinks(
  db: Kysely<Database>,
  metadata: DocumentMetadata,
  suffixes: readonly string[],
): Promise<DocumentUri[]> {
  // Only links that pass the guards: one that is discarded identifies nothing, here either.
  const links = metadata.links
    .filter((l) => REWRITABLE.has(l.relation) && resolveLink(l.uri, metadata.uri) !== null)
    .map((l) => ({ relation: l.relation, url: new URL(l.uri.trim(), metadata.uri) }));
  const found: DocumentUri[] = [];
  const add = (uri: string | null, normalized: string | null): void => {
    if (uri && normalized) found.push({ uri, normalized, relation: 'unproxied' });
  };
  // The hosts the page says it is at, which also settle how a proxied host's hyphens read,
  // for the page's URL and for its links that the proxy rewrote alike.
  const evidence = {
    suffixes,
    hosts: links
      .filter((l) => l.relation === 'canonical' || l.relation === 'og_url')
      .map((l) => l.url.hostname),
  };
  const own = await likeliestAddress(db, unproxyCandidates(metadata.uri, evidence));
  add(own, own && canonicalizeUri(own));
  for (const link of links) {
    const address = await likeliestAddress(db, unproxyCandidates(link.url.href, evidence));
    add(address, address && resolveLink(address, metadata.uri));
  }
  return found;
}

/**
 * Of the addresses a proxied URL may stand for, the first on a host a page
 * has reported, else the first. Addresses derived here are no evidence: a
 * wrong guess would otherwise confirm itself. A proxied host does not say
 * which of its hyphens were dots (`www-thieme-connect-com`), and a host that
 * does not exist would be a dead link.
 */
export async function likeliestAddress(
  db: Kysely<Database>,
  candidates: readonly string[],
): Promise<string | null> {
  if (candidates.length > 1) {
    for (const address of candidates) {
      const prefix = `https://${new URL(address).host}/`;
      const known = await db
        .selectFrom('document_uris')
        .select('document_id')
        .where('uri_normalized', 'like', `${prefix.replace(/[\\%_]/g, '\\$&')}%`)
        .where('relation', '!=', 'unproxied')
        .limit(1)
        .executeTakeFirst();
      if (known) return address;
    }
  }
  return candidates[0] ?? null;
}

export interface RegisterResult {
  document: DocumentJson;
  created: boolean;
}

export interface WarnLogger {
  warn(obj: unknown, msg?: string): void;
}

export async function registerDocument(
  db: Kysely<Database>,
  metadata: DocumentMetadata,
  actorId: string,
  log: WarnLogger = console,
  proxySuffixes: readonly string[] = [],
): Promise<RegisterResult> {
  const uris = await normalizeLinks(db, metadata, proxySuffixes);
  return db.transaction().execute(async (trx) => {
    const { documentId, created } = await resolveDocumentForUris(
      trx,
      uris,
      metadata.title,
      actorId,
      log,
    );
    const document = await loadDocument(trx, documentId, proxySuffixes);
    if (!document) throw new Error('document vanished during registration');
    return { document, created };
  });
}

/**
 * The document a set of URIs identifies, created as needed (docs/document-identity.md, 5 and 6).
 *
 * URIs that already identify another document are left where they are: a
 * page's links are the page's own claim, and merging the documents they
 * name would let anyone fold two unrelated documents into one by serving a
 * page that links to both (security review, finding 2). The conflict is
 * recorded in the log for an operator to resolve by hand.
 */
export async function resolveDocumentForUris(
  trx: Kysely<Database>,
  uris: DocumentUri[],
  title: string | undefined,
  actorId: string | null,
  log: WarnLogger = console,
): Promise<{ documentId: string; created: boolean }> {
  if (uris.length === 0) throw new Error('no usable URI');
  const normalized = uris.map((u) => u.normalized);
  const matches = await trx
    .selectFrom('document_uris')
    .innerJoin('documents', 'documents.id', 'document_uris.document_id')
    .select(['documents.id', 'documents.created_at', 'document_uris.uri_normalized'])
    .where('uri_normalized', 'in', normalized)
    .orderBy('documents.created_at', 'asc')
    .orderBy('documents.id', 'asc')
    .execute();
  const documentIds = [...new Set(matches.map((m) => m.id))];

  let documentId: string;
  let created = false;
  if (documentIds.length === 0) {
    const doc = await trx
      .insertInto('documents')
      .values({ title: title ?? null })
      .returning('id')
      .executeTakeFirstOrThrow();
    documentId = doc.id;
    created = true;
  } else {
    // The page's own URI picks the document when it is known; else the oldest match.
    const self = uris.find((u) => u.relation === 'self');
    const ownMatch = self ? matches.find((m) => m.uri_normalized === self.normalized) : undefined;
    documentId = ownMatch?.id ?? (documentIds[0] as string);
    if (documentIds.length > 1) {
      log.warn(
        {
          chosen: documentId,
          others: documentIds.filter((id) => id !== documentId),
          claimant: self?.normalized,
          uris: normalized,
        },
        'a page links documents that are recorded as distinct; not merged',
      );
    }
    if (title) {
      await trx
        .updateTable('documents')
        .set({ title })
        .where('id', '=', documentId)
        .where('title', 'is', null)
        .execute();
    }
  }
  const self = uris[0]?.relation === 'self' ? uris[0].normalized : null;
  await trx
    .insertInto('document_uris')
    .values(
      uris.map((u) => ({
        document_id: documentId,
        uri: u.uri,
        uri_normalized: u.normalized,
        relation: u.relation,
        claimant_normalized: u.relation === 'self' ? null : self,
      })),
    )
    .onConflict((oc) => oc.column('uri_normalized').doNothing())
    .execute();
  await trx
    .updateTable('documents')
    .set({ updated_at: new Date() })
    .where('id', '=', documentId)
    .execute();
  return { documentId, created };
}

/** The document a target's source belongs to, created when the URI is new; undefined for URIs that identify no web resource. */
export async function documentForSource(
  trx: Kysely<Database>,
  source: string,
  actorId: string | null,
  proxySuffixes: readonly string[] = [],
): Promise<string | undefined> {
  const uris = await normalizeLinks(trx, { uri: source, links: [] }, proxySuffixes);
  if (uris.length === 0) return undefined;
  const { documentId } = await resolveDocumentForUris(trx, uris, undefined, actorId);
  return documentId;
}

export async function findDocumentIdByUri(
  db: Kysely<Database>,
  uri: string,
): Promise<string | undefined> {
  const normalized = canonicalizeUri(uri);
  if (!normalized) return undefined;
  const row = await db
    .selectFrom('document_uris')
    .select('document_id')
    .where('uri_normalized', '=', normalized)
    .executeTakeFirst();
  return row?.document_id;
}

export async function loadDocument(
  db: Kysely<Database>,
  id: string,
  proxySuffixes: readonly string[] = [],
): Promise<DocumentJson | undefined> {
  return (await loadDocuments(db, [id], proxySuffixes)).get(id);
}

/** The documents among `ids` that exist, by id. */
export async function loadDocuments(
  db: Kysely<Database>,
  ids: string[],
  proxySuffixes: readonly string[] = [],
): Promise<Map<string, DocumentJson>> {
  if (ids.length === 0) return new Map();
  const docs = await db
    .selectFrom('documents')
    .select(['id', 'title', 'created_at', 'updated_at'])
    .where('id', 'in', ids)
    .execute();
  const uris = await db
    .selectFrom('document_uris')
    .select(['document_id', 'uri', 'relation'])
    .where('document_id', 'in', ids)
    .orderBy('created_at', 'asc')
    .orderBy('uri_normalized', 'asc')
    .execute();
  return new Map(
    docs.map((doc) => {
      const links = uris
        .filter((u) => u.document_id === doc.id)
        .map((u) => ({ uri: u.uri, relation: u.relation }));
      const preferred = preferredAddress(links, proxySuffixes);
      return [
        doc.id,
        {
          id: doc.id,
          ...(doc.title !== null ? { title: doc.title } : {}),
          uris: links,
          ...(preferred !== undefined ? { preferred } : {}),
          created: isoDate(doc.created_at),
          modified: isoDate(doc.updated_at),
        },
      ];
    }),
  );
}
