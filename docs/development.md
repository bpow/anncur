# Development guide

How to run, test and change the code on your own computer. For how changes are
proposed and reviewed, see [CONTRIBUTING.md](../CONTRIBUTING.md). For a real
installation, see the [operator guide](operator-guide.md).


## 1. Run everything

You need Node 24 or later, pnpm 11, [just](https://just.systems), and podman
with its compose plugin.

```bash
pnpm install
cp .env.example .env
just dev
```

`just dev` starts the containers, applies the database migrations, builds the
workspace and runs four development servers. Each reloads when its own code
changes.

| Address                          | What is there                              |
| -------------------------------- | ------------------------------------------ |
| <http://localhost:3001>          | The management site                        |
| <http://localhost:3001/sidebar/> | The sidebar, on its own                    |
| <http://localhost:5174/pdf/>     | The PDF viewer                             |
| <http://localhost:3000>          | The API                                    |
| <http://localhost:8080>          | Zitadel, the sign-in service               |
| <http://127.0.0.1:5180>          | A sample page to annotate, with `just guest` |

The site on port 3001 passes requests for the API and the sidebar on to their
own servers, so everything shares one address, as in production.

Two users exist, `alice` and `bob`, each with their name as password. Neither is
an administrator. To make one an administrator, let them sign in once, then run:

```bash
podman compose exec postgres psql -U anncur -c "update users set is_admin = true where display_name ilike 'alice%'"
```

`just down` stops the containers and keeps their data. `just --list` shows the
other recipes.

### Without Zitadel

The API can also handle sign-in itself, in what is called embedded mode
([ADR 0028](adr/0028-embedded-issuer.md)). Then Postgres is the only container
you need. Add these lines to `.env`:

```bash
AUTH_MODE=embedded
AUTH_SECRET=any-text-of-at-least-32-characters
PUBLIC_URL=http://localhost:3001
```

Then run these in order. `account create` asks for a password of at least ten
characters.

```bash
podman compose up -d --wait postgres
pnpm --filter @anncur/api migrate
pnpm build
pnpm --filter @anncur/api account create --login you@example.org --name "Your Name" --admin
pnpm -r --parallel --filter @anncur/api --filter @anncur/sidebar --filter @anncur/pdf-viewer --filter @anncur/web dev
```

The last command is what `just dev` runs at the end. `just dev` itself always
starts Zitadel too. Section 3a of the [operator guide](operator-guide.md)
describes invitations, sign-up and signing in through other services.

### Using docker

The `just` recipes call `podman`. With docker, run the steps yourself:

```bash
docker compose up -d --wait
pnpm --filter @anncur/api migrate
pnpm build
pnpm -r --parallel --filter @anncur/api --filter @anncur/sidebar --filter @anncur/pdf-viewer --filter @anncur/web dev
```

### Settings and ports

The API is configured entirely through environment variables, and
[`.env.example`](../.env.example) documents each one. If a port is taken by
another project, set `PORT`, `WEB_PORT`, `SIDEBAR_PORT`, `PDF_VIEWER_PORT`,
`GUEST_PORT`, `GUEST_BUNDLE_PORT`, `PGPORT` or `ZITADEL_PORT` in `.env`. Set
them there rather than in the shell, and before starting the containers, so
that Zitadel accepts the new addresses.

Zitadel's administration console is at <http://localhost:8080/ui/console>. Log
in as `zitadel-admin@anncur-dev.localhost`, password `Password1!`.
[deploy/zitadel/README.md](../deploy/zitadel/README.md) explains how it is set
up, and what to do when its database and its tokens no longer match.


## 2. Try the clients on a page

`just guest` serves a sample page at <http://127.0.0.1:5180> that opens the
sidebar from `just dev`, and prints a bookmarklet. The pages of the anchoring
test corpus are under `/cases/` at the same address.

The local sidebar opens only in `http` pages on this computer. An `https` page
blocks it as mixed content, and Chromium keeps pages from elsewhere away from
local servers. Other local host names also have to be listed in
`FRAME_ANCESTORS` ([sidebar README](../apps/sidebar/README.md)). A deployed
sidebar on `https` does not have these limits.

To try the extension, run `just extension` and load `apps/extension/dist` in
Chromium ([extension README](../apps/extension/README.md)).


## 3. Check and test

| Command                    | What it does                                   |
| -------------------------- | ---------------------------------------------- |
| `pnpm check`               | Everything CI's `check` and `test` jobs run. Use it before pushing. |
| `pnpm check:fast`          | Most of the same, faster. Use it before a commit. |
| `pnpm test`                | All unit and server tests                      |
| `pnpm vitest run <file>`   | One test file                                  |
| `pnpm format:fix`          | Formats the code                               |
| `pnpm build`               | Compiles the packages other packages import    |
| `pnpm openapi:lint`        | Checks `apps/api/openapi.yaml`                 |
| `pnpm api-client:generate` | Regenerates the API client after a change to `openapi.yaml` |
| `pnpm licenses:check`      | Checks the licenses of dependencies            |

**The server's tests need a database.** They skip themselves, without failing,
unless `DATABASE_URL` is set in the environment. The tests do not read `.env`,
so set it in your shell:

```bash
export DATABASE_URL=postgres://anncur:anncur@localhost/anncur
```

If you set `PGPORT` in `.env`, export it in this shell too, with the same value:
`export PGPORT=<port>`.

Each test file creates a scratch database and drops it afterwards. Your own data
is not touched.

### Browser tests

These use Playwright and are not part of `pnpm check`. CI runs them all. Each
package's README says what it covers and what has to be running or built first.

| Command                                         | What it tests                                |
| ----------------------------------------------- | -------------------------------------------- |
| `pnpm --filter @anncur/sidebar e2e`             | The sidebar, with the API and Zitadel        |
| `pnpm --filter @anncur/sidebar e2e:guest`       | The bookmarklet, guest, sidebar and PDF viewer on saved pages |
| `pnpm --filter @anncur/web e2e`                 | The management site, with the API and Zitadel |
| `pnpm --filter @anncur/guest test:browser`      | The guest: text model, messages, hostile pages |
| `pnpm --filter @anncur/guest trial`             | Whether annotations find their text again on changed pages |
| `pnpm --filter @anncur/extension test:browser`  | The built extension                          |

Before the first run, install the browser with
`pnpm --filter @anncur/guest exec playwright install chromium`. Set
`E2E_AUTH=embedded` to run the `e2e` tests without Zitadel.


## 4. Work on one part

| Part | Start it alone | Read |
| --- | --- | --- |
| API | `pnpm --filter @anncur/api dev` | [OpenAPI document](../apps/api/openapi.yaml), [ADRs](adr/README.md) |
| Sidebar | `pnpm --filter @anncur/sidebar dev` | [README](../apps/sidebar/README.md) |
| Management site | `pnpm --filter @anncur/web dev` | [README](../apps/web/README.md) |
| PDF viewer | `pnpm --filter @anncur/pdf-viewer dev` | [README](../apps/pdf-viewer/README.md) |
| Guest | `pnpm --filter @anncur/guest dev` | [README](../packages/guest/README.md), [protocol](guest-sidebar-rpc.md), [text model](text-model.md) |
| Extension | `pnpm --filter @anncur/extension dev` | [README](../apps/extension/README.md) |
| Suggester | `pnpm --filter @anncur/suggester suggest -- …` | [README](../apps/suggester/README.md) |
| Helm chart | `helm lint deploy/helm/anncur --set config.oidcClientId=dev` | [values.yaml](../deploy/helm/anncur/values.yaml), [operator guide](operator-guide.md#4-deploy-the-chart) |

Database migrations are plain SQL files in `apps/api/migrations`, applied in
order by `pnpm --filter @anncur/api migrate`.


## 5. Less common tasks

| Task | Command | Read |
| --- | --- | --- |
| Print a bookmarklet for a deployment | `pnpm --filter @anncur/guest bookmarklet -- --bundle-url URL --sidebar-origin ORIGIN` | [Guest README](../packages/guest/README.md) |
| Load an ontology for term lookup | `pnpm --filter @anncur/api ontology import hp hp.json` | [Ontologies](ontologies.md) |
| Compare models for suggestions | `pnpm --filter @anncur/extract eval -- --endpoint URL --model NAME` | [Suggested annotations](suggested-annotations.md#comparing-models) |
| Merge two accounts of one person | `pnpm --filter @anncur/api account:merge --survivor WHO --loser WHO` | [Operator guide, 3a](operator-guide.md#3a-or-let-the-api-be-the-identity-provider-embedded-mode) |
| Merge two records of one document | `pnpm --filter @anncur/api document:merge --documents ID,ID` | [Operator guide, 7](operator-guide.md#7-operating-notes) |
| Load-test search, on an empty database you can discard | `pnpm load:seed`, then `pnpm load:run` | [Operator guide, 9](operator-guide.md#9-reproducing-the-load-test), [results](performance.md) |
| Build the container images | `podman build --target api .` and `podman build --target web .` | [Operator guide, 2](operator-guide.md#2-build-and-publish-the-images) |
