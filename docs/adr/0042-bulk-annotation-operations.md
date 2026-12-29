# 0042. Bulk delete, restore and ACL changes act on a list of annotation ids

**Status:** Accepted

**Date:** 2026-12-01

## Context

Curators need to act on many annotations at once: delete a set (and undo the deletion), share a set with a group, or move a set from one group to another. Doing it one annotation at a time is slow, and each request is a separate chance to stop halfway.

Annotations have no group column. A group's access to an annotation is a set of ACL rows (ADR 0006), so "moving" annotations from group A to group B means revoking A's rows and granting B's. Whether a move also removes A's access, or only adds B's, depends on what the curator wants.

The options considered for choosing the annotations:

- **A search filter**, with a dry run that reports the count first. This is convenient for "everything of group A on this document", but the set can change between the dry run and the real run, and the request does not say which annotations it touched.
- **A list of ids**, which the client gets from `/x/search`. The client pages through the results to cover a large selection, but each request says exactly what it acts on.

## Decision

- Three operations, each taking up to 500 distinct annotation ids:
  - `POST /x/annotations/bulk-delete` soft-deletes annotations the caller may `delete`.
  - `POST /x/annotations/bulk-restore` clears the deletion of annotations the caller may `delete`.
  - `POST /x/annotations/bulk-acl` revokes, then grants, permissions on annotations the caller may `share`. A revoke without a permission removes all of that principal's permissions. The creator's permissions are kept, and only `read` may go to `public` or `authenticated`, as for single annotations.
- Each annotation is checked against its own ACL in SQL. Annotations the caller cannot act on are skipped and reported with a reason, not treated as a failure of the whole request. An annotation the caller cannot read is reported as `not-found`, so the response does not reveal that it exists.
- Each request runs in one transaction and writes one `annotation_events` row per annotation changed, so the event stream and its replay need no change. A restore is reported as `updated`.
- Deleting an annotation does not delete its replies, as for a single delete.
- Bulk operations carry no If-Match. Delete and restore bump each annotation's version, so a client holding an older copy gets 412 on its next write. ACL changes don't, as for a single annotation: a write ignores `permissions` and `public`, so writing over the earlier copy undoes nothing, though that copy shows them as they were. An annotation whose ACL a request leaves as it was is skipped as `unchanged` (ADR 0043), with no event.
- Search gains two filters that bulk work needs:
  - `principal` limits results to annotations that principal may read. It is accepted only for one of the caller's own principals (themselves, their groups, `authenticated`, `public`), because otherwise anyone who can read an annotation could learn its ACL, which `getAcl` reserves for holders of `share`.
  - `deleted=true` returns deleted annotations instead of live ones, limited to those the caller may `delete` (and so restore).
- The token scope `annotations:write` (ADR 0038) includes the three operations.

## Consequences

- A move, a share and a revocation are all the same request with different lists, so there is one code path to test.
- Selections larger than 500 take several requests, and are not atomic across them.
- A bulk request may write hundreds of events at once; a subscriber's stream receives them one by one.
- A subscriber who loses `read` through a bulk revoke does not receive the event, as for a single revoke, and keeps a stale copy until it reloads.

## References

- ADR 0006, ADR 0038
- `apps/api/openapi.yaml` (`bulkDeleteAnnotations`, `bulkRestoreAnnotations`, `bulkUpdateAcl`), `apps/api/src/routes/bulk.ts`
