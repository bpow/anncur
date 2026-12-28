import {
  addProfileKeywords,
  builtinProfiles,
  caseFamilyProfile,
  evidenceExcerptProfile,
  individualProfile,
  ProfileRegistry,
  type StructuredBody,
} from '@anncur/model';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { extractBatch, runOrder } from './batch.js';
import { answer, createFakeEndpoint, documentOf } from './testing.js';

const registry = new ProfileRegistry(
  addProfileKeywords(new Ajv2020({ strict: true, allErrors: true })),
  builtinProfiles,
);
const validate = (body: StructuredBody) => {
  const result = registry.validate(body);
  return result && !result.ok ? result.errors : [];
};
const TEXT = 'Patient 2 was unaffected. Her parents are cousins.';
const scopes = [{ key: 'body', text: TEXT }];

describe('runOrder', () => {
  it('asks about the kinds others link to first', () => {
    expect(runOrder([caseFamilyProfile, evidenceExcerptProfile, individualProfile])).toEqual([
      individualProfile,
      evidenceExcerptProfile,
      caseFamilyProfile,
    ]);
  });
});

describe('extractBatch', () => {
  it('links facts to the individuals of the same batch, and to saved ones', async () => {
    const fake = createFakeEndpoint((request) =>
      JSON.stringify(request.response_format).includes('familyInfo')
        ? answer([
            {
              quote: 'Her parents are cousins.',
              value: { individuals: ['Patient 2', 'II-1'], familyInfo: 'Consanguineous.' },
            },
          ])
        : answer([{ quote: 'Patient 2 was unaffected.', value: { case: 'Patient 2' } }]),
    );
    const progress: string[] = [];
    const result = await extractBatch(
      {
        scopes,
        profiles: [caseFamilyProfile, individualProfile],
        saved: () => [{ id: 'https://a.test/annotations/1', label: 'II-1' }],
      },
      { url: 'http://localhost:1234', model: 'm' },
      {
        validate,
        fetch: fake.fetch,
        onProgress: (p) => progress.push(`${p.kind} ${p.step}/${p.steps}`),
      },
    );
    expect(result.items.map((i) => [i.id, i.profile, i.value])).toEqual([
      ['_:s1', individualProfile.iri, { case: 'Patient 2' }],
      [
        '_:s2',
        caseFamilyProfile.iri,
        { familyInfo: 'Consanguineous.', individuals: ['_:s1', 'https://a.test/annotations/1'] },
      ],
    ]);
    expect(result.items[1]?.selectors.quote.exact).toBe('Her parents are cousins.');
    expect(progress).toEqual(['Individual 1/2', 'Case family history 2/2']);
  });

  it('tells later chunks which individuals earlier ones found, and facts where each was found', async () => {
    const text =
      'Patient 1 is a girl of six. She has seizures.\n\nThe proband was later treated. Patient 4 is her brother.';
    const fake = createFakeEndpoint((request) => {
      const doc = documentOf(request);
      if (JSON.stringify(request.response_format).includes('familyInfo')) return answer([]);
      if (doc.includes('Patient 1 is a girl')) {
        return answer([{ quote: 'Patient 1 is a girl of six.', value: { case: 'Patient 1' } }]);
      }
      return doc.includes('Patient 4')
        ? answer([{ quote: 'Patient 4 is her brother.', value: { case: 'Patient 4' } }])
        : answer([]);
    });
    const result = await extractBatch(
      {
        scopes: [{ key: 'body', text, blockStarts: [text.indexOf('The proband')] }],
        profiles: [caseFamilyProfile, individualProfile],
      },
      { url: 'http://localhost:1234', model: 'm' },
      { validate, fetch: fake.fetch, chunking: { maxChars: 50, overlapChars: 0 } },
    );
    expect(result.items.map((i) => i.value)).toEqual([
      { case: 'Patient 1' },
      { case: 'Patient 4' },
    ]);

    // The individual kind's second chunk, asked only after the first answered, lists what it found.
    const isFact = (r: (typeof fake.requests)[number]) =>
      JSON.stringify(r.response_format).includes('familyInfo');
    const [first, second] = fake.requests.filter((r) => !isFact(r));
    const facts = fake.requests.filter(isFact);
    expect(first?.messages[1]?.content).not.toContain('Found in earlier parts');
    expect(second?.messages[1]?.content).toContain(
      'Found in earlier parts:\n- value: {"case":"Patient 1"}\n  found at: "Patient 1 is a girl of six."',
    );
    expect(second?.messages[0]?.content).toContain('do not suggest it again');

    // Fact kinds, which nothing links to, see every individual with the passage each was found
    // at, those the chunk names marked.
    expect(facts.length).toBeGreaterThan(0);
    for (const request of facts) {
      const content = request.messages[1]?.content ?? '';
      const doc = documentOf(request);
      const entry = (q: string) =>
        `- label: "${q.slice(0, 9)}"${doc.includes(q.slice(0, 9)) ? ' (named in this part)' : ''}\n  found at: "${q}"`;
      expect(content).toContain(
        `Individuals in this document:\n${entry('Patient 1 is a girl of six.')}\n${entry('Patient 4 is her brother.')}\n\n`,
      );
      expect(content).not.toContain('Found in earlier parts');
    }
  });

  it('keeps aliases that name one individual in the text, and lists them for facts (ADR 0052)', async () => {
    // Separate scopes, as for the pages of a PDF, each its own chunk.
    const texts = [
      'Patient 1 is a girl of six, the proband. Patient 2, her cousin, was the index case too.',
      'The proband had seizures.',
      'The family lives abroad.',
    ];
    const fake = createFakeEndpoint((request) => {
      const doc = documentOf(request);
      if (JSON.stringify(request.response_format).includes('familyInfo')) {
        return doc.includes('The proband had seizures')
          ? answer([
              {
                quote: 'The proband had seizures.',
                value: { individuals: ['the proband'], familyInfo: 'Seizures.' },
              },
            ])
          : answer([]);
      }
      return doc.includes('Patient 1 is a girl')
        ? answer([
            {
              quote: 'Patient 1 is a girl of six, the proband.',
              value: { case: 'Patient 1', aliases: ['the proband', 'II-1', '3', 'the index case'] },
            },
            {
              quote: 'Patient 2, her cousin, was the index case too.',
              value: { case: 'Patient 2', aliases: ['the index case', 'patient 2'] },
            },
          ])
        : answer([]);
    });
    const result = await extractBatch(
      {
        scopes: texts.map((text, i) => ({ key: `page ${i + 1}`, text })),
        profiles: [caseFamilyProfile, individualProfile],
      },
      { url: 'http://localhost:1234', model: 'm' },
      { validate, fetch: fake.fetch },
    );
    expect(result.items.map((i) => i.value)).toEqual([
      { case: 'Patient 1', aliases: ['the proband'] },
      { case: 'Patient 2' },
      { familyInfo: 'Seizures.', individuals: ['_:s1'] },
    ]);
    expect(result.aliasesDropped).toEqual([
      { id: '_:s1', alias: 'II-1', reason: 'not-found' },
      { id: '_:s1', alias: '3', reason: 'indistinct' },
      { id: '_:s1', alias: 'the index case', reason: 'shared' },
      { id: '_:s2', alias: 'the index case', reason: 'shared' },
    ]);

    const facts = fake.requests.filter((r) =>
      JSON.stringify(r.response_format).includes('familyInfo'),
    );
    const about = (needle: string) =>
      facts.find((r) => documentOf(r).includes(needle))?.messages[1]?.content ?? '';
    // A chunk that names an individual only by an alias marks it, with all its names; the
    // others are listed too, since a table may give them only a number.
    expect(about('The proband had')).toContain(
      'Individuals in this document:\n- label: "Patient 1" (named in this part)\n  also called: "the proband"\n',
    );
    expect(about('The proband had')).toContain('- label: "Patient 2"\n');
    expect(about('The family lives')).not.toContain('(named in this part)');
  });

  it('keeps the other kinds when every request for one fails', async () => {
    const fake = createFakeEndpoint((request) =>
      JSON.stringify(request.response_format).includes('familyInfo')
        ? new Response('out of memory', { status: 500 })
        : answer([{ quote: 'Patient 2 was unaffected.', value: { case: 'Patient 2' } }]),
    );
    const result = await extractBatch(
      { scopes, profiles: [caseFamilyProfile, individualProfile] },
      { url: 'http://localhost:1234', model: 'm' },
      { validate, fetch: fake.fetch },
    );
    expect(result.items.map((i) => i.value)).toEqual([{ case: 'Patient 2' }]);
    expect(result).toMatchObject({ rejected: 0, setAside: {} });
    expect(result.failures).toEqual([expect.stringContaining('out of memory')]);
  });

  it('fails when no request for any kind was answered', async () => {
    const fake = createFakeEndpoint(() => new Response('no such model', { status: 404 }));
    await expect(
      extractBatch(
        { scopes, profiles: [caseFamilyProfile, evidenceExcerptProfile, individualProfile] },
        { url: 'http://localhost:1234', model: 'm' },
        { validate, fetch: fake.fetch },
      ),
    ).rejects.toThrow('no such model');
  });

  it('skips a kind with nothing to link to, without asking', async () => {
    const fake = createFakeEndpoint(() => answer([]));
    const result = await extractBatch(
      { scopes, profiles: [caseFamilyProfile] },
      { url: 'http://localhost:1234', model: 'm' },
      { validate, fetch: fake.fetch },
    );
    expect(result).toEqual({
      items: [],
      rejected: 0,
      setAside: {},
      failures: [],
      skipped: [caseFamilyProfile.title],
      aliasesDropped: [],
    });
    expect(fake.requests).toHaveLength(0);
  });

  it('sends an API key as a bearer token when one is given', async () => {
    let auth: string | null = null;
    const fake = createFakeEndpoint(() => answer([]));
    const spy: typeof fetch = (input, init) => {
      auth = new Headers(init?.headers).get('authorization');
      return fake.fetch(input, init);
    };
    await extractBatch(
      { scopes, profiles: [evidenceExcerptProfile] },
      { url: 'https://llm.example', model: 'm', apiKey: 'sk-test' },
      { validate, fetch: spy },
    );
    expect(auth).toBe('Bearer sk-test');
  });
});
