/**
 * The suggestion pipeline (docs/extraction-plan.md, section 3): scope texts
 * and a profile in; suggestions out, each a quote that occurs verbatim in
 * its scope, described as the guest would describe it, with a value that
 * validates against the profile. Everything the model returned that did not
 * make it is listed as a rejection with its reason.
 */
import {
  describeRange,
  linkedIris,
  stableStringify,
  utf16ToCodePoint,
  type Agent,
  type BodyProfile,
  type JsonValue,
  type StructuredBody,
  type TextSelectors,
  type ValidationError,
} from '@anncur/model';
import { chunkText, type Chunk, type ChunkOptions } from './chunk.js';
import {
  AnswerTimedOut,
  AnswerTooLong,
  EndpointError,
  complete,
  completionRequest,
  parseAnswer,
  type Endpoint,
  type RawSuggestion,
} from './endpoint.js';
import { locateQuote } from './locate.js';
import { PROMPT_VERSION, buildMessages } from './prompt.js';
import { outputSchema } from './schema.js';
import { resolveOntologyFields, type ResolveTerms } from './terms.js';
import { buildView, type ScopeView } from './view.js';

/** One text-model scope: a page's body, or one PDF page. */
export interface ScopeText {
  /** Opaque to the pipeline; returned on each suggestion so the caller can build its target. */
  key: string;
  /** The scope's normalized text (text model, sections 4–7). */
  text: string;
  /** Code point offsets where blocks begin (`blockStarts`), for the model's view only. */
  blockStarts?: readonly number[];
}

export interface ExtractionInput {
  scopes: readonly ScopeText[];
  profile: BodyProfile;
  /** The curator's guidance, added to every request. */
  instructions?: string;
  /**
   * For a profile with a link field (ADR 0035): the annotations it may name.
   * The model picks one by label, and the suggestion gets its IRI.
   */
  links?: readonly LinkTarget[];
  /**
   * Read the chunks in order, telling each what the earlier ones found and asking for new items
   * only (ADR 0048). For a kind others link to, so that one individual is not suggested once per
   * chunk.
   */
  carryForward?: boolean;
}

export interface LinkTarget {
  id: string;
  label: string;
  /** The passage the target was found at, so that the model can recognize it elsewhere. */
  quote?: string;
}

export interface Suggestion {
  /** `urn:uuid:` identifier, for highlighting before anything is saved. */
  id: string;
  scope: string;
  selectors: TextSelectors;
  value: JsonValue;
  /** Labels in ontology fields that the lookup did not match. */
  unresolvedTerms: string[];
  /** The body's creator and creation time when the curator accepts it (ADR 0034). */
  creator: Agent;
  created: string;
}

export type RejectionReason =
  'unparseable' | 'too-long' | 'timed-out' | 'too-short' | 'not-found' | 'ambiguous' | 'invalid';

export interface Rejection {
  scope: string;
  reason: RejectionReason;
  quote?: string;
  value?: unknown;
  errors?: readonly ValidationError[];
}

export interface ExtractionResult {
  suggestions: Suggestion[];
  rejected: Rejection[];
}

export interface ExtractOptions {
  /** Validation errors for a body of the profile; the caller's `ProfileRegistry`. */
  validate: (body: StructuredBody) => readonly ValidationError[];
  resolveTerms?: ResolveTerms;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** Requests in flight at once. Default 2: a local GPU serves one at a time anyway. */
  concurrency?: number;
  chunking?: ChunkOptions;
  /** Called after each chunk with how many are done and how many there are. */
  onProgress?: (done: number, total: number) => void;
  now?: () => Date;
}

export const GENERATOR_NAME = 'anncur-extract';

/** The body creator recorded for a suggestion from `model` (ADR 0034). */
export function softwareAgent(model: string): Agent {
  return {
    type: 'Software',
    name: GENERATOR_NAME,
    nickname: `${model} / prompt ${PROMPT_VERSION}`,
  };
}

interface Job {
  scope: ScopeText;
  view: ScopeView;
  chunk: Chunk;
  /** 1-based position of the chunk in its scope, and the scope's number of chunks. */
  part: number;
  parts: number;
}

/** Drop empty strings, nulls and empty arrays and objects, which models use for "not stated". */
function prune(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(prune).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .map(([k, v]) => [k, prune(v)] as const)
      .filter(([, v]) => v !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  if (value === null) return undefined;
  if (typeof value === 'string') return value.trim() ? value.trim() : undefined;
  return value;
}

function randomUrn(): string {
  return `urn:uuid:${globalThis.crypto.randomUUID()}`;
}

export async function extract(
  input: ExtractionInput,
  endpoint: Endpoint,
  options: ExtractOptions,
): Promise<ExtractionResult> {
  options.signal?.throwIfAborted();
  const { profile } = input;
  const links = input.links ?? [];
  const { schema, valueSchema, ontologyFields, link } = outputSchema(
    profile,
    links.map((l) => l.label),
  );
  if (link && !links.length) {
    throw new Error(`${profile.title} links to other annotations; there are none to link to`);
  }
  const linkByLabel = new Map(links.map((l) => [l.label, l.id]));
  const jobs: Job[] = input.scopes.flatMap((scope) => {
    const view = buildView(scope.text, scope.blockStarts);
    const chunks = chunkText(view.text, options.chunking);
    return chunks.map((chunk, i) => ({ scope, view, chunk, part: i + 1, parts: chunks.length }));
  });

  const controller = new AbortController();
  const abort = (): void => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  const created = (options.now?.() ?? new Date()).toISOString();
  const creator = softwareAgent(endpoint.model);
  const seen = new Set<string>();
  const found: { order: number; suggestion: Suggestion }[] = [];
  // What earlier chunks found, in the order they found it, for a kind read with carryForward.
  const earlier: { name: string; quote: string }[] = [];
  const rejected: Rejection[] = [];
  let done = 0;

  async function ask(
    job: Job,
  ): Promise<RawSuggestion[] | 'unparseable' | 'too-long' | 'timed-out'> {
    const messages = buildMessages({
      profile,
      valueSchema,
      chunk: job.chunk.text,
      part: job.part,
      parts: job.parts,
      instructions: input.instructions,
      linked: link !== undefined,
      linkedTo: links.map((l) => ({ name: l.label, quote: l.quote })),
      ...(input.carryForward ? { found: [...earlier] } : {}),
    });
    const request = completionRequest(endpoint, messages, schema, job.chunk.text.length);
    for (let attempt = 0; attempt < 2; attempt++) {
      let content: string;
      try {
        content = await complete(endpoint, request, {
          ...(options.fetch ? { fetch: options.fetch } : {}),
          signal: controller.signal,
        });
      } catch (err) {
        // At temperature 0 asking again would run on the same way; the other chunks still count.
        if (err instanceof AnswerTooLong) return 'too-long';
        if (err instanceof AnswerTimedOut) return 'timed-out';
        throw err;
      }
      // An endpoint may answer after the caller gave up; its answer no longer counts.
      controller.signal.throwIfAborted();
      const answer = parseAnswer(content);
      if (answer) return answer;
    }
    return 'unparseable';
  }

  async function run(index: number): Promise<void> {
    const job = jobs[index] as Job;
    const key = job.scope.key;
    const answer = await ask(job);
    if (typeof answer === 'string') {
      rejected.push({ scope: key, reason: answer });
      return;
    }
    for (const raw of answer) {
      const located = locateQuote(job.view, raw.quote, job.chunk);
      if (!located.ok) {
        rejected.push({ scope: key, reason: located.reason, quote: raw.quote, value: raw.value });
        continue;
      }
      const pruned = prune(raw.value) ?? {};
      if (link && typeof pruned === 'object' && !Array.isArray(pruned)) {
        const record = pruned as Record<string, unknown>;
        // A label that names nothing is dropped; with none left, validation rejects the suggestion.
        const ids = [
          ...new Set(linkedIris(record[link.field]).flatMap((l) => linkByLabel.get(l) ?? [])),
        ];
        delete record[link.field];
        if (ids.length) record[link.field] = link.multiple ? ids : ids[0];
      }
      const resolved = await resolveOntologyFields(pruned, ontologyFields, options.resolveTerms);
      const value = resolved.value as JsonValue;
      const errors = options.validate({ type: 'StructuredBody', profile: profile.iri, value });
      if (errors.length) {
        rejected.push({ scope: key, reason: 'invalid', quote: raw.quote, value, errors });
        continue;
      }
      const source = job.view.source;
      const range = {
        start: utf16ToCodePoint(source, located.start),
        end: utf16ToCodePoint(source, located.end),
      };
      const dedupe = `${key}\n${range.start}\n${range.end}\n${stableStringify(value)}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      if (input.carryForward) earlier.push({ name: stableStringify(value), quote: raw.quote });
      found.push({
        order: input.scopes.indexOf(job.scope) * 1e9 + range.start,
        suggestion: {
          id: randomUrn(),
          scope: key,
          selectors: describeRange(source, range),
          value,
          unresolvedTerms: resolved.unresolved,
          creator,
          created,
        },
      });
    }
  }

  try {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < jobs.length) {
        const index = next++;
        await run(index);
        options.onProgress?.(++done, jobs.length);
      }
    };
    // Carrying forward needs each chunk to finish before the next one starts.
    const concurrency = input.carryForward ? 1 : Math.max(1, options.concurrency ?? 2);
    const workers = Array.from({ length: concurrency }, worker);
    await Promise.all(workers).catch((err: unknown) => {
      controller.abort(err);
      throw err;
    });
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
  return {
    suggestions: found.sort((a, b) => a.order - b.order).map((f) => f.suggestion),
    rejected,
  };
}

export { EndpointError, stableStringify };
