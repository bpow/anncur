# @anncur/suggester

Runs a language model over articles (from PubMed Central, saved pages or PDFs), away from the sidebar, and posts what it suggests to AnnCur as a suggestion batch for a group to review ([ADR 0037](../../docs/adr/0037-suggestion-batches.md)). It talks to AnnCur only through the public API, with an access token ([ADR 0038](../../docs/adr/0038-access-tokens-and-service-accounts.md)). It shares the extraction pipeline with the sidebar (`@anncur/extract`), so batches come out the same either way.

## Setting up

1. An administrator creates a service account on the site's users page, and makes it an access token there.
2. A group administrator makes the service account the group's **suggester**.
3. Keep the token in the job's secret store and pass it in `ANNCUR_TOKEN`.

## Running

```sh
ANNCUR_TOKEN=cat_… pnpm --filter @anncur/suggester suggest -- \
  --api https://anncur.example --group <group uuid> \
  --endpoint http://localhost:1234 --model qwen3 \
  --profile individual --profile case-family --profile case-phenotypes \
  --pmcid PMC1234567 --list more-ids.txt \
  --state suggester-state.json
```

- **Articles.** `--pmcid` and `--list` (whitespace-separated PMC ids) fetch each article from PMC's open-access BioC service. `--bioc file.json` reads a BioC JSON file instead. Articles outside the open-access subset are reported and skipped. `--html FILE --url URL` reads one article page saved from a browser, and `--pdf FILE [--url URL]` one PDF, as `text` does. A run takes one such file, a page or a PDF, alongside any of the others. A page is read in the encoding it declares, else as UTF-8. The model is told to ignore a page's navigation and an article's references. A file with no text, such as a scanned PDF, is reported and skipped. So is a second copy of an article, such as its saved page beside its PMC text, when the first copy's batch, from the same run or in the `--state` file, still has suggestions to review, since the second batch would replace them; `--force` replaces one from an earlier run.
- **Kinds.** `--profile` names a profile by its IRI or the end of it (`individual`, `case-family/1`). Kinds that others link to are asked about first, and the facts name the individuals from the same batch.
- **Engines.** `--endpoint` is any OpenAI-compatible server. For a hosted one, `--api-key-env NAME` sends the key in that environment variable. Every article's text goes to that endpoint, so choose it as you would for the sidebar.
- **Long answers.** Each answer may take at most `--max-tokens` tokens, reasoning included. Unset, the cap follows the chunk: 8192 tokens for reasoning plus 1.5 per character of the chunk, about 17000 for the default chunk and 44000 for a 24000-character one. A chunk whose answer reaches the cap, as a model repeating itself does, is set aside and the run goes on. A local model answers a long chunk only when it has finished it, so `--timeout` gives each request up to that many minutes (30 by default); Node's own limit is five.
- **Reasoning models.** The request carries each kind's JSON Schema, which the server enforces. Some servers enforce it from the first token, so a reasoning model cannot think first and answers that it found nothing; qwen4-35b-a3b in LM Studio does. `--no-schema` leaves the schema out of the request, and the prompt still describes it.
- **Sampling.** Requests ask for temperature 0, so the same chunk gets the same answer. Some reasoning models loop at 0, repeating a line of their thinking until the answer reaches the cap; `--temperature` and `--top-p` set the sampling their makers recommend instead, such as 1.0 and 0.95 for Gemma 4. Answers then vary from run to run.
- **Thinking.** `--reasoning-effort` sets how long a reasoning model thinks before answering: `none`, `minimal`, `low`, `medium`, `high` or `xhigh`, sent as `reasoning_effort`. Unset, the model thinks as long as its server's default, which for qwen3.8-27b in LM Studio is `xhigh`. Models offer different levels, and LM Studio lists each model's under `capabilities.reasoning` in `GET /api/v1/models`. With `none`, answers are faster and shorter, the server can enforce the schema again, and temperature 0 no longer risks a model looping in its thinking; how much the answers lose is what an evaluation run measures.
- **Chunks.** The text goes to the model in chunks of at most `--chunk-chars` characters (6000 by default, about 1500 tokens). A model with a long context does better with larger chunks: fewer passages are cut off from the individual they are about. When an article still spans several chunks, each later chunk is told which individuals the earlier ones found, with where each was found, so that the same person is not suggested again (ADR 0048).
- **Failed requests.** When the endpoint fails on some requests, with an HTTP error or a dropped connection, the run goes on and posts what the others found. The log says how many failed and why, the `--state` file records the article as incomplete, and the command exits with 1, so the next run reads the article again and replaces the batch's pending items. If every request fails, nothing is posted.
- **State.** `--state` records which articles a run has posted, so an interrupted or nightly run picks up where it stopped. Changing the API destination, group, model endpoint, profiles, guidance, model or prompt runs an article again; `--force` runs it regardless. A saved page or PDF is recorded by its URL with its content, so a changed file runs again, and so does going back to an earlier version. The batch's rerun key replaces the pending items of the previous run with the same kinds, whatever the guidance, while decided items stay. Older state files remain readable; their first run with the new fingerprint processes the articles again.
- **Trying it out.** `--dry-run` prints each batch instead of posting it, second copies included, and needs no token if the deployment's profiles are public.

Scheduling is the caller's choice: run it from cron or a Kubernetes CronJob, away from peak times.

## Commands for an assistant

The `anncur-suggest` skill (`.claude/skills/anncur-suggest`) has Claude Code write a draft batch itself, instead of a model behind an endpoint. These commands support it (`docs/claude-skills-plan.md`):

| Command | Does |
| --- | --- |
| `text --pmcid … \| --bioc FILE \| --html FILE --url URL \| --pdf FILE [--url URL]` | The article as numbered passages, after its `id` (PMC id, else DOI, else URL or PDF fingerprint). `--html` reads an article page saved from a browser: a publisher's, or PMC's for articles PMC will not serve as text. `--pdf` reads a PDF, one scope per page as AnnCur's PDF viewer renders it, so the batch's targets name their page. |
| `kinds [--profile …]` | The kinds of annotation and the value each takes. |
| `terms ONTOLOGY QUERY` | Ontology terms matching the query. |
| `check DRAFT` | The draft checked against the article and the profiles: quotes verbatim, terms resolved, values valid, links sound. |
| `summarize DRAFT` | The whole-individual records the draft's facts add up to. |
| `resolve DRAFT [--out FILE]` | Looks up the IDs of the draft's items through AnnCur's lookups (ADR 0039), such as the Allele Registry, ClinVar and gnomAD IDs of its case variants, and writes the draft back. It fills IDs, with `idSource: "looked up"`, only from a candidate the lookup marks `autoFill`: for a variant, a single registered allele with nothing wrong, and, where no transcript or version was given, only when the article's protein change confirms the MANE Select one. For every other item it adds a line under `notInBatch` with the candidates and what the lookup found. Needs the token. |
| `post DRAFT --group ID` | Check, then post. The batch replaces the pending items of the last one posted for the same `gene` and kinds, not those for other genes. |
| `notes --pmcid … \| --annotations FILE` | Curators' Markdown notes on an article, written with ClinGen's Hypothes.is templates, read as the whole-individual records `summarize` gives, to compare a draft or a run with. Family and group notes come separately, and an individual's "same as group" or "see family" takes the value from that note when the article has only one. `--pmcid` reads the annotations through the API, which needs a token with the `annotations:read` scope; `--annotations` reads an exported file. With `--api`, HPO terms written as bare IDs get their labels. |
| `score DRAFT\|BATCH [--notes FILE \| --annotations FILE]` | A draft's, or a `run --dry-run` batch's, whole-individual records scored against the curators' notes on its article: which individuals were found, missed or added, and, for those found, precision and recall of their variants and HPO terms and how far their text fields agree. Individuals are paired by the article's label for them and by their variants and phenotypes; variants match on a CAID or ClinVar ID, the cDNA change or, failing that, the protein change. HPO terms match on their IDs; a curator's term and the draft's that lie on the same branch at different depths ("Muscle weakness" for "Proximal muscle weakness") are listed as related, with whether the draft's is broader or narrower, and counted in separate lenient precision and recall. Siblings are not related. The notes come from `--notes` (the output of `notes`), `--annotations`, or through the API for the draft's article. |

`ANNCUR_API` may stand in for `--api`.

## What is sent

- **To the model:** the article's text, and each kind's schema.
- **To AnnCur's lookups** (`resolve` only): each variant's text and gene symbol, which the API passes on to the ClinGen Allele Registry and VariantValidator.
- **To AnnCur:** the PMC and DOI URLs that identify the document, each suggestion's quote (a `TextQuoteSelector`, with no character offsets, since PMC's text does not match the curator's page offset for offset), and its value. The article's text is not sent.
