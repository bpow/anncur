import { describe, expect, it } from 'vitest';
import {
  AnswerTimedOut,
  AnswerTooLong,
  mendJson,
  answerCap,
  EndpointError,
  complete,
  completionRequest,
  completionsUrl,
  parseAnswer,
} from './endpoint.js';

describe('completionsUrl', () => {
  it.each([
    ['http://localhost:11434', 'http://localhost:11434/v1/chat/completions'],
    ['http://localhost:11434/', 'http://localhost:11434/v1/chat/completions'],
    ['http://localhost:8000/v1', 'http://localhost:8000/v1/chat/completions'],
    ['https://llm.example/proxy/', 'https://llm.example/proxy/v1/chat/completions'],
  ])('%s', (url, expected) => {
    expect(completionsUrl({ url, model: 'm' })).toBe(expected);
  });
});

describe('mendJson', () => {
  it('closes a list the model closed with a brace, and what is left open', () => {
    expect(mendJson('{"s": [{"v": {"c": "x"}}}')).toBe('{"s": [{"v": {"c": "x"}}]}');
    expect(mendJson('{"s": [{"q": "a"}')).toBe('{"s": [{"q": "a"}]}');
    expect(mendJson('{"s": [1, 2}]')).toBe('{"s": [1, 2]}');
  });

  it("escapes control characters inside strings, such as a table row's tabs", () => {
    const tabbed = '{"q": "SERPINC1\tc.1011A>G\tAA"}';
    expect(JSON.parse(mendJson(tabbed))).toEqual({ q: 'SERPINC1\tc.1011A>G\tAA' });
  });

  it('leaves brackets inside strings alone', () => {
    const text = '{"q": "a } ] \\" [ {", "v": 1}';
    expect(mendJson(text)).toBe(text);
  });
});

describe('parseAnswer', () => {
  it('mends mismatched brackets before giving up', () => {
    const answer = '{"suggestions": [{"quote": "a b c d", "value": {"case": "The index patient"}}}';
    expect(parseAnswer(answer)).toEqual([
      { quote: 'a b c d', value: { case: 'The index patient' } },
    ]);
  });

  it('reads the suggestions list, with or without a code fence', () => {
    const json = '{"suggestions":[{"quote":"a b c d","value":{}}]}';
    expect(parseAnswer(json)).toEqual([{ quote: 'a b c d', value: {} }]);
    expect(parseAnswer('```json\n' + json + '\n```')).toHaveLength(1);
  });

  it('drops entries without a quote and refuses other shapes', () => {
    expect(parseAnswer('{"suggestions":[{"value":{}},{"quote":"x"}]}')).toEqual([{ quote: 'x' }]);
    expect(parseAnswer('[]')).toBeUndefined();
    expect(parseAnswer('{"suggestions": {}}')).toBeUndefined();
    expect(parseAnswer('nope')).toBeUndefined();
  });
});

describe('complete', () => {
  const endpoint = { url: 'http://localhost:1', model: 'm' };
  const request = completionRequest(endpoint, [], {});

  it("caps the answer by the chunk's length, or at the endpoint's own limit", () => {
    expect(request.max_tokens).toBe(answerCap(6000));
    expect(completionRequest(endpoint, [], {}, 24_000).max_tokens).toBe(answerCap(24_000));
    expect(answerCap(24_000)).toBeGreaterThan(answerCap(6000));
    expect(completionRequest({ ...endpoint, maxTokens: 4000 }, [], {}, 24_000).max_tokens).toBe(
      4000,
    );
  });

  it('samples at 0 unless the endpoint sets a temperature, and sends top_p only when it is set', () => {
    expect(request.temperature).toBe(0);
    expect(request).not.toHaveProperty('top_p');
    const sampled = completionRequest({ ...endpoint, temperature: 1, topP: 0.95 }, [], {});
    expect(sampled.temperature).toBe(1);
    expect(sampled.top_p).toBe(0.95);
  });

  it('asks for a reasoning effort only when the endpoint sets one', () => {
    expect(request).not.toHaveProperty('reasoning_effort');
    expect(
      completionRequest({ ...endpoint, reasoningEffort: 'medium' }, [], {}).reasoning_effort,
    ).toBe('medium');
  });

  it('leaves the schema to the prompt when the endpoint turns structured output off', () => {
    expect(request.response_format?.json_schema.name).toBe('suggestions');
    expect(completionRequest({ ...endpoint, structuredOutput: false }, [], {})).not.toHaveProperty(
      'response_format',
    );
  });

  it('says why fetch failed when Node gives a cause', async () => {
    const refused = (() =>
      Promise.reject(
        new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }),
      )) as typeof fetch;
    await expect(complete(endpoint, request, { fetch: refused })).rejects.toThrow(
      'could not reach http://localhost:1: fetch failed (ECONNREFUSED)',
    );
  });

  it('tells a request that timed out from one that could not be sent', async () => {
    const timedOut = (() =>
      Promise.reject(
        new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } }),
      )) as typeof fetch;
    const error = await complete(endpoint, request, { fetch: timedOut }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnswerTimedOut);
    expect((error as Error).message).toContain('UND_ERR_HEADERS_TIMEOUT');
  });

  it('refuses an answer the endpoint stopped at the cap', async () => {
    const cut = (() =>
      Promise.resolve(
        Response.json({
          choices: [{ message: { content: '{"suggestions": [{"quo' }, finish_reason: 'length' }],
        }),
      )) as typeof fetch;
    const error = await complete(endpoint, request, { fetch: cut }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnswerTooLong);
    expect((error as Error).message).toBe(
      `http://localhost:1 stopped the answer at ${answerCap(6000)} tokens`,
    );
  });

  it('reports an unreachable endpoint', async () => {
    const failing = (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;
    await expect(complete(endpoint, request, { fetch: failing })).rejects.toThrow(
      /could not reach http:\/\/localhost:1: fetch failed/,
    );
  });

  it('reports an error status with the start of the body', async () => {
    const failing = (() =>
      Promise.resolve(new Response('model "m" not found', { status: 404 }))) as typeof fetch;
    const error = await complete(endpoint, request, { fetch: failing }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EndpointError);
    expect((error as EndpointError).status).toBe(404);
    expect((error as Error).message).toContain('model "m" not found');
  });

  it("takes a reasoning model's answer from the reasoning field when content is empty", async () => {
    const reply = (message: Record<string, unknown>) =>
      (() => Promise.resolve(Response.json({ choices: [{ message }] }))) as typeof fetch;
    const json = '{"suggestions":[]}';
    expect(
      await complete(endpoint, request, { fetch: reply({ content: '', reasoning_content: json }) }),
    ).toBe(json);
    expect(
      await complete(endpoint, request, {
        fetch: reply({ content: json, reasoning: 'Let me think' }),
      }),
    ).toBe(json);
    await expect(complete(endpoint, request, { fetch: reply({ content: '' }) })).rejects.toThrow(
      /no message content/,
    );
  });
});
