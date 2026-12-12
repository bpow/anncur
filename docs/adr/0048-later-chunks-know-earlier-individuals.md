# 0048. Later chunks are told which individuals earlier chunks found, with where each was described

**Status:** Proposed

**Date:** 2026-12-10

## Context

The pipeline reads a document one chunk at a time (extraction plan, section 3), and each request knows only its own chunk. Two things follow when an article spans several chunks:

- **One individual is suggested several times.** The individual kind runs over every chunk on its own, and an article names the same patient in its case report, a table and its discussion. The only de-duplication drops a suggestion whose value and range are both equal, which happens only in the overlap between chunks. Scored against curators' notes on 25 PubMed Central articles, local models suggested two to three times as many individuals as there were (precision 0.34–0.41), mostly the same people under other labels.
- **Facts cannot be tied to an individual the chunk does not introduce.** Fact kinds name individuals by label (ADR 0035), and the labels reach the model only as an `enum` in the schema. A chunk that says "the proband" or "the 12-year-old boy" gives the model nothing to match against "Patient 3".

The options considered:

- **Larger chunks only.** Fewer chunks mean fewer repeats, and local models now have long contexts. But chunk size is bounded by the model behind the endpoint, which is the deployment's choice, and long articles still split.
- **Merge repeats after extraction**, by comparing labels or values. Labels are what differ between repeats ("Patient 3", "the proband"), so a merge would have to guess, and a wrong merge loses an individual.
- **Tell each later chunk what the earlier ones found.** The model sees each earlier individual with the passage that first described it, and can recognize it in a later passage.

## Decision

- **A kind that others link to reads its chunks in order.** Each request lists the items earlier chunks found, each with the quote it was found at, and asks for new items only: one already listed is not suggested again, even under another name or with more detail. Kinds that nothing links to still read chunks in parallel.
- **Fact kinds see each linked individual with where it was described.** Besides the labels in the schema, the request lists each individual's label with its quote, so the model can tie a later passage to it. The label is quoted and the passage is on a line of its own: a label can be a sentence itself, and listed as `label, found at: "…"` a model copied the whole line as the name, which then named no one.
- **Chunk size stays the caller's choice.** The default is unchanged; the bulk suggester takes `--chunk-chars`.
- The prompt version changes, so bodies record the wording that made them (ADR 0034).

## Consequences

- The individual kind is slower on a long article, because its chunks no longer run in parallel. Fact kinds, which are most of the requests, are not.
- Each later request is longer by the list of earlier items. A quote is cut to a few hundred characters, so the list stays small next to a chunk.
- A model can still miss that a passage repeats a listed individual, and an individual the first chunk misnamed carries that name forward. Scoring against curators' notes is how we see whether it helps.
- The sidebar gets the same behavior, since it runs the same pipeline.

## References

- [docs/extraction-plan.md](../extraction-plan.md), section 3 (chunking)
- [ADR 0035](0035-case-facts-link-to-an-individual.md) (facts link to an individual)
- [ADR 0034](0034-provenance-of-suggested-bodies.md) (prompt version in the body's creator)
- Scoring of local models against curators' notes, `.anncur-drafts/eval/` (not in the repository)
