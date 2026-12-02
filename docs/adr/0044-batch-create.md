# 0044. Annotations can be created in batches of up to 100, all or none

**Status:** Proposed

**Date:** 2026-12-01

## Context

Migrations, such as copying annotations from Hypothesis, and scripts post many annotations at once. One request per annotation is slow over a network and leaves a half-finished import when a request fails partway. The other bulk operations (ADR 0042, ADR 0043) skip what they can't do and report it. For a create there is nothing to skip: an annotation that fails validation should be fixed and sent again.

## Decision

- `POST /x/annotations/bulk-create` takes `{annotations: [...]}`, 1 to 100 annotations in the same form as `createAnnotation`. Each is parsed and validated, including its bodies' profiles, as a single create would be.
- The batch is created in one transaction, all or none. A problem in any annotation refuses the whole batch, and its error paths start with `/annotations/{index}`.
- The response, `201`, lists the new annotations' ids in the order they were sent. Each gets the creator's four permissions and one `created` event, as for a single create.
- A batch can't share its annotations or reply to annotations in the same batch. Sharing is a following `bulk-acl` request with the returned ids, and a reply's parent must already exist.
- The cap is 100, so a batch of typical annotations fits the server's 1 MiB request limit. A larger body is refused with 413.
- The token scope `annotations:write` includes it.

## Consequences

- An import of N annotations takes N/100 requests, and each one either fully lands or can be retried as it was.
- A batch that is rejected says which annotation to fix, but none of the others are created.
- Threads must be imported a level at a time, parents before replies.

## References

- ADR 0038, ADR 0042, ADR 0043
- `apps/api/openapi.yaml` (`bulkCreateAnnotations`), `apps/api/src/routes/bulk.ts`
