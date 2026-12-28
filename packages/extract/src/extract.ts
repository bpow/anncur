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
import { mentions } from './aliases.js';
import { chunkText, type Chunk, type ChunkOptions } from './chunk.js';
import {
  AnswerTimedOut,
  AnswerTooLong,
  EndpointError,
  complete,
  completionRequest,
  readAnswer,
  type Endpoint,
  type RawSuggestion,
} from './endpoint.js';
import { locateQuote } from './locate.js';
import {
  PROMPT_VERSION,
  buildMessages,
  repairMessages,
  type ChatMessage,
  type Invalid,
} from './prompt.js';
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
  /** The other names the document uses for it (ADR 0052). */
  aliases?: readonly string[];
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
  | 'failed'
  | 'unparseable'
  | 'too-long'
  | 'timed-out'
  | 'too-short'
  | 'not-found'
  | 'ambiguous'
  | 'invalid';

export interface Rejection {
  scope: string;
  reason: RejectionReason;
  quote?: string;
  value?: unknown;
  errors?: readonly ValidationError[];
  /** What the endpoint said, for a chunk that `failed`. */
  message?: string;
}

export interface ExtractionResult {
  suggestions: Suggestion[];
  rejected: Rejection[];
}

/** Every chunk's request failed, so the endpoint is the problem; carries the first failure's message. */
export class AllChunksFailed extends EndpointError {
  constructor(
    first: EndpointError,
    readonly rejected: readonly Rejection[],
  ) {
    super(first.message, first.status);
  }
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
  // A model may name an individual by one of its other names; a label still wins over an alias.
  for (const l of links)
    for (const a of l.aliases ?? []) if (!linkByLabel.has(a)) linkByLabel.set(a, l.id);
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
  let failed = 0;
  let firstFailure: EndpointError | undefined;
  let done = 0;

  type Failure = 'too-long' | 'timed-out' | EndpointError;
  const isFailure = (sent: { content: string } | Failure): sent is Failure =>
    typeof sent === 'string' || sent instanceof EndpointError;

  async function send(job: Job, messages: ChatMessage[]): Promise<{ content: string } | Failure> {
    const request = completionRequest(endpoint, messages, schema, job.chunk.text.length);
    let content: string;
    try {
      content = await complete(endpoint, request, {
        ...(options.fetch ? { fetch: options.fetch } : {}),
        signal: controller.signal,
      });
    } catch (err) {
      controller.signal.throwIfAborted();
      // At temperature 0 asking again would run on the same way; the other chunks still count.
      if (err instanceof AnswerTooLong) return 'too-long';
      if (err instanceof AnswerTimedOut) return 'timed-out';
      if (err instanceof EndpointError) return err;
      throw err;
    }
    // An endpoint may answer after the caller gave up; its answer no longer counts.
    controller.signal.throwIfAborted();
    return { content };
  }

  interface Answer {
    messages: ChatMessage[];
    content: string;
    suggestions: RawSuggestion[];
  }

  /** The chunk's answer; one that cannot be read is sent back once to be fixed (ADR 0054). */
  async function ask(job: Job): Promise<Answer | Failure | 'unparseable'> {
    // Everyone, marking those this chunk names (ADR 0052): a table may give its rows only a
    // number, so a chunk can be about individuals it never names.
    const messages = buildMessages({
      profile,
      valueSchema,
      chunk: job.chunk.text,
      part: job.part,
      parts: job.parts,
      instructions: input.instructions,
      linked: link !== undefined,
      linkedTo: links.map((l) => ({
        name: l.label,
        quote: l.quote,
        ...(l.aliases?.length ? { aliases: l.aliases } : {}),
        ...([l.label, ...(l.aliases ?? [])].some((n) => mentions(job.chunk.text, n))
          ? { named: true }
          : {}),
      })),
      ...(input.carryForward ? { found: [...earlier] } : {}),
    });
    const first = await send(job, messages);
    if (isFailure(first)) return first;
    const answer = readAnswer(first.content);
    if ('suggestions' in answer) return { messages, ...first, ...answer };
    const second = await send(job, repairMessages(messages, first.content, answer));
    if (isFailure(second)) return second;
    const repaired = readAnswer(second.content);
    // A later repair of values goes on as though the fixed answer had been the first.
    return 'suggestions' in repaired ? { messages, ...second, ...repaired } : 'unparseable';
  }

  async function run(index: number): Promise<void> {
    const job = jobs[index] as Job;
    const key = job.scope.key;
    const answer = await ask(job);
    if (answer instanceof EndpointError) {
      failed++;
      firstFailure ??= answer;
      rejected.push({ scope: key, reason: 'failed', message: answer.message });
      return;
    }
    if (typeof answer === 'string') {
      rejected.push({ scope: key, reason: answer });
      return;
    }
    const invalid = await accept(job, answer.suggestions);
    if (!invalid.length) return;
    const fixed = await send(
      job,
      repairMessages(answer.messages, answer.content, { invalid: invalid.map((i) => i.item) }),
    );
    const repaired = isFailure(fixed) ? undefined : readAnswer(fixed.content);
    // Only corrections count: the repair turn is not a second reading of the chunk.
    const asked = new Set(invalid.map((i) => i.item.quote));
    const suggestions =
      repaired && 'suggestions' in repaired
        ? repaired.suggestions.filter((s) => asked.has(s.quote))
        : [];
    const quotes = new Set(suggestions.map((s) => s.quote));
    // A suggestion the repair leaves out stays set aside for what was wrong with it.
    for (const i of invalid) if (!quotes.has(i.item.quote)) rejected.push(i.rejection);
    for (const i of await accept(job, suggestions)) rejected.push(i.rejection);
  }

  /** Anchor and validate a chunk's suggestions, keeping those that pass; returns those whose value failed. */
  async function accept(
    job: Job,
    suggestions: readonly RawSuggestion[],
  ): Promise<{ item: Invalid; rejection: Rejection }[]> {
    const key = job.scope.key;
    const invalid: { item: Invalid; rejection: Rejection }[] = [];
    for (const raw of suggestions) {
      const located = locateQuote(job.view, raw.quote, job.chunk);
      if (!located.ok) {
        rejected.push({ scope: key, reason: located.reason, quote: raw.quote, value: raw.value });
        continue;
      }
      const pruned = prune(raw.value) ?? {};
      const own = structuredClone(pruned);
      let unknown: string[] = [];
      let unlinked = false;
      if (link && typeof pruned === 'object' && !Array.isArray(pruned)) {
        const record = pruned as Record<string, unknown>;
        const labels = linkedIris(record[link.field]);
        unknown = labels.filter((l) => !linkByLabel.has(l));
        // A label that names nothing is dropped; with none left, validation rejects the suggestion.
        const ids = [...new Set(labels.flatMap((l) => linkByLabel.get(l) ?? []))];
        delete record[link.field];
        if (ids.length) record[link.field] = link.multiple ? ids : ids[0];
        unlinked = !ids.length;
      }
      const resolved = await resolveOntologyFields(pruned, ontologyFields, options.resolveTerms);
      const value = resolved.value as JsonValue;
      const errors = options.validate({ type: 'StructuredBody', profile: profile.iri, value });
      if (errors.length) {
        // The validator sees the value with unknown labels dropped, so it reports the field as
        // missing; the model, whose value has the field, is told which labels named no one.
        const told =
          link && unknown.length
            ? [
                ...unknown.map((l) => ({
                  instancePath: `/value/${link.field}`,
                  message: `${JSON.stringify(l)} is not one of the listed labels: ${links.map((t) => JSON.stringify(t.label)).join(', ')}`,
                })),
                ...errors.filter((e) => !(unlinked && e.instancePath === '/value')),
              ]
            : errors;
        invalid.push({
          item: { quote: raw.quote, value: own, errors: told },
          rejection: { scope: key, reason: 'invalid', quote: raw.quote, value, errors },
        });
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
    return invalid;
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
    if (firstFailure && failed === jobs.length) throw new AllChunksFailed(firstFailure, rejected);
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
  return {
    suggestions: found.sort((a, b) => a.order - b.order).map((f) => f.suggestion),
    rejected,
  };
}

export { EndpointError, stableStringify };
