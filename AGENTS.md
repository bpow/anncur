# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex and others) when working with code in this repository.

AnnCur is a W3C Web Annotation server and client set for annotations for curation: a Fastify API, a framework-free in-page guest, a Vue sidebar, a PDF viewer, a browser extension and a Nuxt management site, in one pnpm/TypeScript workspace (`@anncur/*`). `README.md` introduces the project to people and has the package table; `docs/development.md` has setup, ports and the script list; `docs/README.md` indexes the rest. `docs/adr/` records why things are the way they are — read the relevant ADR before changing a design, and write a new one first if a change overturns or adds a design decision.

## Commands

Node 24+, pnpm 11, just, and podman compose. The `just` recipes call `podman`; where only docker is available, run their steps with `docker compose` instead.

```bash
pnpm install
cp .env.example .env                 # sets DATABASE_URL; documents every env var
just dev                             # runs the three steps below, then all dev servers; does not exit

podman compose up -d --wait          # Postgres :5432 + Zitadel :8080, provisions dev users alice/bob
pnpm --filter @anncur/api migrate
pnpm build
```

- `pnpm check` — everything CI's `check` and `test` jobs run: typecheck, lint, prettier, tests, license check, OpenAPI lint, generated-client drift check. Run it before pushing, not after every edit.
- While iterating, run only the tests in reach: a single file, `pnpm vitest` to watch, or `pnpm vitest run --changed` for uncommitted changes.
- `pnpm check:fast` — the static checks in parallel, then all tests; a good check before a commit. It omits the client drift check, and its lint is cached: linting is type-aware, so the cache can miss an error that a type change causes in an unedited file. `pnpm lint` and `pnpm check` are uncached.
- Don't run the tests alongside other checks: under that load the database suites time out.
- `pnpm test` — vitest across the workspace (projects: `node`, plus `apps/sidebar` and `apps/web` with happy-dom).
- Single test file: `pnpm vitest run apps/api/src/routes/search.test.ts`; single test: add `-t "name"`. Single project: `pnpm vitest run --project node`.
- Server suites (`apps/api/src/**/*.test.ts` using `src/test/harness.ts`) need `DATABASE_URL`; each creates and drops a scratch database. **Without `DATABASE_URL` they skip silently** — a green run without it does not cover the server. Vitest does not read `.env`, so export it: `DATABASE_URL=postgres://anncur:anncur@localhost/anncur pnpm check`. That uses port 5432 unless `PGPORT` is exported. When another dev server already has that port, Postgres is published on another one (`PGPORT` in `.env`, which vitest does not read either), so export `PGPORT=<port>` as well. Don't put the port in the URL instead: the backup test hands the URL to `PG_DUMP` and `PG_RESTORE`, and when those run inside the Postgres container the port there is still 5432. `podman compose port postgres 5432` prints the port; `ECONNREFUSED` or a rejected password from the server suites usually means the wrong one.
- `pnpm build` (`tsc -b`) — workspace packages are consumed through their `dist/`, so rebuild after changing `packages/*` before running dependents outside vitest. The exception is `packages/ui`, which the apps compile from source (ADR 0047). `model`, `api-client`, `extract` and `ui` declare `sideEffects` in their `package.json`, so bundlers drop modules nothing imports from: a module that must do something merely by being imported has to be listed there.
- Browser suites (Playwright, separate from `pnpm check`): `pnpm --filter @anncur/guest test:browser`, `pnpm --filter @anncur/guest trial` (anchoring corpus), `pnpm --filter @anncur/extension test:browser`, `pnpm --filter @anncur/sidebar e2e` / `e2e:guest`, `pnpm --filter @anncur/web e2e`. Set `E2E_AUTH=embedded` to run without Zitadel.
- Without Zitadel (`just dev` always starts it; `docs/development.md` has the steps without): `AUTH_MODE=embedded` (plus `AUTH_SECRET`, `PUBLIC_URL`), then `pnpm --filter @anncur/api account create --login you@example.org --admin` (ADR 0028).

## Architecture

**The OpenAPI document is the contract.** `apps/api/openapi.yaml` is hand-written; the server binds routes to it with `fastify-openapi-glue`, mapping each `operationId` to a handler (`apps/api/src/routes/index.ts` merges the per-area handler maps). Adding an endpoint means: edit `openapi.yaml`, add the handler under that `operationId`, run `pnpm api-client:generate` to regenerate `packages/api-client/src/schema.ts` (CI fails on drift), and cover it in the contract test. Ajv runs with `removeAdditional: false` / `coerceTypes: false` so unknown JSON-LD properties round-trip (ADR 0011).

**Postgres is the only store** (ADR 0004). Migrations are plain SQL in `apps/api/migrations/NNNN_*.sql`, applied in order; Kysely types live in `apps/api/src/db/schema.ts`. Per-annotation ACLs are enforced in SQL, not in application code (ADR 0006) — search and reads must go through the ACL-filtered queries. The event stream (SSE) is read from the `annotation_events` table, with `LISTEN/NOTIFY` only as the wake-up (ADR 0053): a transaction must write something else before it inserts its events, a stream's `id` is a position to resume from and not an event's id, and events can repeat. Requests without a token act as the `public` principal (read-only).

**Auth** is either an external OIDC issuer (Zitadel in dev, `deploy/zitadel/`) or the API acting as its own issuer (`AUTH_MODE=embedded`, `apps/api/src/auth/embedded/`). Dev servers and e2e tests fall back to `deploy/zitadel/.bootstrap/oidc.env` for the client id. Service accounts use access tokens (ADR 0038).

**Guest/sidebar split** (ADR 0007, `docs/guest-sidebar-rpc.md`). `packages/guest` runs inside the host page (framework-free, one per frame, the host frame relays the others), anchors annotations on the text model and draws highlights with the CSS Custom Highlight API. The sidebar (`apps/sidebar`) is a separate-origin iframe that talks to the API and to the guest over postMessage RPC whose message types live in `packages/model/src/rpc`. The bookmarklet, the PDF viewer and the extension are just different ways to load the guest.

**Text model** (`docs/text-model.md`, `packages/model/src/text-model`, fixtures in `packages/model/fixtures`): offsets are code points over normalized text (ADR 0012, 0013). This and the OpenAPI document are versioned contracts with outside implementers — breaking changes need a major version bump and changelog note.

**Structured bodies and suggestions.** Annotation bodies follow body profiles (`docs/body-profiles.md`, `packages/model/src/profiles`) — the ClinGen-style case kinds (individual, variant, phenotypes, family, testing, disease). `packages/extract` turns article text into suggested bodies via an OpenAI-compatible endpoint; both the sidebar and `apps/suggester` (a CLI posting suggestion batches for a group to review, ADR 0037) use it. The `.claude/skills/anncur-suggest` skill produces the same batches by hand.

**Styling** (ADR 0047). The sidebar and the site style templates with Tailwind v4 utilities and daisyUI classes, with no `<style>` blocks except for Markdown output, whose elements carry no classes. The theme (light and dark, following the browser) and its contrast fixes are in `packages/ui/src/theme.css`; components both apps use are in `@anncur/ui`. Plain controls stay native elements with daisyUI classes (`btn`, `input`, `select`, `checkbox`); Reka UI provides what native elements don't: dialogs, comboboxes, the tags input, menus and tooltips. Icons are `@lucide/vue` components. The guest and the PDF viewer don't use Tailwind.

**Serving.** In production one container serves the API and the static clients (ADR 0015, 0021); the Helm chart is in `deploy/helm/anncur`.

## Pitfalls in the clients

- **Document links are identifiers, not URLs.** `Document.uris[].uri` is stored as the page reported it: relative links, bare DOIs and `urn:x-pdf:` fingerprints included. For an `href`, use `Document.preferred`, which the server picks from them (ADR 0049); `preferredAddress` in `@anncur/model` does the same for links held elsewhere.
- **`useRequest` keeps showing the previous data while it reloads** (`apps/web/app/composables/request.ts`). Controls that act on it — selecting, opening, paging — must be disabled while `stale` is true, or they act on results the current filters no longer describe: wrap such results in `StaleRegion`.
- **daisyUI components on the `exclude` list in `theme.css` are never generated.** The list keeps out unused components whose names occur as plain words in the source. To use one, take it off the list first, or it renders unstyled.
- **Use `text-muted` and `border-control` for secondary text and control edges,** not opacity variants of `base-content`, which fall below 4.5:1 for text and 3:1 for edges.
- **Find controls by role and exact name in tests** (`getByRole('textbox', { name: 'Tag', exact: true })` in Playwright, the accessible name in component tests). The axe check in `expectNoViolations` doesn't catch a label that swallows neighbouring buttons; an exact name does.
- **Test what can be done while a request is in flight** for anything people act on: hold the response with `gate()` from `apps/web/app/test/fake-api.ts`.

## Documentation

- **`README.md` is for people seeing the project for the first time.** Keep it short and readable as plain text: prose wrapped at 80 columns, tables aligned and narrow enough not to wrap, no ADR numbers or internal vocabulary. Put detail in `docs/` and link to it.
- **Update the document whose reader is affected:** `docs/user-guide.md` for what people see and click (use the labels in the UI), `docs/operator-guide.md` and `.env.example` for settings, `docs/development.md` for scripts, ports and setup, a package's README for its internals, and this file for what an agent would otherwise get wrong.
- **List new files under `docs/` in `docs/README.md`,** and new ADRs in `docs/adr/README.md`. The `docs/*-plan.md` files are history: change their status line, not their content, and don't take them as a description of the code.
- **Before numbering an ADR, check the numbers taken on unmerged branches,** local and on GitHub, whether the ADR there is Proposed or Accepted. Git doesn't reliably report two ADRs with one number, because their file names differ. Take the next number after the highest that this prints:

  ```bash
  git fetch origin '+refs/heads/*:refs/remotes/origin/*'
  git for-each-ref --format='%(refname)' refs/heads refs/remotes/origin |
    while read -r ref; do git ls-tree --full-tree --name-only "$ref" docs/adr/; done | sort -u | tail -n 5
  ```

## Conventions (from CONTRIBUTING.md)

- Branches `feat/<slug>`; one logical change per commit; imperative subject under 72 chars; generated output (lockfile, `packages/api-client/src/schema.ts`, bundles) in its own commit after the hand-edited code.
- Server changes come with contract or ACL tests; anchoring changes with cases in the guest trial corpus (`packages/guest/trial`); text-model changes with fixture vectors.
- New dependencies must have a license on the allowed list in `docs/third-party-notices.md` (`pnpm licenses:check`); copied code keeps its notice and is listed there.
