# Architecture decision records

An architecture decision record (ADR) captures one decision that shapes the system: the situation that called for it, what was decided, and what that costs us. ADRs are written when the decision is made and are not edited afterwards except to change their status. A decision that no longer holds is superseded by a new ADR, which links back to the old one. The open decisions listed in [the project plan](../web-annotation-plan.md) become ADRs here as each is settled.

## Conventions

- Files are named `NNNN-kebab-title.md`, numbered in order of creation. `0000-template.md` is the template.
- Status is one of **Proposed**, **Accepted** or **Superseded by NNNN**.
- Each ADR has a References line pointing to the analysis note, plan or external document that informed it.

## Index

| ADR                                              | Title                                                               | Status   |
| ------------------------------------------------ | ------------------------------------------------------------------- | -------- |
| [0001](0001-typescript-monorepo.md)              | TypeScript throughout, in one pnpm workspace                        | Accepted |
| [0002](0002-openapi-contract.md)                 | A hand-written OpenAPI document is the API contract                 | Accepted |
| [0003](0003-fastify-server.md)                   | Fastify as the server framework, with Ajv for all validation        | Accepted |
| [0004](0004-postgres-only-storage.md)            | Postgres as the only stateful dependency, accessed through Kysely   | Accepted |
| [0005](0005-external-oidc.md)                    | Authentication through an external OpenID Connect provider          | Accepted |
| [0006](0006-acl-in-sql.md)                       | Per-annotation access control as ACL rows enforced in SQL           | Accepted |
| [0007](0007-guest-sidebar-split.md)              | Guest/sidebar client split with the sidebar on our own origin       | Accepted |
| [0008](0008-framework-free-guest.md)             | The in-page guest is framework-free TypeScript                      | Accepted |
| [0009](0009-vue-sidebar-nuxt-management-site.md) | Vue for the sidebar, Nuxt for the management site                   | Accepted |
| [0010](0010-keep-original-selectors.md)          | Keep original selectors and represent anchoring failures explicitly | Accepted |
| [0011](0011-route-binding.md)                    | Bind routes to the OpenAPI document with fastify-openapi-glue       | Accepted |
| [0012](0012-code-point-offsets.md)               | Text offsets count Unicode code points                              | Accepted |
| [0013](0013-text-normalization-rules.md)         | Text normalization rules: whitespace, `br`, hidden content, scoping | Accepted |
| [0014](0014-document-identity.md)                | Document identity by a set of normalized URIs, with guarded canonical links and merging | Accepted |
| [0015](0015-single-container.md)                 | One annotation container, with search as the main query path        | Accepted |
| [0016](0016-structured-bodies.md)                | Structured bodies as an embedded `StructuredBody` validated by a profile registry | Accepted |
| [0017](0017-guest-base-and-highlight-rendering.md) | Build the guest's anchoring on the Hypothesis client's code and render highlights with the CSS Custom Highlight API | Accepted |
| [0018](0018-no-hypothesis-compatible-layer.md) | Do not build a Hypothesis-compatible API layer                      | Accepted |
| [0019](0019-sidebar-session-and-origin.md) | Sidebar sessions: public PKCE client, tokens in the sidebar origin, popup sign-in when framed | Accepted |
| [0020](0020-management-site-serving.md) | The management site renders in the browser and uses no server routes | Accepted |
| [0021](0021-pdf-viewer-and-client-serving.md) | The PDF viewer is a static app on its own origin, and the API image serves every client | Accepted |
| [0022](0022-axe-core-development-dependency.md) | Copyleft licenses are allowed for build- and test-time tooling that ships nothing | Accepted |
| [0023](0023-browser-extension.md) | A Manifest V3 extension runs the guest as a content script in every frame | Accepted |
| [0024](0024-guest-origin-from-the-browser.md) | A guest's origin comes from the browser, and every guest connects to the sidebar itself | Accepted |
| [0025](0025-disclosure-by-origin.md) | A page is sent only its own origin's annotations, public ones, and those the user allows | Accepted |
| [0026](0026-no-provider-group-sync.md) | Groups are managed entirely through our own API; OIDC is identity only | Accepted |
| [0027](0027-zitadel-development-provider.md) | Zitadel is the development and CI identity provider | Accepted |
| [0028](0028-embedded-issuer.md) | An optional embedded OpenID Connect issuer, with linked identities and approval-based sign-up | Accepted |
| [0029](0029-extension-sign-in.md) | The extension runs the sidebar's sign-in window with `chrome.identity.launchWebAuthFlow` | Accepted |
| [0030](0030-default-purpose.md) | A profile's default purpose is separate from its purpose mapping | Accepted |
| [0031](0031-ontology-term-lookup.md) | Ontology terms for lookup are imported into Postgres and searched through the API | Accepted |
| [0032](0032-suggestions-from-a-configured-endpoint.md) | Annotation suggestions come from an OpenAI-compatible endpoint the deployment configures | Accepted |
| [0033](0033-guest-reports-document-text.md) | The guest reports its document's text when the sidebar asks | Accepted |
| [0034](0034-provenance-of-suggested-bodies.md) | A suggested body names the model as its creator | Accepted |
| [0035](0035-case-facts-link-to-an-individual.md) | Facts about a case individual are annotations that link to an individual annotation | Accepted |
| [0036](0036-individual-summaries-are-computed.md) | Whole-individual summaries are computed from the facts, not stored | Accepted |
| [0037](0037-suggestion-batches.md) | Suggestions are stored as batches that belong to a group, and their items may link to each other | Accepted |
| [0038](0038-access-tokens-and-service-accounts.md) | The API issues scoped access tokens, and service accounts post suggestions for groups | Accepted |
| [0039](0039-variant-lookup-through-the-api.md) | Variant IDs are looked up through the API in the ClinGen Allele Registry | Accepted |
| [0040](0040-register-documents-on-load.md) | The sidebar registers a page's identifiers when it loads, not only when annotating | Proposed |
| [0041](0041-discarding-a-suggestion-batch.md) | Members of a group may discard a whole suggestion batch | Accepted |
| [0042](0042-bulk-annotation-operations.md) | Bulk delete, restore and ACL changes act on a list of annotation ids | Accepted |
| [0043](0043-bulk-terms-tags-ownership-export.md) | Bulk term replacement, tags, ownership transfer and export | Accepted |
| [0044](0044-batch-create.md) | Annotations can be created in batches of up to 100, all or none | Accepted |
| [0045](0045-search-grouped-by-document.md) | Search results can be grouped by document, with counts from the server | Accepted |
| [0047](0047-daisyui-reka-and-shared-ui-package.md) | daisyUI on Reka UI and native controls, with a shared UI package, for the sidebar and the site | Accepted |
| [0048](0048-later-chunks-know-earlier-individuals.md) | Later chunks are told which individuals earlier chunks found, with where each was described | Proposed |
| [0049](0049-unproxied-links-and-preferred-uri.md) | A proxied page also identifies its unproxied address, and the server names each document's preferred link | Proposed |
| [0050](0050-evaluations.md) | Readers evaluate an annotation with an agree or disagree verdict, stored outside the annotation tables | Proposed |
| [0051](0051-suggestion-batches-to-keep.md) | A suggestion batch may name batches it must not replace | Accepted |
| [0052](0052-individuals-carry-their-aliases.md) | Individuals carry the other names the article uses for them, and fact kinds see which ones a chunk mentions | Proposed |
| [0053](0053-event-stream-without-gaps.md) | Event streams are read from the table, and resume from a position no later event can fall behind | Accepted |
| [0054](0054-ask-the-model-to-repair-its-answer.md) | A malformed answer is sent back to the model to repair, instead of asking again | Proposed |
| [0055](0055-full-text-search-of-structured-bodies.md) | Full-text search covers every string inside a structured body | Accepted |
| [0057](0057-search-cursor-and-background-loading.md) | Search pages follow a cursor, and the sidebar loads every annotation in the background | Accepted |
