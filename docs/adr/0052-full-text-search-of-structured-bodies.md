# 0052. Full-text search covers every string inside a structured body

**Status:** Accepted

**Date:** 2026-12-28

## Context

The `text` filter of `GET /x/search` matches textual bodies and quoted text through generated `tsvector` columns (ADR 0004). Most of what curators now write is in structured bodies (ADR 0016, ADR 0035): variant names, phenotype labels, family history and disease assertions. None of it was searchable as text. The `term` filter finds a body by an exact ontology id and nothing else.

Options considered for what to index:

- **Fields that a profile's schema marks as text.** Precise, but the server would compute the text in application code on every write, a schema change would mean re-indexing, and profiles that an administrator registers would be unsearchable until marked.
- **Every string in the value, by a generated column.** Needs no knowledge of the profile and indexes existing rows when the migration runs. It also indexes strings that are not prose: identifiers, enumerated values and links.

## Decision

- `bodies.text_search` covers a `StructuredBody` as well: the words of every string in its `value`, at any depth, with the same `english` configuration as textual bodies. The `text` filter and its query are unchanged.
- A string that is nothing but an `http(s)` IRI is left out. Facts link to their individuals by annotation IRI, and indexing those would make every fact match the server's host name.
- Numbers, booleans and property names are not indexed. Identifiers held as strings (`HP:0001250`, `CA123456`) are, so they can be searched for as text.
- The text of one body is cut at 100 000 characters, the length the API allows a textual body, so that a large value cannot exceed the size limit of a `tsvector` and fail the write.
- The SQL function `structured_body_text(jsonb)` gathers the strings. It is immutable, as a generated column requires: changing what is indexed means a migration that replaces the function and rebuilds the column.

## Consequences

- Searching for a phenotype label, a variant name, a gene symbol or an id finds the facts that hold them, for built-in and registered profiles alike.
- Enumerated values are indexed too, so a word such as `stated` matches every variant whose `idSource` says so. Results are not ranked, so this adds matches but does not reorder them.
- A JSON `TextualBody` that a profile validates is still indexed as its raw text, property names included.
- The strings of a value are joined in the order `jsonb` stores them, so a quoted phrase can match across the end of one field and the start of the next.
- The migration rewrites the `bodies` table and rebuilds its text index, under a lock, once.
- Variant nomenclature is tokenized by the `english` parser (`c.215C>G` becomes `c.215c` and `g`). Queries are tokenized the same way, so exact names match, but partial ones (`215C`) do not.

## References

- ADR 0004, ADR 0016, ADR 0035
- `apps/api/migrations/0026_structured_body_search.sql`, `apps/api/src/annotations/store.ts`
- `docs/body-profiles.md`, section 4; `docs/performance.md`, section 5.1
