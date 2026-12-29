# Contributing

## Setup

The [development guide](docs/development.md) explains how to run AnnCur on your own computer, with or without the Zitadel sign-in service, and how to run each kind of test.

Before you push, run the checks CI runs. The server's tests skip themselves unless `DATABASE_URL` is set in the environment (they do not read `.env`):

```bash
DATABASE_URL=postgres://anncur:anncur@localhost/anncur pnpm check
```

## Branches and commits

- Branch from `main` using `feat/<slug>` (for example `feat/acl-search-filter`).
- One logical change per commit. Do not bundle unrelated fixes, and keep generated output (lockfiles, built bundles, regenerated clients) in its own commit after the hand-edited code.
- Subject lines are imperative and present tense, under 72 characters: "Add ACL join to search query".
- Pull requests should say what changed and why. Link the ADR or plan section when one applies.

## Decisions

Decisions that shape the system are recorded as architecture decision records in [docs/adr](docs/adr/README.md). If a change needs a new decision or overturns an old one, write the ADR first and include it in the pull request. Small implementation choices do not need an ADR; anything a future contributor would otherwise have to reverse-engineer does.

## Review

A pull request receives a first response within two working days. The response may be a review, a request for changes, or a note saying when a review will happen. Part of why this project exists is that contributions elsewhere went unanswered, so this is a commitment, not an aspiration.

## Versioned contracts

Two documents are contracts with people outside this repository:

- the OpenAPI document that defines the API
- the text model specification and its fixture suite in `packages/model`

Both carry a version. A change that would break an existing client or an existing implementation of the text model requires a major version bump and a note in the changelog. Additive changes bump the minor version.

## Third-party code

Code copied from another project must keep that project's license notice in the copied files, and the project must be listed in [docs/third-party-notices.md](docs/third-party-notices.md) with the version or commit it came from and the obligations its license imposes. New dependencies must use a license on the allowed list in that document; CI checks this.

## Tests

Changes to the server come with contract tests or ACL tests as appropriate. Changes to anchoring come with cases added to the regression corpus. Changes to the text model come with fixture vectors.

## Documentation

A change that people will notice updates the document they would look in: the [user guide](docs/user-guide.md), the [operator guide](docs/operator-guide.md) or the [development guide](docs/development.md). The README is for people seeing the project for the first time, so keep it short, readable as plain text, and free of internal terms; detail belongs in `docs`. `AGENTS.md` holds instructions for coding agents.
