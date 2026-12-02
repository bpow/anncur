# 0043. Bulk term replacement, tags, ownership transfer and export

**Status:** Accepted

**Date:** 2026-12-01

## Context

ADR 0042 added bulk delete, restore and ACL changes over a list of up to 500 annotation ids, checked per annotation. Curators need four more operations over the same kind of selection:

- **Replacing an ontology term.** When an HPO term is made obsolete or merged, annotations that used it should name its replacement. Stored labels are snapshots (ADR 0031), so the label has to change along with the id. The importer drops deprecated terms without keeping their `replaced_by`, so the server can't yet suggest a replacement itself.
- **Adding and removing tags**, for triage ("needs review", "batch 3").
- **Transferring ownership** when a curator leaves. The creator's four permissions can't be revoked (ADR 0006), so nobody else can take control of their annotations.
- **Exporting** a selection, as W3C annotations for tools and as a table for curators.

## Decision

All four take `ids` as in ADR 0042 and report `done` and `skipped`. A new skip reason, `unchanged`, marks an annotation the operation would leave as it is. Each changed annotation gets its version bumped and one `updated` event.

- **`POST /x/annotations/bulk-replace-term`** takes `{ids, from, to: {id, label?}}` and needs `update` on each annotation.
  - In every structured body's value, an object whose only properties are `id` and `label` and whose `id` is `from` becomes `{id: to.id, label}`. This is the shape of a term picked from an ontology (ADR 0031).
  - The label is `to.label`, or else the loaded ontology's label for `to.id`. If the term isn't loaded and no label is given, the request is refused.
  - `from` and `to.id` must share a CURIE prefix, so a replacement stays within one ontology and keeps the profile's id pattern.
  - A replaced term is dropped from an array that already names its replacement, since profiles declare term lists `uniqueItems`. The term already there keeps its label. Arrays the replacement doesn't touch are left as they are.
  - Changed bodies are validated against their profiles, as on any write.
- **`POST /x/annotations/bulk-tags`** takes `{ids, add?, remove?}` and needs `update`.
  - Each tag is a `TextualBody` with purpose `tagging`, as the sidebar writes them.
  - Adding a tag the annotation already has, or removing one it lacks, changes nothing.
- **`POST /x/annotations/bulk-transfer`** takes `{ids, to}` and is for administrators only.
  - It sets the annotations' creator to the user `to`, who gets the creator's four permissions. Its `updated` event records the previous and the new creator, in `annotation_events` columns that other events leave empty.
  - The previous creator's permissions are removed. Their ACL rows can't be told apart from grants made to them separately, so all of that principal's rows go.
  - It acts on annotations whatever their ACL, including deleted ones, so that a departing curator's work can be handed over whole. This is the first operation that lets an administrator change annotations they can't read. The event records which administrator made the change. Access tokens never act as administrators (ADR 0038), so a token can't make this request.
- **`POST /x/annotations/export`** takes `{ids, format}` and needs `read`.
  - Annotations the caller can't read, and deleted ones, are left out silently, as in search.
  - `jsonld` returns an `AnnotationCollection` whose first page holds every annotation, as served elsewhere.
  - `tsv` returns one row per structured body: the annotation's id, document, quote, creator, dates, motivation, tags and comment, then the body's profile and its fields as columns, in the order they first appear. Annotations without structured bodies get one row. A list of terms is written as `HP:0000001 label; …`, and any other object as JSON.
  - The flattening lives in `@anncur/model`, so other tools write the same table.
  - A POST is used, though nothing changes, because 500 ids don't fit in a URL. The `annotations:read` token scope includes it.
- **Search** gains `tag` (annotations with that tag) and `term` (annotations whose structured bodies name that term id), so that a selection can be built from them.
- The token scope `annotations:write` includes replacing terms and changing tags.

## Consequences

- An obsolete term can be fixed everywhere a curator can see it in one step: search by `term`, select all, replace.
- Term replacement relies on the `{id, label}` shape and not on the profile's `ontology` keyword. A profile that used that shape for something other than a term would be changed too. The built-in profiles don't.
- After a transfer, the annotation shows the new creator. The previous author is recorded only in the transfer's event, not on the annotation. The event stream doesn't carry it; it is there for audit.
- Export is limited to 500 annotations per request, like the other operations.
- Keeping `replaced_by` at import time, and listing stored term ids missing from the loaded release, would let the server suggest replacements itself. That's a separate change.

## References

- ADR 0006, ADR 0031, ADR 0038, ADR 0042
- `apps/api/src/routes/bulk.ts`, `packages/model/src/export/`
