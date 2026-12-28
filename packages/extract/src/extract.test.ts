import {
  ProfileRegistry,
  addProfileKeywords,
  caseFamilyProfile,
  caseIndividualProfile,
  evidenceExcerptProfile,
  type StructuredBody,
} from '@anncur/model';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { EndpointError } from './endpoint.js';
import { extract, softwareAgent, stableStringify, type ExtractOptions } from './extract.js';
import { PROMPT_VERSION } from './prompt.js';
import { answer, createFakeEndpoint, documentOf } from './testing.js';

const registry = new ProfileRegistry(
  addProfileKeywords(new Ajv2020({ allErrors: true, strict: false })),
  [evidenceExcerptProfile, caseIndividualProfile, caseFamilyProfile],
);

function validate(body: StructuredBody) {
  const result = registry.validate(body);
  return result && !result.ok ? result.errors : [];
}

const endpoint = { url: 'http://localhost:11434', model: 'test-model' };
const now = () => new Date('2026-11-13T12:00:00Z');

const TEXT =
  'Functional studies showed reduced activity. The variant was absent from gnomAD. ' +
  'Then reduced activity was confirmed in a second assay.';

function options(fake: ReturnType<typeof createFakeEndpoint>, more: Partial<ExtractOptions> = {}) {
  return { validate, fetch: fake.fetch, now, ...more };
}

describe('extract', () => {
  it('returns anchored, validated suggestions with selectors and provenance', async () => {
    const fake = createFakeEndpoint(() =>
      answer([
        { quote: 'Functional studies showed reduced activity.', value: { kind: 'functional' } },
        {
          quote: 'The variant was absent from gnomAD.',
          value: { kind: 'population', summary: '' },
        },
      ]),
    );
    const result = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake),
    );
    expect(result.rejected).toEqual([]);
    expect(result.suggestions).toHaveLength(2);
    const [first, second] = result.suggestions;
    expect(first).toMatchObject({
      scope: 'body',
      value: { kind: 'functional' },
      unresolvedTerms: [],
      created: '2026-11-13T12:00:00.000Z',
      creator: {
        type: 'Software',
        name: 'anncur-extract',
        nickname: `test-model / prompt ${PROMPT_VERSION}`,
      },
      selectors: {
        quote: { type: 'TextQuoteSelector', exact: 'Functional studies showed reduced activity.' },
        position: { type: 'TextPositionSelector', start: 0, end: 43 },
      },
    });
    expect(first?.id).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    // The empty summary was dropped rather than failing minLength.
    expect(second?.value).toEqual({ kind: 'population' });
    expect(second?.selectors.quote.prefix).toBe(
      'ctional studies showed reduced activity. '.slice(-32),
    );
  });

  it('sends the profile, the schema and the curator guidance', async () => {
    const fake = createFakeEndpoint(() => answer([]));
    await extract(
      {
        scopes: [{ key: 'body', text: TEXT }],
        profile: evidenceExcerptProfile,
        instructions: 'Only functional evidence.',
      },
      endpoint,
      options(fake),
    );
    const [request] = fake.requests;
    expect(request?.model).toBe('test-model');
    expect(request?.temperature).toBe(0);
    expect(request?.response_format?.type).toBe('json_schema');
    expect(request?.messages[0]?.content).toContain('Evidence excerpt');
    expect(request?.messages[1]?.content).toContain('Only functional evidence.');
    expect(documentOf(request!)).toBe(TEXT);
  });

  it('rejects quotes that do not anchor and values that do not validate', async () => {
    const fake = createFakeEndpoint(() =>
      answer([
        { quote: 'The enzyme was inactive.', value: { kind: 'functional' } },
        { quote: 'reduced activity', value: { kind: 'functional' } },
        {
          quote: 'The variant was absent from gnomAD.',
          value: { kind: 'population', identifiers: ['not a curie'] },
        },
        { quote: 'ok', value: { kind: 'other' } },
      ]),
    );
    const result = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake),
    );
    expect(result.suggestions).toEqual([]);
    // The value that failed is sent back once; the same answer leaves it set aside.
    expect(result.rejected.map((r) => r.reason)).toEqual([
      'not-found',
      'ambiguous',
      'too-short',
      'invalid',
    ]);
    expect(result.rejected[3]?.errors?.[0]?.instancePath).toBe('/value/identifiers/0');
    expect(fake.requests).toHaveLength(2);
  });

  it('sends values that fail the schema back to be corrected, and keeps only corrections', async () => {
    const replies = [
      answer([
        {
          quote: 'The variant was absent from gnomAD.',
          value: { kind: 'population', identifiers: ['not a curie'] },
        },
        { quote: 'Functional studies showed reduced activity.', value: { kind: 'functional' } },
      ]),
      answer([
        { quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } },
        {
          quote: 'Then reduced activity was confirmed in a second assay.',
          value: { kind: 'functional' },
        },
      ]),
    ];
    const fake = createFakeEndpoint((_r, call) => replies[call] ?? answer([]));
    const result = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake),
    );
    expect(result.rejected).toEqual([]);
    expect(result.suggestions.map((s) => s.value)).toEqual([
      { kind: 'functional' },
      { kind: 'population' },
    ]);
    const repair = fake.requests[1]!.messages;
    expect(repair.slice(0, 2)).toEqual(fake.requests[0]!.messages);
    expect(repair[2]).toEqual({ role: 'assistant', content: replies[0] });
    expect(repair[3]?.content).toContain('"not a curie"');
    expect(repair[3]?.content).toContain('/identifiers/0');
    expect(repair[3]?.content).not.toContain('Functional studies');
  });

  it('sends an answer that is not JSON back once to be fixed, then gives up on that chunk', async () => {
    const replies = [
      'not json',
      answer([{ quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } }]),
    ];
    const fake = createFakeEndpoint((_r, call) => replies[call] ?? 'still not json');
    const ok = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake),
    );
    expect(ok.suggestions).toHaveLength(1);
    expect(fake.requests).toHaveLength(2);
    const [, , assistant, request] = fake.requests[1]!.messages;
    expect(assistant).toEqual({ role: 'assistant', content: 'not json' });
    expect(request?.content).toMatch(/could not be read as JSON: .+\. Give the same answer again/);

    const never = createFakeEndpoint(() => '```json\n{"nope": true}\n```');
    const failed = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(never),
    );
    expect(failed.rejected).toEqual([{ scope: 'body', reason: 'unparseable' }]);
    expect(never.requests).toHaveLength(2);
  });

  it('sets aside a chunk whose answer took too long, without asking again', async () => {
    let calls = 0;
    const fake = createFakeEndpoint(() => {
      calls++;
      if (calls === 1) {
        throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
      }
      return answer([
        { quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } },
      ]);
    });
    const result = await extract(
      {
        scopes: [
          { key: 'a', text: TEXT },
          { key: 'b', text: TEXT },
        ],
        profile: evidenceExcerptProfile,
      },
      endpoint,
      options(fake, { concurrency: 1 }),
    );
    expect(result.rejected).toEqual([{ scope: 'a', reason: 'timed-out' }]);
    expect(result.suggestions.map((s) => s.scope)).toEqual(['b']);
  });

  it('sets aside a chunk whose answer ran to the cap, without asking again', async () => {
    const fake = createFakeEndpoint((request, call) =>
      call === 0
        ? Response.json({
            choices: [{ message: { content: '{"sugg' }, finish_reason: 'length' }],
          })
        : answer([{ quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } }]),
    );
    const result = await extract(
      {
        scopes: [
          { key: 'a', text: TEXT },
          { key: 'b', text: TEXT },
        ],
        profile: evidenceExcerptProfile,
      },
      endpoint,
      options(fake, { concurrency: 1 }),
    );
    expect(result.rejected).toEqual([{ scope: 'a', reason: 'too-long' }]);
    expect(result.suggestions.map((s) => s.scope)).toEqual(['b']);
    expect(fake.requests).toHaveLength(2);
  });

  it('chunks long scopes, reports progress and drops what the overlap found twice', async () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Observation ${i} was recorded here.`);
    const text = sentences.join(' ');
    const fake = createFakeEndpoint((request) => {
      const chunk = documentOf(request);
      return answer(
        sentences
          .filter((s) => chunk.includes(s))
          .map((s) => ({ quote: s, value: { kind: 'other' } })),
      );
    });
    const progress: [number, number][] = [];
    const result = await extract(
      { scopes: [{ key: 'body', text }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake, {
        chunking: { maxChars: 300, overlapChars: 80 },
        onProgress: (done, total) => progress.push([done, total]),
      }),
    );
    expect(fake.requests.length).toBeGreaterThan(3);
    expect(progress.at(-1)).toEqual([fake.requests.length, fake.requests.length]);
    expect(result.suggestions.map((s) => s.selectors.quote.exact)).toEqual(sentences);
  });

  it('gives the model paragraphs and anchors in the normalized text', async () => {
    const text = 'Patient 1 had seizures.Patient 2 had ataxia.';
    const fake = createFakeEndpoint(() =>
      answer([
        {
          quote: 'Patient 2 had ataxia.',
          value: {
            case: 'Patient 2',
            variants: [{ variant: 'c.1A>G' }],
            casePresentingHpos: ['ataxia', 'gait trouble'],
          },
        },
      ]),
    );
    const result = await extract(
      { scopes: [{ key: 'body', text, blockStarts: [23] }], profile: caseIndividualProfile },
      endpoint,
      options(fake, {
        resolveTerms: (ontology, labels) => {
          expect(ontology).toEqual({ name: 'hp', root: 'HP:0000118' });
          return Promise.resolve(
            new Map(
              labels
                .filter((l) => l === 'ataxia')
                .map((l) => [l, { id: 'HP:0001251', label: 'Ataxia' }]),
            ),
          );
        },
      }),
    );
    expect(documentOf(fake.requests[0]!)).toBe('Patient 1 had seizures.\n\nPatient 2 had ataxia.');
    expect(result.suggestions[0]).toMatchObject({
      selectors: { position: { start: 23, end: 44 } },
      value: {
        casePresentingHpos: [{ id: 'HP:0001251', label: 'Ataxia' }, { label: 'gait trouble' }],
      },
      unresolvedTerms: ['gait trouble'],
    });
  });

  it('keeps each suggestion with its own scope, in scope order', async () => {
    const fake = createFakeEndpoint((request) =>
      answer([{ quote: documentOf(request).slice(0, 20), value: { kind: 'case' } }]),
    );
    const result = await extract(
      {
        scopes: [
          { key: 'page=1', text: 'First page text is about one case.' },
          { key: 'page=2', text: 'Second page text is about another.' },
        ],
        profile: evidenceExcerptProfile,
      },
      endpoint,
      options(fake, { concurrency: 2 }),
    );
    expect(result.suggestions.map((s) => s.scope)).toEqual(['page=1', 'page=2']);
  });

  it('keeps what other chunks found when a request fails', async () => {
    const fake = createFakeEndpoint((_request, call) =>
      call === 1
        ? new Response('out of memory', { status: 500 })
        : answer([{ quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } }]),
    );
    const result = await extract(
      {
        scopes: ['a', 'b', 'c'].map((key) => ({ key, text: TEXT })),
        profile: evidenceExcerptProfile,
      },
      endpoint,
      options(fake, { concurrency: 1 }),
    );
    expect(result.suggestions.map((s) => s.scope)).toEqual(['a', 'c']);
    expect(result.rejected).toEqual([
      { scope: 'b', reason: 'failed', message: expect.stringContaining('out of memory') as string },
    ]);
  });

  it('keeps the valid suggestions of a chunk whose repair request fails', async () => {
    const fake = createFakeEndpoint((_request, call) =>
      call === 0
        ? answer([
            { quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } },
            {
              quote: 'Functional studies showed reduced activity.',
              value: { kind: 'functional', identifiers: ['not a curie'] },
            },
          ])
        : new Response('out of memory', { status: 500 }),
    );
    const result = await extract(
      { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
      endpoint,
      options(fake),
    );
    expect(fake.requests).toHaveLength(2);
    expect(result.suggestions.map((s) => s.value)).toEqual([{ kind: 'population' }]);
    expect(result.rejected.map((r) => r.reason)).toEqual(['invalid']);
  });

  it('fails the run when every request fails', async () => {
    const fake = createFakeEndpoint(() => new Response('model not found', { status: 404 }));
    await expect(
      extract(
        { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
        endpoint,
        options(fake),
      ),
    ).rejects.toThrow(EndpointError);
  });

  it('stops when the caller aborts', async () => {
    const controller = new AbortController();
    const fake = createFakeEndpoint(() => {
      controller.abort();
      return answer([]);
    });
    const text = 'z '.repeat(5000);
    await expect(
      extract(
        { scopes: [{ key: 'body', text }], profile: evidenceExcerptProfile },
        endpoint,
        options(fake, { signal: controller.signal, concurrency: 1, chunking: { maxChars: 1000 } }),
      ),
    ).rejects.toThrow();
    expect(fake.requests).toHaveLength(1);
  });

  it('drops an answer that arrives after the caller aborted', async () => {
    const controller = new AbortController();
    const fake = createFakeEndpoint(() => {
      controller.abort();
      return answer([
        { quote: 'The variant was absent from gnomAD.', value: { kind: 'population' } },
      ]);
    });
    await expect(
      extract(
        { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
        endpoint,
        options(fake, { signal: controller.signal }),
      ),
    ).rejects.toThrow();
  });

  it('sends nothing when the caller aborted before it started', async () => {
    const fake = createFakeEndpoint(() => answer([]));
    await expect(
      extract(
        { scopes: [{ key: 'body', text: TEXT }], profile: evidenceExcerptProfile },
        endpoint,
        options(fake, { signal: AbortSignal.abort() }),
      ),
    ).rejects.toThrow();
    expect(fake.requests).toHaveLength(0);
  });

  it('links each suggestion to the individuals the model named', async () => {
    const family = 'Her father was affected. Both parents of II-2 are cousins.';
    const fake = createFakeEndpoint(() =>
      answer([
        {
          quote: 'Her father was affected.',
          value: { individuals: ['II-1', 'II-9'], familyInfo: 'Father affected.' },
        },
        {
          quote: 'Both parents of II-2 are cousins.',
          value: { individuals: ['II-2', 'II-1', 'II-2'], familyInfo: 'Consanguineous.' },
        },
        { quote: 'Her father was affected.', value: { individuals: ['II-9'], familyInfo: 'No.' } },
      ]),
    );
    const links = [
      { id: 'https://x.example/annotations/1', label: 'II-1' },
      { id: 'https://x.example/annotations/2', label: 'II-2' },
    ];
    const result = await extract(
      { scopes: [{ key: 'body', text: family }], profile: caseFamilyProfile, links },
      endpoint,
      options(fake),
    );
    expect(result.suggestions.map((s) => s.value)).toEqual([
      { familyInfo: 'Father affected.', individuals: [links[0]!.id] },
      { familyInfo: 'Consanguineous.', individuals: [links[1]!.id, links[0]!.id] },
    ]);
    expect(result.rejected.map((r) => r.reason)).toEqual(['invalid']);
    const [request] = fake.requests;
    expect(request?.messages[0]?.content).toContain('make one suggestion that names them all');
    expect(JSON.stringify(request?.response_format)).toContain('"enum":["II-1","II-2"]');
    // The repair names the label that matched no one, not the field the validator found missing.
    const repair = fake.requests[1]?.messages[3]?.content;
    expect(repair).toContain('/individuals "II-9" is not one of the listed labels: "II-1", "II-2"');
    expect(repair).not.toContain('required property');

    await expect(
      extract(
        { scopes: [{ key: 'body', text: family }], profile: caseFamilyProfile },
        endpoint,
        options(fake),
      ),
    ).rejects.toThrow(/none to link to/);
  });

  it('names the model in the body creator', () => {
    expect(softwareAgent('llama3.1:8b')).toEqual({
      type: 'Software',
      name: 'anncur-extract',
      nickname: `llama3.1:8b / prompt ${PROMPT_VERSION}`,
    });
  });

  it('compares values whatever order their keys are in', () => {
    expect(stableStringify({ b: [1, { d: 1, c: 2 }], a: null })).toBe(
      stableStringify({ a: null, b: [1, { c: 2, d: 1 }] }),
    );
    expect(stableStringify({ a: 1 })).not.toBe(stableStringify({ a: '1' }));
  });
});
