# 0051. A suggestion batch may name batches it must not replace

**Status:** Accepted

**Date:** 2026-12-28

## Context

A batch with a `key` replaces the pending items of earlier batches with the same group, document, engine and key (ADR 0037). An engine may read two copies of one article, such as its saved page and its PMC text. Both lead to the same document, so the second batch would remove suggestions the group has not reviewed yet.

An engine cannot tell beforehand which document its batch will go to. The article's own URI decides when it is known, and only then the links it shares with others, such as a DOI. A supplement that names its article's DOI may be a document of its own. The list of batches does not say whether a URI is known.

The options considered:

- **Let `suggestions:write` look up documents.** An engine could then follow the server's rule itself. But a document's equivalent URIs, intranet addresses among them, would become readable by every engine's token, and the rule would exist twice.
- **Let the engine name the batches to keep, and have the server refuse.** Chosen.

## Decision

- `POST /x/suggestion-batches` takes an optional `keep`, a list of batch ids. When the batch's `key` would remove pending items of one of them, the answer is 409 and nothing is stored, the document included.
- A batch in `keep` that has no pending items, or belongs to another document, group, engine or key, makes no difference.

## Consequences

- The document is chosen in one place, in the same transaction as the check.
- The answer comes after the model has read the article. An engine that runs again should remember a refusal, as `apps/suggester` does in its state file.

## References

- ADR 0014, ADR 0037, ADR 0038
- `apps/api/openapi.yaml` (`createSuggestionBatch`), `apps/api/src/suggestions/store.ts`, `apps/suggester/src/cli.ts`
