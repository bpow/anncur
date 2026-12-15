import { Ajv2020 } from 'ajv/dist/2020.js';
import type { JsonValue } from '../annotation/types.js';
import { describe, expect, it } from 'vitest';
import { addProfileKeywords, isDerived, linkFieldsOf } from './keywords.js';
import {
  builtinProfiles,
  caseFamilyProfile,
  caseIndividualProfile,
  casePhenotypesProfile,
  caseVariantProfile,
  evidenceExcerptProfile,
  individualProfile,
} from './builtin.js';
import { ProfileRegistry, type BodyProfile } from './registry.js';

const compiler = addProfileKeywords(new Ajv2020({ strict: true, allErrors: true }));
const registry = new ProfileRegistry(compiler, builtinProfiles);

describe('ProfileRegistry', () => {
  it('lists built-in profiles and finds them by IRI', () => {
    expect(registry.list().map((p) => p.iri)).toEqual(builtinProfiles.map((p) => p.iri));
    expect(registry.list().slice(0, 2)).toEqual([evidenceExcerptProfile, caseIndividualProfile]);
    expect(registry.get(evidenceExcerptProfile.iri)?.title).toBe('Evidence excerpt');
  });

  it('accepts a valid structured body', () => {
    expect(
      registry.validate({
        type: 'StructuredBody',
        profile: evidenceExcerptProfile.iri,
        value: { kind: 'case', identifiers: ['PMID:12345', 'HGNC:1100'], confidence: 'high' },
      }),
    ).toEqual({ ok: true, profile: evidenceExcerptProfile });
  });

  it('reports schema violations with paths into the value', () => {
    const result = registry.validate({
      type: 'StructuredBody',
      profile: evidenceExcerptProfile.iri,
      value: { kind: '', identifiers: ['not a curie'], extra: 1 },
    });
    expect(result).toMatchObject({ ok: false, reason: 'schema' });
    const paths = (result as { errors: { instancePath: string }[] }).errors.map(
      (e) => e.instancePath,
    );
    expect(paths).toEqual(
      expect.arrayContaining(['/value/kind', '/value/identifiers/0', '/value']),
    );
  });

  it('rejects an unregistered profile', () => {
    expect(
      registry.validate({
        type: 'StructuredBody',
        profile: 'https://anncur.example/profiles/nope/1',
        value: {},
      }),
    ).toMatchObject({
      ok: false,
      reason: 'unknown-profile',
      profile: 'https://anncur.example/profiles/nope/1',
    });
  });

  it('validates JSON textual bodies by purpose', () => {
    expect(
      registry.validate({
        type: 'TextualBody',
        format: 'application/json',
        purpose: 'classifying',
        value: '{"kind":"functional"}',
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.validate({
        type: 'TextualBody',
        format: 'application/json',
        purpose: 'classifying',
        value: '{',
      }),
    ).toMatchObject({ ok: false, reason: 'invalid-json' });
  });

  it('leaves bodies no profile applies to alone', () => {
    expect(
      registry.validate({ type: 'TextualBody', value: 'plain comment', purpose: 'classifying' }),
    ).toBeUndefined();
    expect(registry.validate('https://example.org/body')).toBeUndefined();
  });

  it('refuses duplicate IRIs and purposes', () => {
    const other: BodyProfile = {
      iri: 'https://anncur.example/profiles/other/1',
      title: 'Other',
      schema: { type: 'object' },
    };
    const r = new ProfileRegistry(compiler, [other]);
    expect(() => r.register(other)).toThrow(/already registered/);
    expect(() =>
      r.register({
        ...evidenceExcerptProfile,
        iri: 'https://anncur.example/profiles/x/1',
        purposes: ['classifying'],
      }),
    ).not.toThrow();
    expect(() =>
      r.register({
        ...other,
        iri: 'https://anncur.example/profiles/y/1',
        purposes: ['classifying'],
      }),
    ).toThrow(/purpose classifying/);
  });
});

describe('case-individual profile', () => {
  const validate = (value: JsonValue) =>
    registry.validate({ type: 'StructuredBody', profile: caseIndividualProfile.iri, value });

  it('accepts a case with several variants', () => {
    expect(
      validate({
        case: 'Patient 3',
        diseaseAssertion: 'Hypertrophic cardiomyopathy',
        casePresentingHpos: [
          { id: 'HP:0001639', label: 'Hypertrophic cardiomyopathy' },
          { label: 'exertional chest pain' },
        ],
        genotypingMethod: 'Exome sequencing',
        variants: [
          { geneName: 'MYH7', variant: 'NM_000257.4:c.1208G>A', clinVarId: '123', caid: 'CA1' },
          { geneName: 'MYBPC3', variant: 'c.1504C>T' },
        ],
      }),
    ).toMatchObject({ ok: true });
  });

  it('requires the case and at least one identified variant', () => {
    const paths = (value: JsonValue) =>
      (validate(value) as { errors: { instancePath: string }[] }).errors.map((e) => e.instancePath);
    expect(paths({ variants: [] })).toEqual(expect.arrayContaining(['/value', '/value/variants']));
    expect(paths({ case: 'P1', variants: [{ geneName: 'MYH7' }] })).toEqual(['/value/variants/0']);
  });

  it('checks identifier formats and empty fields', () => {
    const result = validate({
      case: '',
      casePresentingHpos: [{ id: 'HP:1639', label: 'Hypertrophic cardiomyopathy' }],
      caseNotHpos: [{ id: 'HP:0001250' }],
      caseHpoFreeText: 'removed field',
      variants: [{ variant: 'c.1A>G', clinVarId: 'VCV1', caid: '123', typo: 1 }],
    });
    const paths = (result as { errors: { instancePath: string }[] }).errors.map(
      (e) => e.instancePath,
    );
    expect(paths).toEqual(
      expect.arrayContaining([
        '/value/case',
        '/value/casePresentingHpos/0/id',
        '/value/caseNotHpos/0',
        '/value/variants/0/clinVarId',
        '/value/variants/0/caid',
        '/value/variants/0',
      ]),
    );
  });
});

describe('case fact profiles', () => {
  const individual = 'https://anncur.example/annotations/0b9e4e1c-8f7e-4d0a-9d55-0c3f6c2b2a11';
  const paths = (profile: string, value: JsonValue) => {
    const result = registry.validate({ type: 'StructuredBody', profile, value });
    return result?.ok ? [] : (result?.errors ?? []).map((e) => e.instancePath);
  };

  it('introduces an individual by its label', () => {
    expect(paths(individualProfile.iri, { case: 'II-1', previouslyPublished: 'PMID:1' })).toEqual(
      [],
    );
    expect(paths(individualProfile.iri, { previouslyPublished: 'PMID:1' })).toEqual(['/value']);
  });

  it('links each fact to one or more individuals', () => {
    expect(
      paths(caseVariantProfile.iri, { individuals: [individual], variant: 'c.1208G>A' }),
    ).toEqual([]);
    expect(
      paths(casePhenotypesProfile.iri, {
        individuals: [individual, `${individual}-2`],
        casePresentingHpos: [{ id: 'HP:0001251', label: 'Ataxia' }],
        course: 'Onset at 4 years, progressive.',
      }),
    ).toEqual([]);
    expect(paths(caseFamilyProfile.iri, { familyInfo: 'Father affected.' })).toContain('/value');
    expect(paths(caseFamilyProfile.iri, { individuals: [], familyInfo: 'x' })).toEqual([
      '/value/individuals',
    ]);
    expect(
      paths(caseFamilyProfile.iri, { individuals: [individual, individual], familyInfo: 'x' }),
    ).toEqual(['/value/individuals']);
    expect(paths(caseFamilyProfile.iri, { individuals: ['not an iri'], familyInfo: 'x' })).toEqual([
      '/value/individuals/0',
    ]);
  });

  it('says where the IDs of a variant come from', () => {
    const variant = (value: Record<string, string>) =>
      paths(caseVariantProfile.iri, { individuals: [individual], variant: 'c.1208G>A', ...value });
    expect(variant({ idSource: 'unresolvable' })).toEqual([]);
    expect(variant({ idSource: 'looked up', caid: 'CA010365', clinVarId: '14087' })).toEqual([]);
    expect(variant({ idSource: 'guessed' })).toEqual(['/value/idSource']);
  });

  it('needs a fact to state something beyond whom it is about', () => {
    expect(paths(casePhenotypesProfile.iri, { individuals: [individual] })).toEqual(['/value']);
  });

  it('finds the link fields of a profile', () => {
    expect(linkFieldsOf(caseFamilyProfile.schema)).toEqual([
      {
        field: 'individuals',
        link: { profile: individualProfile.iri, label: 'case', aliases: 'aliases' },
        multiple: true,
      },
    ]);
    expect(linkFieldsOf(individualProfile.schema)).toEqual([]);
  });

  it('marks only the whole-individual summary as derived', () => {
    expect(builtinProfiles.filter((p) => isDerived(p.schema))).toEqual([caseIndividualProfile]);
  });
});
