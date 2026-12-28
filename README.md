# AnnCur

An annotation system built on the [W3C Web Annotation Data Model](https://www.w3.org/TR/annotation-model/) and [Protocol](https://www.w3.org/TR/annotation-protocol/), with structured annotation bodies, per-annotation access control, and a Hypothesis-style guest/sidebar client split. The project is named AnnCur, for annotations for curation; its packages use the `@anncur` scope.

- [Analysis and architecture](docs/web-annotation-replacement.md)
- [Project plan](docs/web-annotation-plan.md)
- [Architecture decision records](docs/adr/README.md)
- Specifications: [text model](docs/text-model.md), [document identity](docs/document-identity.md), [body profiles](docs/body-profiles.md), [OpenAPI document](apps/api/openapi.yaml)
- [Contributing](CONTRIBUTING.md)

## Layout

| Path                  | Package             | Role                                                       |
| --------------------- | ------------------- | ---------------------------------------------------------- |
| `packages/model`      | `@anncur/model`      | Annotation types, text model, selectors, RPC message types |
| `packages/api-client` | `@anncur/api-client` | Client generated from the OpenAPI document                 |
| `packages/extract`    | `@anncur/extract`    | Annotation suggestions from a model behind an OpenAI-compatible endpoint ([plan](docs/extraction-plan.md)) |
| `packages/guest`      | `@anncur/guest`      | Framework-free in-page guest, its bundle and bookmarklet   |
| `apps/api`            | `@anncur/api`        | Fastify server                                             |
| `apps/sidebar`        | `@anncur/sidebar`    | Vue sidebar app ([README](apps/sidebar/README.md))         |
| `apps/pdf-viewer`     | `@anncur/pdf-viewer` | PDF.js viewer page with the guest built in ([README](apps/pdf-viewer/README.md)) |
| `apps/extension`      | `@anncur/extension`  | Chromium extension running the guest in every frame ([README](apps/extension/README.md)) |
| `apps/web`            | `@anncur/web`        | Nuxt management site ([README](apps/web/README.md))        |
| `apps/suggester`      | `@anncur/suggester`  | Command-line suggester that posts batches for a group to review ([README](apps/suggester/README.md)) |
| `deploy/`             |                     | Helm chart, and Zitadel's compose setup, provisioning and chart values |
| `docs/`               |                     | Analysis, plan and ADRs                                    |

## Suggested annotations

A language model can read an article and suggest annotations, such as case individuals, their variants and phenotypes. There are three ways to run one:

| Way | Good for | Model | Where the article's text goes |
| --- | --- | --- | --- |
| **Suggest annotations…** in the sidebar | The page or PDF you have open | One the administrator has listed, often on your own computer (Ollama, LM Studio) | From your browser to that model |
| The `anncur-suggest` skill in [Claude Code](https://code.claude.com/docs) | One article, read closely for a gene of interest | Claude, through your own Claude Code account | To Claude, through Claude Code |
| The `apps/suggester` command | Many articles, or scheduled runs | Any server with an OpenAI-compatible API, local or hosted | To that server |

All three save their suggestions to AnnCur as a batch for one of your groups. The group reviews them in the sidebar, and nothing becomes an annotation until someone saves it.

The sidebar cannot use Claude or OpenAI directly: it sends no API key, so that keys are never held in the browser. To have Claude suggest annotations, use the skill.

To set up:

- **Sidebar:** an administrator lists the models in `EXTRACT_ENDPOINTS` ([operator guide](docs/operator-guide.md)); until then the button is not shown. The [user guide](docs/user-guide.md#3a-suggested-annotations) covers making and reviewing suggestions, and running a model on your own computer.
- **Skill:** open a checkout of this repository in Claude Code after `pnpm install`, with `ANNCUR_API` set to your AnnCur address and `ANNCUR_TOKEN` to an access token from the site's **Me** page. Then ask, for example, "Suggest annotations for PMC1234567, gene MYH7". It drafts and checks the batch, and posts it only if you ask and name the group. The token is needed only to post and to look up variant IDs. It also takes PDFs and saved web pages.
- **Command:** see [its README](apps/suggester/README.md) for the service account, the options and API keys for hosted models.

## Development

Requires Node 24 or later, pnpm 11, and podman (or docker) with the compose plugin.

```bash
pnpm install
podman compose up -d --wait
cp .env.example .env
pnpm --filter @anncur/api migrate
pnpm --filter @anncur/api dev
pnpm check
```

`pnpm check` runs lint, formatting, type checks, tests, the dependency license check, the OpenAPI lint and the generated-client drift check, the same as CI. With `DATABASE_URL` set (as in `.env.example`) the tests also run the server suites against a scratch database: the W3C protocol, the OpenAPI contract test over every operation, the multi-principal access-control suite, search, documents, the event stream and authentication. Without it those tests are skipped.

Other scripts:

| Script                                    | Does                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `pnpm --filter @anncur/api migrate`        | Applies `apps/api/migrations/*.sql` to `DATABASE_URL`                  |
| `pnpm --filter @anncur/api dev`            | Builds and runs the API, restarting on changes to the build output     |
| `pnpm --filter @anncur/sidebar dev`        | Runs the sidebar on port 5173 (`SIDEBAR_PORT`), proxying the API (`apps/sidebar/README.md`) |
| `pnpm --filter @anncur/sidebar e2e`        | Playwright test of the sidebar against Zitadel and the API            |
| `pnpm --filter @anncur/sidebar e2e:guest`  | Playwright test of the bookmarklet, guest, sidebar and PDF viewer on corpus pages, API stubbed |
| `pnpm --filter @anncur/pdf-viewer dev`     | Runs the PDF viewer on port 5174 (`PDF_VIEWER_PORT`) (`apps/pdf-viewer/README.md`)        |
| `pnpm --filter @anncur/extension build`    | Builds the unpacked extension into `apps/extension/dist` (`apps/extension/README.md`) |
| `pnpm --filter @anncur/extension test:browser` | Playwright test of the built extension in Chromium against the fake sidebar |
| `pnpm --filter @anncur/web dev`            | Runs the management site on port 3001 (`WEB_PORT`), proxying the API and the sidebar (`apps/web/README.md`) |
| `pnpm --filter @anncur/web e2e`            | Playwright test of the management site against Zitadel and the API    |
| `pnpm --filter @anncur/extract eval -- --endpoint URL --model NAME` | Runs the suggestion pipeline over `packages/extract/corpus` against a real model and reports recall, precision and field agreement |
| `pnpm openapi:lint`                       | Lints `apps/api/openapi.yaml` with Redocly                             |
| `pnpm api-client:generate`                | Regenerates `packages/api-client/src/schema.ts` from the OpenAPI document |
| `pnpm --filter @anncur/guest bundle`       | Builds the guest bundle `packages/guest/build/guest.js`                 |
| `pnpm --filter @anncur/guest bookmarklet -- --bundle-url URL --sidebar-origin ORIGIN` | Prints the bookmarklet for a deployed bundle and sidebar |
| `pnpm --filter @anncur/guest dev [-- --sidebar-origin ORIGIN]` | Serves a sample page and the bundle, opens the fake or a real sidebar, prints a bookmarklet |
| `pnpm --filter @anncur/guest test:browser` | Browser tests: text-model fixtures through the guest, RPC, hostile page |
| `pnpm --filter @anncur/guest trial`        | Anchoring regression corpus; fails on a guessed must-not-match anchor  |
| `pnpm load:seed -- [--annotations N ...]`  | Fills `DATABASE_URL` with load-test data at representative volumes (`docs/performance.md`) |
| `pnpm load:run -- [--out results.json]`   | Runs the load test against that database and explains the search queries |
| `podman build -t anncur-api -f Dockerfile .` | Builds the API image                                           |
| `helm lint deploy/helm/anncur --set config.oidcClientId=dev` | Validates the Helm chart (see `deploy/helm/anncur/values.yaml`)   |

Each development port can be moved through an environment variable or `.env` (`PORT`, `WEB_PORT`, `SIDEBAR_PORT`, `PDF_VIEWER_PORT`, `GUEST_PORT`, `GUEST_BUNDLE_PORT`, `PGPORT`, `ZITADEL_PORT`; see `.env.example`).

The compose stack provides Postgres on port 5432 and Zitadel on port 8080 (issuer `http://localhost:8080`, its login UI under `/ui/v2/login`), keeping its own `zitadel` database in the same Postgres. Its `zitadel-provision` service runs `deploy/zitadel/provision.ts --dev-users` on every `up`: it creates the client and the users `alice` and `bob`, both with their username as password, and writes the generated client id to `deploy/zitadel/.bootstrap/oidc.env`. The API, the sidebar's and the site's dev servers and the end-to-end tests fall back to that file when `OIDC_ISSUER` and `OIDC_CLIENT_ID` are not set in the environment or `.env`. The Zitadel console is at <http://localhost:8080/ui/console> as `zitadel-admin@anncur-dev.localhost` / `Password1!`. All of this is for local development only; see [deploy/zitadel/README.md](deploy/zitadel/README.md).

Instead of Zitadel, the API can be its own issuer (`AUTH_MODE=embedded`, [ADR 0028](docs/adr/0028-embedded-issuer.md)): only Postgres is needed. Set `AUTH_MODE`, `AUTH_SECRET` and `PUBLIC_URL=http://localhost:3001` in `.env` (see `.env.example`), run `pnpm --filter @anncur/api migrate`, create a user with `pnpm --filter @anncur/api account create --login you@example.org --admin`, and sign in at <http://localhost:3001/>. Others join by invitation (`pnpm --filter @anncur/api account invite --email them@example.org` prints the link; with `SMTP_URL` it can be mailed, and password reset is offered) or are created with `account create`. People can also apply at `/account/signup`; by default (`AUTH_SIGNUP=approval`) an administrator approves them on the Applications page, and until then they read as the public. People can also sign in with Google, GitHub or another OpenID Connect provider (`UPSTREAM_*` in `.env.example`) and link several to one account from `/me`. If someone ends up with two accounts, an operator can fold one into the other with `pnpm --filter @anncur/api account:merge --survivor <who> --loser <who>` (add `--yes` to do it; either auth mode). Sign-in attempts are throttled per login and per address.

The API is configured entirely through environment variables; `.env.example` documents each one. A request with a bearer token from the configured issuer acts as that user, created on first sight with the groups in the token's `groups` claim; a request without a token acts as the `public` principal and may only read.

## Status

Release 1.0: Phases 0 to 6 of the [project plan](docs/web-annotation-plan.md) are complete; the plan's Phase 5 status note records how each success criterion was met and the limits that stand.

- **Server** (`apps/api`): the W3C Web Annotation Protocol (one container with paging, `Prefer`, ETags and conditional requests) and the `/x/` extensions (search over document identity and full text, per-annotation ACLs enforced in SQL, body profiles, documents, server-sent events over `LISTEN/NOTIFY`, users and groups, the JSON-LD extension context), OIDC bearer-token authentication, structured logs with request ids, Prometheus metrics, liveness and readiness probes, and the static clients served from the same process (ADR 0021).
- **Clients**: the guest in `packages/guest` anchors on the text model (ADR 0012, 0013, 0017) in HTML pages and in PDF.js text layers, draws highlights with the CSS Custom Highlight API, re-anchors after changes, and speaks the [guest/sidebar RPC protocol](docs/guest-sidebar-rpc.md), one guest per frame with the host frame relaying the others. The sidebar in `apps/sidebar` serves every frame's document, follows the event stream live, signs in through a popup when framed (ADR 0019), and passes the axe checks. The PDF viewer in `apps/pdf-viewer` opens PDFs by URL or from a file and identifies them by fingerprint. The management site in `apps/web` administers users, groups and sharing.
- **Assurance**: the contract test over every operation, the multi-principal ACL suite, the event-stream tests, the backup and restore test, a live OIDC test against Zitadel, the text-model fixtures through the guest, the anchoring corpus gate, the bookmarklet suite (HTML, PDF, frames, hostile page, accessibility), the sidebar and site Playwright suites, both images and the chart, all in CI. The [security review](docs/security-review.md) records the findings and their fixes.
- **Documentation**: [user guide](docs/user-guide.md), [operator guide](docs/operator-guide.md), [accessibility](docs/accessibility.md), the specifications and the ADRs.

To try the bookmarklet locally, run each of these in its own terminal:

```bash
just dev
just guest
```

Open <http://127.0.0.1:5180/> (or a corpus page under `/cases/`), press "Load the guest" or drag the printed bookmarklet to the bookmarks bar, and log in as `alice` in the popup. For a PDF, open <http://localhost:5174/pdf/>. The local sidebar is plain http on `localhost`, so browsers embed it only from http pages on this machine (an https page blocks it as mixed content, and Chromium's local-network-access check stops pages elsewhere); other host origins also need `VITE_FRAME_ANCESTORS` to list them (`apps/sidebar/README.md`). A deployed sidebar on https has neither limit.

Open after 1.0: a manual screen-reader pass per [accessibility.md](docs/accessibility.md), a load test of the ACL-filtered search at representative volumes, and deployment to a real cluster (the chart is lint- and template-checked and the images run; no cluster was available during development).
