# Body profiles

How structured annotation bodies are described and validated. Implemented in `packages/model/src/profiles/`, stored in the `body_profiles` table, and exposed through the `/x/profiles` endpoints ([ADR 0016](adr/0016-structured-bodies.md)).

## 1. Structured bodies

The W3C model allows a body to be any resource. For data our tools produce and consume, this platform defines one embedded body type:

```json
{
  "type": "StructuredBody",
  "profile": "https://anncur.example/profiles/evidence-excerpt/1",
  "purpose": "classifying",
  "value": { "kind": "case", "identifiers": ["PMID:12345"] }
}
```

- `profile` is the IRI of a registered profile, which binds a JSON Schema to the body's `value`.
- `value` is any JSON value that the profile's schema accepts.
- `purpose`, `id`, `creator`, `created` and `modified` work as on `TextualBody`.

`StructuredBody` and `profile` are terms in the platform's JSON-LD extension context (`EXTENSION_CONTEXT` in the model package). Clients that do not know the extension see a body with an unknown type and a JSON value, which the W3C model permits.

A `TextualBody` with `format: "application/json"` is still accepted. If its `purpose` is one a profile is registered for, its `value` is parsed and validated against that profile; otherwise it is stored as opaque text.

## 2. Profiles

A profile is:

| Field         | Meaning                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| `iri`         | Identifies the profile. By convention it ends in a version number (`.../evidence-excerpt/1`); a breaking schema change is a new profile, not an edit. |
| `title`, `description` | For listings and editors                                                                         |
| `schema`      | JSON Schema 2020-12 for `value`. Compiled by the same Ajv instance that validates requests (ADR 0003).   |
| `defaultPurpose` | Optional purpose that clients give a new body of this profile. Several profiles may share one.  |
| `purposes`    | Optional purposes that select this profile for JSON textual bodies that name no profile. Each purpose selects at most one profile, and only built-in profiles can set them ([ADR 0030](adr/0030-default-purpose.md)). |

Two sources feed the registry:

- **Built-in profiles** in `packages/model/src/profiles/builtin.ts`, compiled into every deployment and upserted into `body_profiles` with `builtin = true` at server start. They cannot be edited or deleted through the API.
- **Registered profiles** created by an administrator through `PUT /x/profiles/{iri}`, stored in `body_profiles`.

`GET /x/profiles` lists both so that the sidebar can build editors from the schemas, and so that any client can see what a server accepts.

## 3. Validation

On every create or replace of an annotation, the server validates each body:

1. A `StructuredBody` is validated against the profile named by `profile`. An unregistered or disabled profile is rejected with 422 and a problem detail naming the profile: unknown data is not stored silently.
2. A JSON `TextualBody` whose purpose maps to a profile is parsed and validated the same way; invalid JSON is rejected.
3. Every other body is accepted unchanged.

Errors are returned in the `errors` array of the problem detail with Ajv-style `instancePath` values rooted at the body (`/value/kind`), so editors can point at the offending field.

The sidebar runs the same registry client-side, with the schemas it fetched from `/x/profiles`, so users see errors before submitting.

## 4. Querying

`bodies.profile` is a generated column from `body->>'profile'`, indexed, so `GET /x/search?profile=` is an index lookup. Fields inside `value` can be queried through the GIN index on `bodies.body` with containment (`body @> '{"value": {"kind": "case"}}'`); exposing field queries through the API is deferred until a profile needs it.

The `text` filter of `GET /x/search` finds the words of every string inside `value`, whatever the profile: labels, free text and identifiers such as `HP:0001250` alike. Strings that are only an `http(s)` IRI, such as a fact's `individuals`, are left out, and so are numbers and property names ([ADR 0055](adr/0055-full-text-search-of-structured-bodies.md)).

## 5. The proof-of-concept profile

`evidence-excerpt/1` classifies an excerpt as evidence of a kind, given as free text (for example `functional` or `segregation`), with CURIEs for the entities it concerns, an optional confidence and summary. It demonstrates the registry end to end and is expected to be replaced or extended by the curation team's own profiles; its schema is in `builtin.ts` and its tests in `registry.test.ts`.

## 6. The case-individual profile

`case-individual/1` follows the Case-Individuals template of ClinGen's [Hypothes.is annotation overview](https://www.clinicalgenome.org/site/assets/files/5693/hypothesis_annotation_overview_v1_final.pdf). Each field's `title` is the template's CamelCase label (`CasePresentingHPOs`, `GenotypingMethod`, …), and the JSON keys are their lower-camel-case forms. It departs from the template in these ways:

- A field with no data is omitted, not filled with `n/a`. Empty strings are rejected.
- `MultipleGeneVariants` becomes `variants`, a list with at least one item. Each item has `GeneName`, `Variant` (required), `ClinVarID`, `CAID`, `gnomAD`, `IDSource` and `VariantEvidence`. `IDSource` is not in the template: it says whether the IDs were `stated` in the article or `looked up`, or that the variant is `unresolvable` (ADR 0039). The template asks for a ClinVarID or a CAID; the schema accepts either, both or neither.
- `CasePresentingHPOs` and `CaseNOTHPOs` are lists of `{id?, label}` items with HPO lookup ([ontologies.md](ontologies.md)), limited to Phenotypic abnormality (`HP:0000118`). A picked term keeps its `HP:nnnnnnn` ID and its label. Text that matches no term keeps only the label, so the lists also hold what the template's `CaseHPOFreeText` and `CaseNOTHPOFreeText` fields held, and those fields are gone.
- ClinVarIDs must be numeric and CAIDs must match `CA` followed by digits.

The template's Article Information fields (PMID, Gene, HGNCID) are not part of this profile, because the annotation's target already identifies the article. Gene-specific protocols that add or remove fields should register their own profiles, not edit this one.

New work no longer writes this profile: its schema has `derived: true`, so the editor and the suggestion form leave it out. Existing bodies stay valid, and the sidebar computes this shape from the facts in section 6a (ADR 0036).

## 6a. Case facts

Facts about a case individual are annotated where the article states them ([ADR 0035](adr/0035-case-facts-link-to-an-individual.md)).

- **`individual/1`** is anchored where the article first describes the individual. It has `case` (the article's label, required), `previouslyPublished`, `supplementalData` and `aliases`, the other names the article uses for the individual, each naming no one else ([ADR 0052](adr/0052-individuals-carry-their-aliases.md)). The sidebar highlights where they occur, so a curator can check which passages were taken to be about whom.
- **The fact profiles** each describe one or more individuals. Every one has `individuals`, a list of the IRIs of their `individual/1` annotations. Labels are not copied into facts: readers show each linked individual's own `case`. Their other fields are:

| Profile | Fields | Fills in `case-individual/1` |
| --- | --- | --- |
| `case-variant/1` | `variant` (required), `geneName`, `clinVarId`, `caid`, `gnomad`, `idSource`, `variantEvidence` | one item of `variants` |
| `case-phenotypes/1` | `casePresentingHpos`, `caseNotHpos`, `course` (onset and progression) | the two lists; `course` has no field there |
| `case-family/1` | `familyInfo` (required) | `familyInfo` |
| `case-testing/1` | `casePreviousTesting`, `genotypingMethod` | the same |
| `case-disease/1` | `diseaseAssertion` (required) | `diseaseAssertion` |

A fact must state something beyond whom it is about (`minProperties: 2`). A passage that says the same thing about several individuals is one fact naming them all; when one of them turns out to differ, the sidebar's **Split** copies the fact for that individual alone.

## 7. Adding a profile

1. Write the JSON Schema. Keep `additionalProperties: false` so that typos in field names are caught. The sidebar builds its form from the top-level `properties`, in the order the schema declares them. (Schemas registered before migration 0026 lost their order when they were stored: `PUT` them again to restore it.) It handles strings, numbers, booleans, enums, lists of strings and lists of flat objects. A property's `title` labels the field, and an object list's `items.title` names its items. An array with the `ontology` keyword (`{"name": "hp", "root": "HP:0000118"}`) and `{id?, label}` items becomes a term picker that searches that ontology ([ontologies.md](ontologies.md)). A string, or an array of strings, with the `annotation` keyword (`{"profile": "<IRI>", "label": "case", "aliases": "aliases"}`) holds the IRIs of annotations with that profile. The editor offers the document's annotations of that profile, named by the field of theirs that `label` names, and readers show that label in place of the IRI. `aliases`, if given, names their field that lists other names for them, which the suggestion pipeline matches in the text (ADR 0052). A string with the `lookup` keyword (`{"resolver": "variant", "context": {"gene": "geneName"}, "fill": {"caid": "caid", …}, "ids": ["caid", "clinVarId"], "source": "idSource"}`) holds something an authority gives IDs to, and the editor offers to look it up with `GET /x/resolve/{resolver}`. `context` names the sibling fields that give the resolver its context, `fill` the sibling fields each of a candidate's values fills, `ids` those that identify it (every `fill` field by default), and `source` the field that records `looked up` or `unresolvable` (ADR 0039). A schema with `derived: true` at its root is computed, not written, and editors do not offer it. These keywords only annotate: validation ignores them, and the server and the sidebar register them so that strict Ajv accepts them.
2. For a built-in profile, add it to `builtinProfiles` with a test; for a deployment-specific one, `PUT` it as an administrator.
3. Document the fields where users will see them: the sidebar's editor for the profile.
4. Never change a published schema incompatibly. Register `.../name/2` and migrate bodies if needed.
