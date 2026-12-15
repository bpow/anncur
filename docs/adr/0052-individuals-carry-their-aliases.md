# 0052. Individuals carry the other names the article uses for them, and fact kinds see which ones a chunk mentions

**Status:** Proposed

**Date:** 2026-12-14, revised 2026-12-15

## Context

An article names one individual in many ways: "Patient 3" in the case report, "II-3" in the pedigree, "the proband" in the discussion, "P3" in a figure legend, "#3" in the first cell of a table row. An `individual/1` annotation records one of them, `case`, and is anchored where the article first describes the individual (ADR 0035).

The suggestion pipeline reads one kind at a time, chunk by chunk. Fact kinds tie each passage to an individual by label, and since ADR 0048 they see each label with the passage where it was found. Every request for every fact kind and every chunk therefore repeats the same work: deciding that the "II-3" in front of it is the "Patient 3" in the list. Scoring local models against curators' notes on 25 articles showed where this goes wrong:

- **Linking needs a reasoning model.** With thinking turned off, qwen4-35b-a3b found the individuals of case reports about as well as with it, but returned no individuals at all for cohort articles whose patients are listed in tables. Every request is slower with thinking on, and some reasoning models loop at temperature 0.
- **Labels drift.** A fact kind names an individual by a label it was not given, which is dropped (ADR 0054 asks for a repair), or ties a passage to the wrong person.
- **Curators cannot check a linking they cannot see.** A fact's link to an individual is visible, but not why the passage was taken to be about them.

The options considered:

- **Aliases kept inside the pipeline.** The individual step lists each individual's names, and later requests use them; nothing is stored. Cheapest, but a curator sees none of it, and a wrong alias quietly mislinks facts.
- **Aliases stored on the individual, highlighted wherever they occur.** A curator sees every passage the pipeline took to be about an individual and corrects the names, not each mention.
- **A mention annotation for every occurrence.** Each is anchored and can be accepted or rejected on its own, but an individual named fifty times becomes fifty annotations to review.
- **More than one target on the individual annotation.** The Web Annotation model allows it, but Anncur anchors, stores and searches one target per annotation, and every client would change.
- **A dossier for each individual.** Every passage mentioning them is collected, and each fact kind is asked about one individual at a time. Linking is exact by construction, but requests multiply by the number of individuals. It remains open if the lighter hand-off below falls short.

## Decision

- **`individual/1` gains an optional `aliases` field**: the other names the article uses for that individual, each as written. It is optional, so every stored body still validates and the profile stays at version 1 (as for `idSource`, ADR 0039). `case` stays the label shown, and the annotation stays anchored where the article first describes the individual (ADR 0035).
- **An alias names one individual in the document.**
  - It must occur in the document text, matched the way quotes are (ADR 0032).
  - It must name no other individual: an alias claimed by two individuals, or equal to another's `case`, is dropped from both. "The proband" is an alias only in an article with one proband.
  - It must be distinctive: bare numbers and very short strings are not kept, since "3" or "P" would match everywhere.
  - It must not be a variant ("c.923-2A>T"), which models sometimes give as a name.

  A table of patients often identifies each row in its first cell ("1/M" for patient 1, male). That key names the individual, since the row is them, and is kept as an alias when it is distinctive. Its highlight then marks the row.

  These checks run in code after the model answers, and what they drop is reported with the suggestion's other rejections.
- **The individual kind is where the judgment goes.** It decides who counts, who carries the variant, who is a previously published case and who is the same person, and it names their aliases. It reads chunks in order, as in ADR 0048, and a later chunk may add aliases to an individual already listed. It is the step worth a reasoning model.
- **Fact kinds see every individual, marked when the chunk mentions them.** An individual is mentioned in a chunk when its `case` or one of its aliases occurs there, and each is listed with all its names:

  ```
  - label: "Patient 3" (named in this part)
    also called: "II-3", "the proband"
    found at: "…"
  ```

  Tying a passage to an individual becomes mostly a matter of matching names, which a model without reasoning may manage. The suggester can turn thinking off for fact kinds alone.

  The first version listed only the individuals a chunk mentions, and all of them when it mentioned none. Scoring showed why that fails: a table of patients often identifies its rows by number alone ("1/M"), so the chunk holding it mentions almost no one by name. In one article the chunk with a 21-patient table named only the patient a footnote mentioned, and the phenotypes of the other 20 could be tied to no one. Leaving individuals out costs more than the longer requests listing them all.
- **The sidebar highlights every occurrence of an individual's names**, in a style apart from the annotation's own anchor, when the individual is selected or being reviewed. A curator who sees a wrong highlight removes that alias, or adds a missed one, in the individual's form. Highlights are found in the page's text when shown and are not stored, so they follow the current aliases.
- The prompt version changes (ADR 0034).

## Consequences

- Curators can review the linking itself, not only its results: the highlights show which passages the pipeline took to be about whom. Edited aliases also make a later suggestion run on the same document link better.
- The individual step is slower and asks more of the model. It is one kind per article, against five fact kinds that may then run faster.
- Fact requests stay as long as before on articles with many individuals, since every chunk lists them all.
- Aliases can still be wrong in ways the checks cannot catch: a name that occurs once for this individual and once, unnamed, for another. The highlights are how a curator finds those.
- Names an article uses for several people in turn, such as "the patient" in a series of case reports, cannot be aliases. Facts in those passages still depend on the model reading the context.
- The guest needs to find every occurrence of a string in the text model, not only anchor selectors. Clients that ignore `aliases` lose nothing.
- Curators' notes give individuals but not aliases, so the evaluation scores the effect on linking (variants and phenotypes found for matched individuals), not the aliases themselves, until some articles' aliases are annotated by hand.

## References

- [ADR 0035](0035-case-facts-link-to-an-individual.md) (facts link to an individual)
- [ADR 0048](0048-later-chunks-know-earlier-individuals.md) (later chunks know earlier individuals)
- [ADR 0054](0054-ask-the-model-to-repair-its-answer.md) (repairing a malformed answer)
- [ADR 0032](0032-suggestions-from-a-configured-endpoint.md) (quotes matched in the text)
- [ADR 0034](0034-provenance-of-suggested-bodies.md) (prompt version in the body's creator)
- [ADR 0039](0039-variant-lookup-through-the-api.md) (an optional field added to a version-1 profile)
- [docs/body-profiles.md](../body-profiles.md), section 6
- Scoring of local models against curators' notes, `.anncur-drafts/eval/` (not in the repository)
