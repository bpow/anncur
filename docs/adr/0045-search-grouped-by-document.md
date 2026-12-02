# 0045. Search results grouped by document

**Status:** Accepted

**Date:** 2026-12-02

## Context

The management site's annotation search lists matching annotations 20 at a time. Curators usually work one article at a time, and a search that matches hundreds of annotations across a few articles takes many pages to read. They want the results grouped by document: one line per document with how many annotations match there, opened when wanted.

Grouping the current page on the client gives wrong counts, since a document's annotations are spread across pages. The counts have to come from the server, over the whole filtered set.

## Decision

- **`GET /x/search/documents`** takes the same filters as `GET /x/search` and returns one item per document that has matching annotations: `{document?, count, latest}`, paged with `limit` and `offset`, and `total`, the number of documents.
  - `count` is the number of matching annotations on that document the caller may read. The filters, the ACL and `deleted` apply as in `GET /x/search`, through the same query.
  - Annotations with no document form one item without `document`.
  - `sort` and `order` order the documents by their latest matching annotation, by creation or modification time, which is `latest`. Ties are broken by document id.
- It needs a token, as `GET /x/documents/{id}` does: a document lists its equivalent URIs, which are not public. Its token scope is `annotations:read`.
- A group's annotations are fetched with `GET /x/search` and `document=<id>`, which already exists.
- The search filters are declared once in the OpenAPI document as shared parameters, so the two operations can't drift apart.
- The management site groups by document by default, with an option to list annotations instead.

## Consequences

- The grouped view costs one query of about the same cost as a search: the filtered set is computed once, as for a listing (docs/performance.md, 5.2), then grouped. Opening a document is a search narrowed to it.
- Annotations without a document can't be opened as a group, since search has no filter for them.
- Selecting all of a document's matching annotations for bulk actions still means opening it and selecting them page by page.

## References

- ADR 0006, ADR 0042, ADR 0043
- `apps/api/src/routes/search.ts`, `apps/web/app/pages/browse/index.vue`
