# 0050. Readers evaluate an annotation with an agree or disagree verdict, stored outside the annotation tables

**Status:** Proposed

**Date:** 2026-12-14

## Context

People who read an annotation have no way to say whether they think it is right, short of writing a reply. We want a light signal: agree or disagree, with an optional comment, shown on the annotation as counts and names. It is deliberately general. ClinGen may later build a formal review step on it, but none is defined yet, and this decision does not anticipate one.

What the signal must do:

- Anyone who can read an annotation sees its evaluations and who made them.
- Anyone who can read it, directly or through a group, may evaluate it.
- An evaluation made before the annotation was edited is shown as stale.
- A person may change their verdict.

The options considered for where evaluations live:

- **Ordinary annotations with motivation `assessing` that target the evaluated annotation.** This is standard Web Annotation, needs no new resource, and gives threading for free. But an annotation's visibility is its own ACL rows, and ADR 0006 has no inherited permissions: each evaluation's rows would have to be rewritten whenever the evaluated annotation is shared or unshared, or evaluations would be seen by a different set of people than the annotation. One per person would need an index or check that knows about motivations. And every reader of annotations (search, grouped search, computed summaries, export, the sidebar's threads) would have to learn to skip or count them, which is the cost ADR 0037 declined for suggestions.
- **A separate table whose visibility is derived from the evaluated annotation.** Chosen.
- **A verdict in a separate table, with the comment as an ordinary reply.** This gives a disagreement a thread. But the reply has its own ACL, so the comment and the verdict can be visible to different people. Nothing asks for threading yet.

Performance did not decide this. Counting evaluations stored as annotations is an indexed aggregate over `parent_id`, and would have been fast enough.

## Decision

- **An evaluation** belongs to one annotation and one user. It has a verdict, `agree` or `disagree`, an optional comment of plain text, the annotation's `version` at the time it was made, and the times it was made and last changed. There is at most one per annotation and user.
- **It covers the whole annotation**, not one body or field.
- **Access follows `read` on the annotation**, checked in SQL against the caller's principals, as for every read path (ADR 0006).
  - Whoever can read the annotation can list its evaluations, with each evaluator's identity.
  - A signed-in user who can read the annotation can evaluate it. A request without a token reads evaluations of what `public` can read, and cannot make one.
  - The annotation's creator cannot evaluate it. A verdict by someone an annotation is later transferred to (ADR 0043) stays stored and is not reported or counted while they are its creator.
  - A person changes or withdraws only their own evaluation.
  - A request made with an access token (ADR 0038) cannot evaluate, because no scope names the operation. `annotations:read` covers reading evaluations.
- **Changing a verdict replaces the evaluation.** The earlier verdict and comment are not kept. The replacement records the annotation's current version.
- **A comment is allowed with either verdict** and is never required.
- **Staleness is computed, not stored.** An evaluation is stale when its recorded version is lower than the annotation's. Editing an annotation writes nothing to its evaluations. A transfer (ADR 0043) moves the version on without changing the content, so it moves the recorded version of each of the annotation's evaluations on by as much: what was current stays current, and what was stale stays stale.
- **Evaluations do not change the annotation.** Its `version`, `ETag` and `modified` stay as they are, and evaluations are not part of its JSON-LD.
- **The API** (`apps/api/openapi.yaml`):
  - `GET /x/annotations/{id}/evaluations` lists them.
  - `PUT /x/annotations/{id}/evaluations/mine` makes or replaces the caller's, and `DELETE` withdraws it. The `PUT` may carry the annotation's `modified` as the caller saw it, and is refused with 409 if the annotation has changed since, so a verdict is not recorded against a version its evaluator never saw. The clients always send it.
  - `/x/search` reports, beside each annotation and not inside it, the counts of current and stale evaluations by verdict, and the caller's own evaluation, for each annotation that has any. `GET /annotations/{id}` stays plain Web Annotation Protocol and reports none.
- **Deleting an annotation** hides its evaluations with it, and restoring it brings them back, stale, since deleting and restoring each move the version on. They are removed when the annotation's row is.
- **The event stream** reports an evaluation being made, changed or withdrawn as an event on its annotation, of a new kind, `annotation.evaluated`, to those who can read the annotation. It carries the counts as the subscriber would read them. An `annotation.updated` event carries them too, since an edit, a restore, new sharing or a transfer changes what the subscriber should see.
- **The sidebar** shows thumbs-up and thumbs-down on each annotation card with their counts, offers a comment field after thumbs-down, and lists who said what. Stale evaluations are counted and listed separately, as agreeing or disagreeing with an earlier version.

## Consequences

- Who sees and who may make evaluations changes with the annotation's sharing, with nothing to keep in step.
- No existing reader of annotations changes. Search, summaries and export do not see evaluations unless they ask for them.
- Evaluations are an Anncur extension. A client that speaks only the Web Annotation Protocol does not see them. An export could later write them as `assessing` annotations, which the shape maps onto directly.
- The version increments on every update, so any edit makes earlier evaluations stale: fixing a typo or adding a tag as much as changing a variant. A transfer is the exception, since it changes whose the annotation is and not what it says. An evaluator renews theirs by submitting it again. If that proves too coarse, staleness needs a notion of which edits matter, and that is a new decision.
- Sharing changes do not increment the version, so they never make an evaluation stale.
- A person who loses `read` on an annotation keeps their evaluation, which those who can still read it go on seeing, and can no longer change or withdraw it.
- There is no history of verdicts. Who changed their mind, and when, is not recorded beyond the time of the last change.
- A comment is a note, not a thread. Discussion of a disagreement still happens in replies, and nothing links the two. If that is wanted, an evaluation can gain a link to a reply.
- Nothing is gated on evaluations. A review step that requires agreement would be layered on this table, or kept in its own, by a later ADR.
- Filtering search by evaluation ("has disagreements", "not yet evaluated by me") is not part of this decision. The table supports it when it is asked for.
- Every read of evaluations is a new read path, so the ACL test suite must cover the list, the counts in search and the event.

## References

- ADR 0006, ADR 0015, ADR 0037, ADR 0038, ADR 0043
- `apps/api/openapi.yaml` (`listEvaluations`, `putEvaluation`, `deleteEvaluation`), `apps/api/src/evaluations/store.ts`
- [Web Annotation Vocabulary: motivations](https://www.w3.org/TR/annotation-vocab/#motivation), for `assessing`
