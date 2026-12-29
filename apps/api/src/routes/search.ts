import type { AnchoringState } from '@anncur/model';
import type { FastifyRequest } from 'fastify';
import { annotationIri, toAnnotation } from '../annotations/serialize.js';
import { type Cursor, decodeCursor, encodeCursor } from '../annotations/cursor.js';
import type { ListOptions } from '../annotations/store.js';
import { findDocumentIdByUri, loadDocuments } from '../documents/service.js';
import { badRequest, forbidden } from '../problems.js';
import type { AppContext, Handlers } from './context.js';

interface SearchQuery {
  uri?: string;
  document?: string;
  text?: string;
  title?: string;
  motivation?: string;
  purpose?: string;
  profile?: string;
  creator?: string;
  state?: AnchoringState;
  parent?: string;
  principal?: string;
  tag?: string;
  tagIgnoreCase?: boolean;
  tagSubstring?: boolean;
  term?: string;
  deleted?: boolean;
  since?: string;
  until?: string;
  sort?: 'created' | 'modified';
  order?: 'asc' | 'desc';
  after?: string;
  limit: number;
  offset: number;
}

function cursorOf({ after, sort = 'created', order = 'desc' }: SearchQuery): Cursor | undefined {
  if (after === undefined) return undefined;
  const cursor = decodeCursor(after);
  if (cursor?.sort !== sort || cursor.order !== order) {
    throw badRequest('after must be the next of a search with the same sort and order');
  }
  return cursor;
}

export function searchHandlers(ctx: AppContext): Handlers {
  /** The store's options for a search request, or undefined when its `uri` names no document. */
  async function listOptions(request: FastifyRequest): Promise<ListOptions | undefined> {
    const q = request.query as SearchQuery;
    if (q.principal !== undefined && !request.caller.principalIds.includes(q.principal)) {
      throw forbidden('only your own principals may be searched by');
    }
    let documentId = q.document;
    if (documentId === undefined && q.uri !== undefined) {
      documentId = await findDocumentIdByUri(ctx.db, q.uri);
      if (documentId === undefined) return undefined;
    }
    return {
      documentId,
      text: q.text,
      title: q.title,
      motivation: q.motivation,
      purpose: q.purpose,
      profile: q.profile,
      creator: q.creator,
      state: q.state,
      parent: q.parent,
      principal: q.principal,
      tag: q.tag,
      tagIgnoreCase: q.tagIgnoreCase,
      tagSubstring: q.tagSubstring,
      term: q.term,
      deleted: q.deleted,
      since: q.since,
      until: q.until,
      sort: q.sort,
      order: q.order,
      after: cursorOf(q),
      limit: q.limit,
      offset: q.offset,
    };
  }

  return {
    async searchAnnotations(request) {
      // Taken first: whatever the search does not see is after it on the event stream (ADR 0053).
      const { position } = ctx.bridge;
      const at = position === undefined ? {} : { position: String(position) };
      const options = await listOptions(request);
      if (options === undefined) return { total: 0, items: [], ...at };
      const result = await ctx.store.list(request.caller, options);
      // Deleted annotations' evaluations are hidden with them (ADR 0050).
      const summaries = options.deleted
        ? new Map<string, never>()
        : await ctx.evaluations.summaries(
            result.items.map((r) => r.id),
            request.caller,
          );
      return {
        total: result.total,
        items: result.items.map((r) => toAnnotation(r, ctx.config.publicUrl)),
        ...(summaries.size > 0
          ? {
              evaluations: Object.fromEntries(
                [...summaries].map(([id, s]) => [annotationIri(ctx.config.publicUrl, id), s]),
              ),
            }
          : {}),
        ...(result.next ? { next: encodeCursor(result.next) } : {}),
        ...at,
      };
    },

    async searchDocuments(request) {
      const options = await listOptions(request);
      if (options === undefined) return { total: 0, items: [] };
      const groups = await ctx.store.groupByDocument(request.caller, options);
      const documents = await loadDocuments(
        ctx.db,
        groups.items.flatMap((g) => (g.documentId === null ? [] : [g.documentId])),
        ctx.config.proxySuffixes,
      );
      return {
        total: groups.total,
        items: groups.items.map((g) => {
          const document = g.documentId === null ? undefined : documents.get(g.documentId);
          return {
            ...(document ? { document } : {}),
            count: g.count,
            latest: g.latest.toISOString(),
          };
        }),
      };
    },
  };
}
