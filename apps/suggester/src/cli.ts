#!/usr/bin/env node
/**
 * Suggested annotations for articles (PMC, publishers' pages, PDFs), posted for a group to
 * review in AnnCur (ADR 0037, 0038). Commands:
 *
 *   run    --pmcid … | --bioc FILE | --html FILE [--url URL] | --pdf FILE [--url URL]
 *          --profile … --endpoint URL --model NAME --group ID [--max-tokens N] [--timeout MINUTES] [--no-schema] [--chunk-chars N] [--temperature T] [--top-p P] [--reasoning-effort LEVEL]
 *          a model behind an OpenAI-compatible endpoint suggests, and the batch is posted
 *   text   --pmcid … | --bioc FILE | --html FILE [--url URL] | --pdf FILE [--url URL] [--save FILE] [--out FILE]
 *          the article as numbered passages (JSON), for an assistant to read
 *   kinds  [--profile …]
 *          the kinds of annotation and the value each takes (JSON)
 *   terms  ONTOLOGY QUERY
 *          ontology terms matching QUERY, through the API (JSON)
 *   check  DRAFT [--bioc FILE | --html FILE [--url URL] | --pdf FILE [--url URL]]
 *          a draft batch checked against the article and the profiles (JSON); exit 1 on problems
 *   summarize DRAFT [same article options as check]
 *          the whole-individual records the draft's facts add up to (JSON)
 *   resolve DRAFT [--out FILE]
 *          fill the IDs of the draft's items, such as its variants, through AnnCur's lookups,
 *          writing the draft back (or to FILE) and listing what is left for a curator under notInBatch
 *   post   DRAFT --group ID [same article options as check]
 *          check, then post the batch
 *   score  DRAFT|BATCH [--notes FILE | --annotations FILE] [same article options as check]
 *          a draft's, or a `run --dry-run` batch's, whole-individual records scored against
 *          curators' notes on its article
 *          (JSON): individuals found and missed, and agreement on variants, phenotypes and text
 *   notes  --pmcid … | --annotations FILE
 *          curators' Markdown notes on an article (ClinGen's Hypothes.is templates) read as the
 *          whole-individual records `summarize` gives, to compare a draft with (JSON)
 *
 * Every command but `text` needs --api (or ANNCUR_API), and `post` and
 * `run` the token in ANNCUR_TOKEN (or --token-env). See README.md and docs/claude-skills-plan.md.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Agent, setGlobalDispatcher } from 'undici';
import { ApiError, createApiClient, unwrap, type ApiClient } from '@anncur/api-client';
import { isReasoningEffort, outputSchema, REASONING_EFFORTS } from '@anncur/extract';
import {
  linkFieldsOf,
  summarizeIndividuals,
  type BodyProfile,
  type JsonValue,
} from '@anncur/model';
import { articleFromBioc, fetchBioc, type Article } from './bioc.ts';
import { checkDraft, type Draft } from './draft.ts';
import {
  loadProfiles,
  profileForKind,
  shortKind,
  termResolver,
  type Profiles,
} from './profiles.ts';
import { labelTerms, readNotes, type CaseValue, type ReadNotes } from './notes.ts';
import { relateTerms, scoreDraft, type IsA } from './score.ts';
import { batchesInPlace, runKey, suggestFor } from './run.ts';
import { documentKeys, savedSource, type Source } from './sources.ts';
import { State } from './state.ts';
import { LookupUnavailable, resolveDraft } from './resolve.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    api: {
      type: 'string',
      ...(process.env['ANNCUR_API'] ? { default: process.env['ANNCUR_API'] } : {}),
    },
    'token-env': { type: 'string', default: 'ANNCUR_TOKEN' },
    group: { type: 'string' },
    endpoint: { type: 'string' },
    model: { type: 'string' },
    'api-key-env': { type: 'string' },
    'max-tokens': { type: 'string' },
    timeout: { type: 'string', default: '30' },
    'no-schema': { type: 'boolean', default: false },
    'chunk-chars': { type: 'string' },
    temperature: { type: 'string' },
    'top-p': { type: 'string' },
    'reasoning-effort': { type: 'string' },
    profile: { type: 'string', multiple: true, default: [] },
    pmcid: { type: 'string', multiple: true, default: [] },
    annotations: { type: 'string' },
    notes: { type: 'string' },
    list: { type: 'string' },
    bioc: { type: 'string', multiple: true, default: [] },
    html: { type: 'string', multiple: true, default: [] },
    pdf: { type: 'string', multiple: true, default: [] },
    url: { type: 'string' },
    'bioc-url': { type: 'string' },
    save: { type: 'string' },
    out: { type: 'string' },
    instructions: { type: 'string' },
    state: { type: 'string' },
    force: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

function positiveNumber(name: 'max-tokens' | 'timeout' | 'chunk-chars'): number {
  const n = Number(values[name]);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} must be a positive number`);
  return n;
}

function between(name: 'temperature' | 'top-p', low: number, high: number): number | undefined {
  if (values[name] === undefined) return undefined;
  const n = Number(values[name]);
  if (!Number.isFinite(n) || n < low || n > high) {
    throw new Error(`--${name} must be a number from ${low} to ${high}`);
  }
  return n;
}

function required(name: keyof typeof values): string {
  const value = values[name];
  if (typeof value !== 'string' || !value) throw new Error(`--${name} is required`);
  return value;
}

function client(needsToken: boolean): ApiClient {
  const token = process.env[values['token-env']];
  if (needsToken && !token) {
    throw new Error(
      `set ${values['token-env']} to an access token with the suggestions:write scope`,
    );
  }
  return createApiClient({ baseUrl: required('api'), ...(token ? { token: () => token } : {}) });
}

async function profiles(api: ApiClient): Promise<Profiles> {
  return loadProfiles(api).catch((err: unknown) => {
    throw new Error(`could not read the profiles from ${values.api}: ${(err as Error).message}`);
  });
}

const biocOptions = () => (values['bioc-url'] ? { base: values['bioc-url'] } : {});

/** The one article a command is about: a saved page, a PDF, a BioC file, or a PMC id fetched from the service. */
async function oneArticle(pmcid?: string): Promise<{ article: Article; raw: unknown }> {
  const saved = savedSource(values);
  if (saved) return { article: (await saved()).article, raw: undefined };
  const file = values.bioc[0];
  const raw = file
    ? (JSON.parse(await readFile(file, 'utf8')) as unknown)
    : await fetchBioc((values.pmcid[0] ?? pmcid ?? '').toUpperCase(), biocOptions());
  return { article: articleFromBioc(raw), raw };
}

/** The value a kind takes in a draft: the model's view of it, with links as local ids. */
function draftValueSchema(profile: BodyProfile): unknown {
  const { valueSchema } = outputSchema(profile);
  const properties = { ...(valueSchema['properties'] as Record<string, unknown>) };
  const required = [...((valueSchema['required'] as string[] | undefined) ?? [])];
  for (const { field, link, multiple } of linkFieldsOf(profile.schema)) {
    const one = {
      type: 'string',
      pattern: '^_:[A-Za-z0-9_-]{1,64}$',
      description: `The local id of a ${link.profile} item of the same draft.`,
    };
    properties[field] = multiple
      ? { type: 'array', minItems: 1, items: one, description: 'Every one the passage is about.' }
      : one;
    const declared = (profile.schema['required'] as string[] | undefined) ?? [];
    if (declared.includes(field) && !required.includes(field)) required.unshift(field);
  }
  return { ...valueSchema, properties, required };
}

const commands: Record<string, () => Promise<number>> = {
  async text() {
    const { article, raw } = await oneArticle();
    if (values.save && raw !== undefined) await writeFile(values.save, JSON.stringify(raw));
    const text = {
      id: article.id,
      ...(article.title ? { title: article.title } : {}),
      document: article.document,
      passages: article.passages,
    };
    if (values.out) {
      await writeFile(values.out, `${JSON.stringify(text, null, 2)}\n`);
      console.error(`${article.id}: ${article.passages.length} passages in ${values.out}`);
    } else {
      print(text);
    }
    return 0;
  },

  async kinds() {
    const { all } = await profiles(client(false));
    const chosen = values.profile.length
      ? values.profile.map((k) => profileForKind(all, k))
      : all.filter((p) => {
          try {
            return profileForKind(all, p.iri) === p;
          } catch {
            return false;
          }
        });
    print(
      chosen.map((p) => ({
        kind: shortKind(p),
        iri: p.iri,
        title: p.title,
        ...(p.description ? { description: p.description } : {}),
        value: draftValueSchema(p),
      })),
    );
    return 0;
  },

  async terms() {
    const [, ontology, ...words] = positionals;
    if (!ontology || !words.length) throw new Error('usage: terms ONTOLOGY QUERY');
    const api = client(false);
    print(
      unwrap(
        await api.GET('/x/ontologies/{name}/terms', {
          params: { path: { name: ontology }, query: { q: words.join(' '), limit: 20 } },
        }),
      ),
    );
    return 0;
  },

  async check() {
    const { result } = await checked(client(false));
    print(result);
    return result.problems.length ? 1 : 0;
  },

  /** The whole-individual records the draft's facts add up to, as if every item were accepted. */
  async summarize() {
    const api = client(false);
    const { result, summaries } = await summarized(api);
    if (!summaries) {
      print(result);
      return 1;
    }
    const { individuals, unlinked } = summaries;
    print({
      individuals: individuals.map((i) => ({
        individual: i.individual,
        facts: i.facts.length,
        value: i.value,
        ...(i.errors.length ? { incomplete: i.errors.map((e) => e.message) } : {}),
      })),
      unlinked,
    });
    return 0;
  },

  /** The draft's whole-individual records against the curators' notes on its article. */
  async score() {
    const api = client(false);
    const file = positionals[1];
    if (!file) throw new Error('usage: score DRAFT|BATCH');
    const given = JSON.parse(await readFile(file, 'utf8')) as Draft | RunBatch | null;
    let draft: Pick<Draft, 'article' | 'gene'>;
    let summaries: { individuals: { individual: string; value: JsonValue }[] };
    if (given && 'document' in given) {
      // A batch from `run --dry-run`: its items were checked when the run made them.
      const article = /PMC\d+/i.exec(given.document.uri)?.[0] ?? given.document.uri;
      draft = { article };
      summaries = await summariesOf(api, given.items);
    } else if (!given || !given.items.length) {
      // Nothing found has nothing to check, and misses everyone the curators recorded.
      draft = { article: given?.article ?? '' };
      summaries = { individuals: [] };
    } else {
      const done = await summarized(api);
      if (!done.summaries) {
        print(done.result);
        return 1;
      }
      draft = done.draft;
      summaries = done.summaries;
    }
    let notes: ReadNotes;
    if (values.notes) {
      notes = JSON.parse(await readFile(values.notes, 'utf8')) as ReadNotes;
    } else {
      const annotations = values.annotations
        ? annotationsIn(await readFile(values.annotations, 'utf8'))
        : await annotationsOn(api, draft.article.toUpperCase());
      notes = readNotes(annotations);
      await labelTerms(notes, (ids) => hpoLabels(api, ids));
    }
    if (!notes.individuals.length) {
      throw new Error(
        `${draft.article}: there are no curators' notes on individuals to score against`,
      );
    }
    const score = scoreDraft(
      summaries.individuals.map((i) => ({ individual: i.individual, value: i.value as CaseValue })),
      notes,
    );
    await relateTerms(score, hpoIsA(api));
    print({ article: draft.article, ...(draft.gene ? { gene: draft.gene } : {}), ...score });
    return 0;
  },

  /** Curators' notes read as whole-individual records: from a file of annotations, or the API's for each PMC id. */
  async notes() {
    const api = values.api ? client(false) : undefined;
    const sets: { article: string; annotations: AnnotationLike[] }[] = [];
    if (values.annotations) {
      sets.push({
        article: values.annotations,
        annotations: annotationsIn(await readFile(values.annotations, 'utf8')),
      });
    }
    for (const id of values.pmcid.map((p) => p.toUpperCase())) {
      if (!api) throw new Error('--pmcid needs --api');
      sets.push({ article: id, annotations: await annotationsOn(api, id) });
    }
    if (!sets.length) throw new Error('usage: notes --pmcid … | --annotations FILE');
    const out = [];
    for (const { article, annotations } of sets) {
      const notes = readNotes(annotations);
      if (api) await labelTerms(notes, (ids) => hpoLabels(api, ids));
      out.push({ source: article, ...notes });
    }
    print(out.length === 1 ? out[0] : out);
    return 0;
  },

  /** IDs for the draft's items, such as its variants (ADR 0039); left alone where a curator must choose. */
  async resolve() {
    const file = positionals[1];
    if (!file) throw new Error('usage: resolve DRAFT [--out FILE]');
    const draft = JSON.parse(await readFile(file, 'utf8')) as Draft;
    const api = client(true);
    const { all } = await profiles(api);
    const { draft: next, outcomes } = await resolveDraft(draft, {
      profiles: all,
      resolve: async (resolver, q, context) => {
        try {
          return unwrap(
            await api.GET('/x/resolve/{resolver}', {
              params: { path: { resolver }, query: { ...context, q } },
            }),
          );
        } catch (err) {
          if (err instanceof ApiError && [401, 403, 404].includes(err.problem.status)) {
            throw new LookupUnavailable(
              `${resolver} lookup is not available at ${values.api}: ${err.problem.detail ?? err.problem.title}`,
            );
          }
          throw err instanceof ApiError ? new Error(err.problem.detail ?? err.problem.title) : err;
        }
      },
    });
    await writeFile(values.out ?? file, `${JSON.stringify(next, null, 2)}\n`);
    const count = (o: string) => outcomes.filter((x) => x.outcome === o).length;
    print({ filled: count('filled'), left: count('left'), failed: count('failed'), outcomes });
    return 0;
  },

  async post() {
    const group = required('group');
    const api = client(true);
    const { result } = await checked(api);
    if (!result.batch) {
      print(result);
      return 1;
    }
    const posted = unwrap(
      await api.POST('/x/suggestion-batches', { body: { ...result.batch, group } }),
    );
    print({ batch: posted.id, items: posted.counts.pending });
    return 0;
  },

  async run() {
    const api = client(!values['dry-run']);
    const apiKeyEnv = values['api-key-env'];
    const apiKey = apiKeyEnv ? process.env[apiKeyEnv] : undefined;
    if (apiKeyEnv && !apiKey) throw new Error(`${apiKeyEnv} is not set`);
    const maxTokens = values['max-tokens'] ? positiveNumber('max-tokens') : undefined;
    const chunkChars = values['chunk-chars'] ? positiveNumber('chunk-chars') : undefined;
    const temperature = between('temperature', 0, 2);
    const topP = between('top-p', 0, 1);
    const reasoningEffort = values['reasoning-effort'];
    if (reasoningEffort !== undefined && !isReasoningEffort(reasoningEffort))
      throw new Error(`--reasoning-effort must be one of ${REASONING_EFFORTS.join(', ')}`);
    // fetch gives up on a response whose headers take five minutes; a local model answers a long
    // chunk only when it has finished it, which can take longer.
    const timeout = positiveNumber('timeout') * 60_000;
    setGlobalDispatcher(new Agent({ headersTimeout: timeout, bodyTimeout: timeout }));
    const endpoint = {
      url: required('endpoint'),
      model: required('model'),
      ...(apiKey ? { apiKey } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      ...(values['no-schema'] ? { structuredOutput: false } : {}),
      ...(temperature === undefined ? {} : { temperature }),
      ...(topP === undefined ? {} : { topP }),
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
    const group = values['dry-run'] ? (values.group ?? '') : required('group');
    if (!values.profile.length) throw new Error('name at least one --profile, such as individual');
    const { all, validate } = await profiles(api);
    const kinds = values.profile.map((k) => profileForKind(all, k));
    const apiUrl = required('api');
    const state = await State.open(values.state);

    const ids = [...values.pmcid];
    if (values.list) {
      const listed = await readFile(values.list, 'utf8');
      ids.push(...listed.split(/\s+/).filter((l) => /^PMC\d+$/i.test(l)));
    }
    const saved = savedSource(values);
    const fromBioc = (json: unknown): Source => {
      const article = articleFromBioc(json);
      return { article, key: article.id };
    };
    const sources: (() => Promise<Source>)[] = [
      ...(saved ? [saved] : []),
      ...values.bioc.map((file) => async () => fromBioc(JSON.parse(await readFile(file, 'utf8')))),
      ...ids.map((id) => async () => fromBioc(await fetchBioc(id.toUpperCase(), biocOptions()))),
    ];
    if (!sources.length)
      throw new Error('name articles with --pmcid, --list, --bioc, --html or --pdf');

    let failures = 0;
    /** Batches of this run, which even --force does not replace. */
    const posted = new Set<string>();
    for (const load of sources) {
      let source: Source;
      try {
        source = await load();
        if (!source.article.passages.length) {
          throw new Error(`${source.article.id} has no text to read, as in a scanned PDF`);
        }
      } catch (err) {
        failures++;
        console.error(`skipped: ${(err as Error).message}`);
        continue;
      }
      const { article, key, content, guidance } = source;
      const instructions = [values.instructions?.trim(), guidance].filter(Boolean).join('\n\n');
      const run = runKey({
        apiUrl,
        group,
        endpoint,
        kinds,
        instructions,
        ...(chunkChars ? { chunkChars } : {}),
        ...(content ? { content } : {}),
      });
      if (!values.force && state.isDone(key, run)) {
        console.error(`${article.id}: done already`);
        continue;
      }
      /** Batches from other copies of the article. */
      let keep: string[] = [];
      const skip = () => {
        const twins = keep.map((batch) => `${batch} from ${state.sourceOf(batch)}`).join(', ');
        console.error(
          `${article.id}: skipped, as it would replace suggestions still to review for the same document: batch ${twins}` +
            (keep.some((batch) => posted.has(batch)) ? '' : '; --force replaces them'),
        );
      };
      try {
        if (!values['dry-run']) {
          const { batches, certain } = await batchesInPlace(documentKeys(article), {
            api,
            group,
            kinds,
          });
          keep = batches.filter((batch) => {
            const from = state.sourceOf(batch);
            return posted.has(batch) || (!values.force && from !== undefined && from !== key);
          });
          if (keep.length && (certain || state.wasRefused(key, run, keep))) {
            skip();
            continue;
          }
        }
        const outcome = await suggestFor(article, {
          api,
          group,
          endpoint,
          kinds,
          validate,
          ...(instructions ? { instructions } : {}),
          ...(chunkChars ? { chunkChars } : {}),
          keep,
          dryRun: values['dry-run'],
          onProgress: (p) => {
            if (p.done === p.total) {
              console.error(`${article.id}: ${p.kind} (${p.step} of ${p.steps}) read`);
            }
          },
        });
        const notes = [
          `${outcome.items} suggestion${outcome.items === 1 ? '' : 's'}`,
          ...(outcome.rejected
            ? [
                `${outcome.rejected} set aside (${Object.entries(outcome.setAside)
                  .map(([reason, n]) => `${n} ${reason}`)
                  .join(', ')})`,
              ]
            : []),
          ...(outcome.failures.length
            ? [
                `${outcome.failures.length} request${outcome.failures.length === 1 ? '' : 's'} failed (${[...new Set(outcome.failures)].join('; ')})`,
              ]
            : []),
          ...(outcome.aliasesDropped
            ? [`${outcome.aliasesDropped} alias${outcome.aliasesDropped === 1 ? '' : 'es'} dropped`]
            : []),
          ...(outcome.skipped.length ? [`not asked about ${outcome.skipped.join(', ')}`] : []),
        ];
        if (values['dry-run']) print(outcome.body ?? null);
        // Recorded even when incomplete, so that another copy of the article does not replace the batch.
        else await state.record(key, run, outcome.batch, { incomplete: !!outcome.failures.length });
        if (outcome.failures.length) failures++;
        if (outcome.batch) posted.add(outcome.batch);
        console.error(
          `${article.id}: ${notes.join('; ')}${outcome.batch ? `, posted as batch ${outcome.batch}` : ''}`,
        );
      } catch (err) {
        if (keep.length && err instanceof ApiError && err.problem.status === 409) {
          await state.record(key, run, undefined, { refused: keep });
          skip();
          continue;
        }
        failures++;
        console.error(`${article.id}: failed: ${(err as Error).message}`);
      }
    }
    return failures ? 1 : 0;
  },
};

/** The draft named on the command line, checked against its article and the profiles. */
type AnnotationLike = Parameters<typeof readNotes>[0][number];

/** Annotations from a file: a JSON array, search results, an AnnotationCollection, or one per line. */
function annotationsIn(text: string): AnnotationLike[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return [];
  try {
    const data = JSON.parse(trimmed) as unknown;
    if (Array.isArray(data)) return data as AnnotationLike[];
    const d = data as { items?: unknown; first?: { items?: unknown } };
    const items = d.items ?? d.first?.items;
    if (Array.isArray(items)) return items as AnnotationLike[];
    return [data as AnnotationLike];
  } catch {
    return trimmed
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as AnnotationLike);
  }
}

/** Every annotation the caller can read on a PMC article. */
async function annotationsOn(api: ApiClient, pmcid: string): Promise<AnnotationLike[]> {
  const uri = `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`;
  const all: AnnotationLike[] = [];
  for (let offset = 0; ; offset += 200) {
    let page;
    try {
      page = unwrap(await api.GET('/x/search', { params: { query: { uri, limit: 200, offset } } }));
    } catch (err) {
      if (err instanceof ApiError && err.problem.status === 403) {
        throw new Error(
          `${pmcid}: reading annotations needs a token with the annotations:read scope`,
          { cause: err },
        );
      }
      throw err;
    }
    all.push(...(page.items as AnnotationLike[]));
    if (!page.items.length || all.length >= page.total) return all;
  }
}

/** HPO ancestry, by searching for the term among the ancestor's descendants; each question asked once. */
function hpoIsA(api: ApiClient): IsA {
  const known = new Map<string, Promise<boolean>>();
  return (term, ancestor) => {
    const key = `${term} ${ancestor}`;
    let answer = known.get(key);
    if (!answer) {
      answer = api
        .GET('/x/ontologies/{name}/terms', {
          params: { path: { name: 'hp' }, query: { q: term, root: ancestor, limit: 1 } },
        })
        .then(({ data }) => data?.[0]?.id === term);
      known.set(key, answer);
    }
    return answer;
  };
}

/** HPO labels for terms the notes give only by ID. */
async function hpoLabels(api: ApiClient, ids: string[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  for (const id of ids) {
    const { data } = await api.GET('/x/ontologies/{name}/terms', {
      params: { path: { name: 'hp' }, query: { q: id, limit: 1 } },
    });
    const term = data?.[0];
    if (term?.id === id) labels.set(id, term.label);
  }
  return labels;
}

/** A batch as `run --dry-run` prints it. */
interface RunBatch {
  document: { uri: string };
  items: { id: string; body: unknown }[];
}

/** The whole-individual records batch items add up to, as if every item were accepted. */
async function summariesOf(api: ApiClient, items: readonly { id: string; body: unknown }[]) {
  const { registry } = await profiles(api);
  return summarizeIndividuals(
    items.map((i) => ({ id: i.id, body: i.body })) as Parameters<typeof summarizeIndividuals>[0],
    (body) => {
      const r = registry.validate(body);
      return r && !r.ok ? r.errors : [];
    },
  );
}

/** The whole-individual records a draft's facts add up to, as if every item were accepted; none if it has problems. */
async function summarized(api: ApiClient) {
  const { draft, result } = await checked(api);
  if (!result.batch) return { draft, result };
  return { draft, result, summaries: await summariesOf(api, result.batch.items) };
}

async function checked(api: ApiClient) {
  const file = positionals[1];
  if (!file) throw new Error(`usage: ${positionals[0]} DRAFT`);
  const draft = JSON.parse(await readFile(file, 'utf8')) as Draft;
  const { article } = await oneArticle(draft.article);
  const { all, registry } = await profiles(api);
  const result = await checkDraft(draft, article, {
    profiles: all,
    registry,
    resolveTerms: termResolver(api),
  });
  return { draft, result };
}

const command = commands[positionals[0] ?? ''];
if (!command) {
  console.error(`usage: anncur-suggester <${Object.keys(commands).join('|')}> [options]`);
  process.exit(2);
}
command().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error((err as Error).message);
    if (err instanceof ApiError && err.problem.errors?.length) {
      for (const e of err.problem.errors) console.error(`  ${e.instancePath || '/'}: ${e.message}`);
    }
    process.exit(2);
  },
);
