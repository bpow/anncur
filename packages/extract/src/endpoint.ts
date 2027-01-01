/**
 * The OpenAI-compatible chat completions call (ADR 0032). Plain `fetch`, no
 * SDK. The sidebar sends no credential: its endpoint is one the deployment
 * configured, and its CSP lets it reach no other. A program outside the
 * browser, such as the bulk suggester, may send an API key.
 */
import type { JsonSchema } from '@anncur/model';
import { DEFAULT_MAX_CHARS } from './chunk.js';
import type { ChatMessage } from './prompt.js';

export interface Endpoint {
  /** Base URL, for example `http://localhost:11434`; `/v1/chat/completions` is appended. */
  url: string;
  model: string;
  /** Sent as a bearer token, for a hosted endpoint; never set in a browser. */
  apiKey?: string;
  /** The most tokens one answer may take, reasoning included; `answerCap` of the chunk's length when unset. */
  maxTokens?: number;
  /**
   * False leaves the schema out of the request, so the server does not enforce it; the prompt
   * still describes it. Some servers enforce a schema from the first token, which leaves a
   * reasoning model no room to think, and it answers that it found nothing.
   */
  structuredOutput?: boolean;
  /**
   * 0 when unset, so that the same chunk gets the same answer. Some reasoning models loop at 0,
   * repeating a line of their thinking until the cap; their makers recommend sampling instead.
   */
  temperature?: number;
  /** Nucleus sampling, sent only when set. */
  topP?: number;
  /**
   * How long a reasoning model thinks before answering, sent only when set; `none` asks it to
   * answer straight away. Models offer different levels: LM Studio lists each one's.
   */
  reasoningEffort?: ReasoningEffort;
}

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export function isReasoningEffort(value: string): value is ReasoningEffort {
  return (REASONING_EFFORTS as readonly string[]).includes(value);
}

const REASONING_TOKENS = 8192;
const TOKENS_PER_CHAR = 1.5;

/**
 * The most tokens an answer about a chunk of `chars` characters may take, when the endpoint sets
 * no cap: room for a reasoning model's thinking, and more for a longer chunk, whose answer
 * reasons about and records more of it. Without a cap, a model that starts repeating itself at
 * temperature 0 writes until its context is full, which on a local model can take most of an hour.
 */
export function answerCap(chars: number): number {
  return REASONING_TOKENS + Math.ceil(chars * TOKENS_PER_CHAR);
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature: number;
  top_p?: number;
  reasoning_effort?: ReasoningEffort;
  max_tokens: number;
  stream: false;
  response_format?: {
    type: 'json_schema';
    json_schema: { name: string; strict: boolean; schema: JsonSchema };
  };
}

export class EndpointError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/** The endpoint stopped the answer at the request's `max_tokens`, so what it sent is incomplete. */
export class AnswerTooLong extends EndpointError {}

/** The answer took longer than the caller's fetch would wait: the model is still on it, or looping. */
export class AnswerTimedOut extends EndpointError {}

// Node's fetch gives up on a response whose headers or body take too long, with these codes.
const TIMEOUTS = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

function causeOf(err: unknown): { code?: unknown; message?: unknown } | undefined {
  return (err as { cause?: { code?: unknown; message?: unknown } } | undefined)?.cause;
}

const timedOut = (err: unknown) => TIMEOUTS.has(String(causeOf(err)?.code));

/** Why a request failed, as `fetch` reports it: Node puts the reason, such as a timeout, in `cause`. */
function failure(err: unknown): string {
  const message = (err as Error).message;
  const cause = causeOf(err);
  const reason = cause?.code ?? cause?.message;
  return typeof reason === 'string' && !message.includes(reason)
    ? `${message} (${reason})`
    : message;
}

export function completionsUrl(endpoint: Endpoint): string {
  return `${endpoint.url.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1/chat/completions`;
}

export function completionRequest(
  endpoint: Endpoint,
  messages: ChatMessage[],
  schema: JsonSchema,
  /** The length of the chunk the messages carry, which sets the answer cap when the endpoint has none. */
  chunkChars: number = DEFAULT_MAX_CHARS,
): CompletionRequest {
  return {
    model: endpoint.model,
    messages,
    temperature: endpoint.temperature ?? 0,
    ...(endpoint.topP === undefined ? {} : { top_p: endpoint.topP }),
    ...(endpoint.reasoningEffort ? { reasoning_effort: endpoint.reasoningEffort } : {}),
    max_tokens: endpoint.maxTokens ?? answerCap(chunkChars),
    stream: false,
    ...(endpoint.structuredOutput === false
      ? {}
      : {
          // Not strict: strict mode demands every property be required, which profiles' optional fields are not.
          response_format: {
            type: 'json_schema' as const,
            json_schema: { name: 'suggestions', strict: false, schema },
          },
        }),
  };
}

/** Send one request and return the message content. */
export async function complete(
  endpoint: Endpoint,
  request: CompletionRequest,
  options: { fetch?: typeof fetch; signal?: AbortSignal | undefined } = {},
): Promise<string> {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  let response: Response;
  try {
    response = await fetchImpl(completionsUrl(endpoint), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      body: JSON.stringify(request),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    if (timedOut(err))
      throw new AnswerTimedOut(`${endpoint.url} did not answer in time: ${failure(err)}`);
    throw new EndpointError(`could not reach ${endpoint.url}: ${failure(err)}`);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new EndpointError(
      `${endpoint.url} answered ${response.status}${detail ? `: ${detail}` : ''}`,
      response.status,
    );
  }
  const body = (await response.json().catch((err: unknown) => {
    if (timedOut(err)) {
      throw new AnswerTimedOut(
        `${endpoint.url} did not finish its answer in time: ${failure(err)}`,
      );
    }
    return undefined;
  })) as { choices?: { message?: Record<string, unknown>; finish_reason?: unknown }[] } | undefined;
  if (body?.choices?.[0]?.finish_reason === 'length') {
    throw new AnswerTooLong(`${endpoint.url} stopped the answer at ${request.max_tokens} tokens`);
  }
  const message = body?.choices?.[0]?.message ?? {};
  const content = message['content'];
  if (typeof content === 'string' && content.trim()) return content;
  // LM Studio puts a reasoning model's constrained answer in the reasoning field and leaves
  // content empty; the answer is still JSON under the schema, so it is used when content has none.
  for (const field of ['reasoning_content', 'reasoning']) {
    const reasoning = message[field];
    if (typeof reasoning === 'string' && reasoning.trim()) return reasoning;
  }
  throw new EndpointError(`${endpoint.url} returned no message content`);
}

export interface RawSuggestion {
  quote: string;
  value: unknown;
}

/** The suggestions in a model's answer, or what is wrong with it when it is not the expected JSON. */
export function readAnswer(
  content: string,
): { suggestions: RawSuggestion[] } | { problem: string } {
  // Some models wrap JSON in a code fence even under a response format.
  const text = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    // Without a schema the server enforces, a model sometimes closes a list with a brace, or
    // copies a table row's tabs into a quote; asked again at temperature 0 it does the same.
    try {
      parsed = JSON.parse(mendJson(text));
    } catch {
      return { problem: err instanceof Error ? err.message : String(err) };
    }
  }
  const list = (parsed as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return { problem: 'it is not an object with a "suggestions" list' };
  return {
    suggestions: list.filter(
      (s): s is RawSuggestion =>
        typeof s === 'object' && s !== null && typeof (s as RawSuggestion).quote === 'string',
    ),
  };
}

/** The suggestions in a model's answer, or undefined when it is not the expected JSON. */
export function parseAnswer(content: string): RawSuggestion[] | undefined {
  const answer = readAnswer(content);
  return 'suggestions' in answer ? answer.suggestions : undefined;
}

// Escapes for the control characters a JSON string may not hold raw.
const CONTROL: Record<string, string> = { '\t': '\\t', '\n': '\\n', '\r': '\\r' };

/**
 * `text` with the mistakes models make in JSON mended. Each closing bracket is made to match the
 * one it closes, and any left open are closed at the end; where a closer does not match, the
 * brackets still open above its match are closed first, as the model meant to. Control characters
 * inside strings, such as the tabs of a table row a quote copies, are escaped.
 */
export function mendJson(text: string): string {
  const pairs: Record<string, string> = { '{': '}', '[': ']' };
  const open: string[] = [];
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch < ' ') {
        out += CONTROL[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
        continue;
      }
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === '{' || ch === '[') open.push(ch);
    if (ch === '}' || ch === ']') {
      // Close what is open above the bracket this one can match; a closer with nothing to match is dropped.
      const match = open.lastIndexOf(ch === '}' ? '{' : '[');
      if (match < 0) {
        out += open.length ? pairs[open.pop()!]! : '';
        continue;
      }
      while (open.length > match + 1) out += pairs[open.pop()!]!;
      open.pop();
    }
    out += ch;
  }
  while (open.length) out += pairs[open.pop()!]!;
  return out;
}
