# 0054. A malformed answer is sent back to the model to repair, instead of asking again

**Status:** Proposed

**Date:** 2026-12-12

## Context

When a chunk's answer is not JSON of the expected form, the pipeline sends the same request once more and, if that fails too, sets the chunk aside. Suggestions whose value fails the profile's schema are set aside one by one. Both matter more since an endpoint may leave the schema to the prompt (`structuredOutput: false`), which reasoning models need.

- **Asking again rarely helps.** Requests run at temperature 0, so the second answer is usually the first one again. Of 43 answers from a local model that were not JSON, mending the text (ADR 0048's evaluation; `mendJson`) recovered 12; the rest had a missing comma, an unquoted name or prose before the JSON. A model told what is wrong can fix these; one asked the same question cannot.
- **A value that fails the schema is often one field off**, such as a string where the schema wants a list, or a value outside an enumeration. Setting it aside loses the rest of what it found.

## Decision

- **An answer that does not parse gets one repair turn.** The pipeline sends the original messages, the model's answer, and a message naming what is wrong (the parser's error, or that the `suggestions` list is missing) and asking for the corrected JSON only. The identical second request is dropped.
- **Suggestions whose value fails the schema get one repair turn per chunk.** The message lists each failing suggestion with its quote, its value and the validation errors, and asks for corrected suggestions for those only. The answer goes through the same anchoring and validation; what still fails is set aside.
- A repair turn is not repaired again, and an answer that runs to the cap or times out is still set aside without one.
- The prompt version changes, since repaired bodies come from new wording (ADR 0034).

## Consequences

- A chunk with a malformed answer costs a second request with the first answer in it, about as long as the identical retry it replaces. A chunk with invalid values costs one more request than before.
- A repair of invalid values keeps only suggestions whose quote was one it asked about, so the turn cannot add findings that the chunk's reading did not.
- Validation errors name paths in the value after terms are resolved and labels turned into links, which the model never sees. A label that names no listed individual is dropped before validation, which then reports the field as missing; the repair message instead names the label and lists the ones that exist, since a model shown its own value with the field present takes the error for a mistake. Errors a resolver causes are not the model's to fix, and a repair turn about them is wasted.

## References

- [ADR 0034](0034-provenance-of-suggested-bodies.md) (prompt version in the body's creator)
- [ADR 0048](0048-later-chunks-know-earlier-individuals.md) (chunks read in order; the evaluation against curators' notes)
- [docs/extraction-plan.md](../extraction-plan.md), section 3
