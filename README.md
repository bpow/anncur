# AnnCur

AnnCur (annotations for curation) lets people highlight and annotate web pages
and PDFs, share those annotations with the people they choose, and record
structured data along with their comments. It was built for curators who read
the scientific literature, for example to collect the variants and phenotypes
reported in clinical case studies.

You read an article in your own browser. A sidebar opens beside it, shows the
annotations you are allowed to see, and lets you add your own.

- **Works on most pages and PDFs.** Open the sidebar with a bookmark or a
  Chromium browser extension. PDFs open in AnnCur's own viewer.
- **Finds the text again.** When a page changes, AnnCur looks for the annotated
  passage, and tells you if it cannot find it rather than guessing.
- **Shares one annotation at a time.** Each annotation has its own list of
  people and groups who may read, edit, delete or share it.
- **Holds structured data.** An annotation can carry a filled-in form, with
  terms from ontologies such as the Human Phenotype Ontology.
- **Takes suggestions from language models.** A model can propose annotations.
  Nothing becomes an annotation until a person has reviewed it.
- **Follows open standards.** The server implements the W3C [Web Annotation
  data model][model] and [protocol][protocol], and keeps everything in Postgres.

[model]: https://www.w3.org/TR/annotation-model/
[protocol]: https://www.w3.org/TR/annotation-protocol/


## Where to start

| If you want to...                     | Read                                 |
| ------------------------------------- | ------------------------------------ |
| annotate, on an AnnCur you can access | [User guide][user]                   |
| try AnnCur on your own computer       | [Try it](#try-it), below             |
| install AnnCur for other people       | [Operator guide][operator]           |
| work on the code                      | [Development guide][development]     |
| write a program that uses the API     | [OpenAPI document][openapi]          |
| find anything else                    | [All documentation](docs/README.md)  |

[user]: docs/user-guide.md
[operator]: docs/operator-guide.md
[development]: docs/development.md
[openapi]: apps/api/openapi.yaml


## Try it

You need:

- [Node](https://nodejs.org) 24 or later
- [pnpm](https://pnpm.io) 11
- [just](https://just.systems), a command runner
- [podman](https://podman.io) with its compose plugin (to use docker instead,
  see the [development guide](docs/development.md#using-docker))

From a checkout of this repository:

```bash
pnpm install
cp .env.example .env
just dev
```

`just dev` starts a database and a sign-in service in containers, sets up the
database, builds the code and runs AnnCur. The first run takes longer, because
it downloads the container images. When it settles, open
<http://localhost:3001> and sign in as `alice`, password `alice`. There is a
second user, `bob`, for trying out sharing.

To annotate something, leave that running and start a sample page in a second
terminal:

```bash
just guest
```

Open <http://127.0.0.1:5180>, press **Load the guest**, and log in from the
sidebar that appears. Then select some text and press **Annotate selection**.
For a PDF, open the viewer at <http://localhost:5174/pdf/>.

Press Ctrl-C in each terminal to stop, and run `just down` to stop the
containers. Your annotations are kept for next time.

This setup is for one computer only: its passwords are public, and browsers
will not open its sidebar on most websites. The
[operator guide](docs/operator-guide.md) covers a real installation.


## Suggested annotations

A language model can read an article and suggest annotations, such as the
individuals in a case report with their variants and phenotypes. The
suggestions go to one of your groups, whose members check each one and save or
reject it. There are three ways to run a model:

- **The sidebar's "Suggest annotations…" button**, for the page or PDF you have
  open. It uses a model your administrator has listed, often one running on
  your own computer.
- **The `anncur-suggest` skill in Claude Code**, for reading one article
  closely with a gene of interest in mind. It uses Claude, through your own
  account.
- **The `apps/suggester` command**, for many articles or scheduled runs. It
  uses any server with an OpenAI-compatible API.

[Suggested annotations](docs/suggested-annotations.md) explains how to set up
each one, and where the article's text is sent.


## How it fits together

```text
  the page you are reading                 AnnCur
 +---------------------------+            +---------------------------+
 |  article text   | sidebar |  <------>  |  API  <----->  Postgres   |
 |  + guest script |         |            |                           |
 +---------------------------+            |  management site          |
                                          +---------------------------+
```

The **guest** is a small script that runs in the page. It draws the highlights
and notices what you select. The **sidebar** is a separate application in a
frame, where you sign in, read and write. The two are kept apart so that the
page cannot see your login or the content of your annotations. The
**management site** is where you search annotations and manage groups and users.

The code is one TypeScript workspace:

| Path                  | What it is                                         |
| --------------------- | -------------------------------------------------- |
| `apps/api`            | The server                                         |
| `apps/sidebar`        | The sidebar                                        |
| `apps/web`            | The management site                                |
| `apps/pdf-viewer`     | The PDF viewer                                     |
| `apps/extension`      | The browser extension                              |
| `apps/suggester`      | The command that suggests annotations in bulk      |
| `packages/guest`      | The guest script and the bookmarklet that loads it |
| `packages/model`      | Shared types and rules, such as how text is found  |
| `packages/extract`    | Turning a model's answers into suggestions         |
| `packages/api-client` | A TypeScript client for the API                    |
| `packages/ui`         | Components the sidebar and the site share          |
| `deploy`              | The Helm chart, and the Zitadel sign-in service    |


## Status

The features planned for release 1.0 are complete: the server, the sidebar, the
PDF viewer, the management site and the browser extension. A manual test with
screen readers is still to be done; see [Accessibility](docs/accessibility.md).


## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) describes how changes are made and reviewed,
and the [development guide][development] how to run and test the code. The
reasons behind the larger design choices are in the
[decision records](docs/adr/README.md).
