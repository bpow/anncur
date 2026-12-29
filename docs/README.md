# Documentation

The [repository README](../README.md) introduces AnnCur and shows how to try it.
This page lists everything else.


## Using AnnCur

- [User guide](user-guide.md): annotating pages and PDFs, sharing, groups,
  suggestions and the management site.
- [Suggested annotations](suggested-annotations.md): the three ways to have a
  language model suggest annotations, and how to set each up.
- [Accessibility](accessibility.md): what works with a keyboard and a screen
  reader, and what is still to be checked.


## Running AnnCur for others

- [Operator guide](operator-guide.md): installing, configuring, backing up and
  upgrading.
- [Ontologies](ontologies.md): loading the terms that forms look up.
- [Zitadel](../deploy/zitadel/README.md): the sign-in service used in
  development, and one choice for an installation.
- [Performance](performance.md): how search behaves with a million annotations.
- [Security review](security-review.md): the threats considered before release
  1.0, and what was found and fixed.


## Working on the code

- [Development guide](development.md): running, testing and changing the code.
- [Contributing](../CONTRIBUTING.md): how changes are made and reviewed.
- [Architecture decision records](adr/README.md): why things are the way they
  are.
- [Third-party notices](third-party-notices.md): code copied from other
  projects, and the licenses dependencies may use.
- READMEs of the parts: [sidebar](../apps/sidebar/README.md),
  [management site](../apps/web/README.md),
  [PDF viewer](../apps/pdf-viewer/README.md),
  [extension](../apps/extension/README.md),
  [suggester](../apps/suggester/README.md) and
  [guest](../packages/guest/README.md).


## Specifications

These describe behaviour that other programs can rely on. The first two are
versioned contracts (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

- [OpenAPI document](../apps/api/openapi.yaml): the API.
- [Text model](text-model.md): how a page becomes the text that annotations
  point into.
- [Document identity](document-identity.md): when two addresses are the same
  document.
- [Body profiles](body-profiles.md): structured annotation bodies and the forms
  that fill them in.
- [Guest/sidebar protocol](guest-sidebar-rpc.md): the messages between the page
  and the sidebar.


## Background

These record how the project was planned. They are kept for their reasoning and
are not updated as the code changes, so where they differ from the documents
above, trust those.

- [Options for a Web Annotation platform](web-annotation-replacement.md): the
  analysis the project started from.
- [Project plan](web-annotation-plan.md): phases, success criteria and status.
- [Extraction plan](extraction-plan.md): suggestions in the sidebar.
- [Case facts plan](case-facets-plan.md): recording a case individual as
  several small annotations.
- [External suggestions plan](external-suggestions-plan.md): suggestion batches,
  access tokens and the suggester.
- [Claude skills plan](claude-skills-plan.md): the `anncur-suggest` skill.
- [Variant IDs plan](variant-ids-plan.md): looking up variants in the ClinGen
  Allele Registry.
