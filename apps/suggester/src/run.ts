/**
 * One article through the model and into AnnCur as a suggestion batch for
 * a group (ADR 0037), through the public API and an access token
 * (ADR 0038). The engine never reads annotations: facts link only to the
 * individuals suggested in the same batch.
 */
import { stableStringify } from '@anncur/model';
import { createHash } from 'node:crypto';
import { unwrap, type ApiClient, type SuggestionItemInput } from '@anncur/api-client';
import {
  DEFAULT_MAX_CHARS,
  PROMPT_VERSION,
  completionsUrl,
  extractBatch,
  type BatchProgress,
  type Endpoint,
  type RejectionReason,
} from '@anncur/extract';
import type { BodyProfile, StructuredBody } from '@anncur/model';
import { selectorFor, type Article } from './bioc.ts';
import { rerunKey, termResolver } from './profiles.ts';

export const ENGINE_NAME = 'anncur-suggester';
export const ENGINE_VERSION = '0.1.0';

export interface RunConfig {
  api: ApiClient;
  group: string;
  endpoint: Endpoint;
  /** The kinds to ask about, and how to check a value against its profile. */
  kinds: BodyProfile[];
  validate: (body: StructuredBody) => readonly { instancePath: string; message: string }[];
  instructions?: string;
  /** Batches that this one must not replace; the server answers 409 if it would (ADR 0051). */
  keep?: readonly string[];
  /** The longest chunk of text one request carries, in characters; the pipeline's default when unset. */
  chunkChars?: number;
  /** Print the batch instead of posting it. */
  dryRun?: boolean;
  fetch?: typeof fetch;
  onProgress?: (progress: BatchProgress) => void;
}

export interface RunOutcome {
  items: number;
  rejected: number;
  /** How many were set aside for each reason. */
  setAside: Partial<Record<RejectionReason, number>>;
  /** What the endpoint said for each request that failed; the article was not read in full. */
  failures: string[];
  skipped: string[];
  /** Aliases taken off individuals because they did not occur, were shared or said too little (ADR 0052). */
  aliasesDropped: number;
  /** The posted batch, or in a dry run the batch that would have been. */
  batch?: string;
  body?: unknown;
}

/** Resume only when both the destination and the inputs that affect a run still match. */
export function runKey(
  config: Pick<RunConfig, 'group' | 'endpoint' | 'kinds' | 'instructions' | 'chunkChars'> & {
    apiUrl: string;
    content?: string;
  },
): string {
  const identity = {
    api: new URL(config.apiUrl).href.replace(/\/+$/, ''),
    group: config.group.toLowerCase(),
    endpoint: new URL(completionsUrl(config.endpoint)).href,
    model: config.endpoint.model,
    // Unset, the cap follows each chunk's length, which chunkChars already identifies.
    maxTokens: config.endpoint.maxTokens ?? null,
    structuredOutput: config.endpoint.structuredOutput !== false,
    // Only when set, so that runs from before these options keep their checkpoints.
    ...(config.endpoint.temperature ? { temperature: config.endpoint.temperature } : {}),
    ...(config.endpoint.topP === undefined ? {} : { topP: config.endpoint.topP }),
    ...(config.endpoint.reasoningEffort
      ? { reasoningEffort: config.endpoint.reasoningEffort }
      : {}),
    profiles: [...config.kinds]
      .sort((a, b) => (a.iri < b.iri ? -1 : a.iri > b.iri ? 1 : 0))
      .map((p) => ({
        iri: p.iri,
        title: p.title,
        description: p.description ?? '',
        schema: p.schema,
      })),
    instructions: config.instructions?.trim() ?? '',
    chunkChars: config.chunkChars ?? DEFAULT_MAX_CHARS,
    prompt: PROMPT_VERSION,
    engine: ENGINE_VERSION,
    ...(config.content ? { content: config.content } : {}),
  };
  return `run-${createHash('sha256').update(stableStringify(identity)).digest('hex')}`;
}

/** A normalized URI as the API takes it in a query, where a DOI's `<`, `[` or `%` is not valid. */
function queryUri(uri: string): string {
  if (!uri.startsWith('doi:')) return uri.replace(/[[\]|^`\\]/g, encodeURIComponent);
  // The server decodes a doi.org link, and only that.
  return `doi:https://doi.org/${uri.slice(4).split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * The batches with items to review that one for these kinds may replace,
 * by the documents `uris` lead to. It is `certain` to when the article's
 * own address, the first, leads to any: that address picks the document.
 */
export async function batchesInPlace(
  uris: readonly string[],
  { api, group, kinds }: Pick<RunConfig, 'api' | 'group' | 'kinds'>,
): Promise<{ batches: string[]; certain: boolean }> {
  const key = rerunKey(kinds);
  const found = new Set<string>();
  for (const [i, uri] of uris.entries()) {
    const { items } = unwrap(
      await api.GET('/x/suggestion-batches', {
        params: { query: { group, uri: queryUri(uri), pending: true, limit: 200 } },
      }),
    );
    for (const b of items) if (b.engine.name === ENGINE_NAME && b.key === key) found.add(b.id);
    if (i === 0 && items.length) return { batches: [...found], certain: true };
  }
  return { batches: [...found], certain: false };
}

export async function suggestFor(article: Article, config: RunConfig): Promise<RunOutcome> {
  const result = await extractBatch(
    {
      scopes: article.scopes,
      profiles: config.kinds,
      ...(config.instructions ? { instructions: config.instructions } : {}),
    },
    config.endpoint,
    {
      validate: config.validate,
      resolveTerms: termResolver(config.api),
      ...(config.chunkChars ? { chunking: { maxChars: config.chunkChars } } : {}),
      ...(config.fetch ? { fetch: config.fetch } : {}),
      ...(config.onProgress ? { onProgress: config.onProgress } : {}),
    },
  );
  const outcome: RunOutcome = {
    items: result.items.length,
    rejected: result.rejected,
    setAside: result.setAside,
    failures: result.failures,
    skipped: result.skipped,
    aliasesDropped: result.aliasesDropped.length,
  };
  if (!result.items.length) return outcome;
  // Only the quote: offsets in PMC's text say nothing about the page a curator reads.
  const items: SuggestionItemInput[] = result.items.map((i) => ({
    id: i.id,
    selector: selectorFor(i.scope, i.selectors.quote) as SuggestionItemInput['selector'],
    body: { type: 'StructuredBody', profile: i.profile, value: i.value },
  }));
  const body = {
    group: config.group,
    document: article.document,
    engine: {
      name: ENGINE_NAME,
      version: `${ENGINE_VERSION} / prompt ${PROMPT_VERSION}`,
      nickname: `${config.endpoint.model} / prompt ${PROMPT_VERSION}`,
    },
    key: rerunKey(config.kinds),
    ...(config.keep?.length ? { keep: [...config.keep] } : {}),
    items,
  };
  if (config.dryRun) return { ...outcome, body };
  const batch = unwrap(await config.api.POST('/x/suggestion-batches', { body }));
  return { ...outcome, batch: batch.id };
}
