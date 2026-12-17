import { describe, expect, it } from 'vitest';
import type { CaseValue, ReadNotes } from './notes.ts';
import { labelId, relateTerms, sameVariant, scoreDraft, variantKey } from './score.ts';

const key = (variant: string, ids: { caid?: string; clinVarId?: string } = {}) =>
  variantKey({ variant, ...ids });

describe('variantKey', () => {
  it('reads the cDNA change without transcript or named bases', () => {
    expect(key('NM_213599.2:c.191dupA (p.Asn64Lys)').c).toBe('191dup');
    expect(key('c.2311_2312delCA').c).toBe('2311_2312del');
    expect(key('c. 655+1 G→A').c).toBe('655+1G>A');
  });

  it('reads the protein change in three-letter codes', () => {
    expect(key('p.R403Q').p).toBe('Arg403Gln');
    expect(key('p.(Trp402*)').p).toBe('Trp402Ter');
    expect(key('p.Asn64LysfsTer15').p).toBe('Asn64fs');
  });
});

describe('sameVariant', () => {
  it('matches on an ID, the cDNA change, or the protein change when the cDNA is missing', () => {
    expect(sameVariant(key('c.1A>G', { caid: 'CA1' }), key('c.2A>G', { caid: 'CA1' }))).toBe(true);
    expect(sameVariant(key('NM_1.2:c.191dup'), key('c.191dupA (p.Asn64Lys)'))).toBe(true);
    expect(sameVariant(key('p.W402X'), key('c.1205G>A (p.Trp402Ter)'))).toBe(true);
    expect(sameVariant(key('c.1205G>A (p.Trp402Ter)'), key('c.1206G>A (p.Trp402Ter)'))).toBe(false);
    expect(sameVariant(key('c.1534del (p.Ala512fs)'), key('c.1532_1534delG (p.A512Pfs*81)'))).toBe(
      true,
    );
    expect(sameVariant(key('Ala1457Thr'), key('c.4369G>A (p.Ala1457Thr)'))).toBe(true);
    expect(sameVariant(key('W402X'), key('p.Trp402Ter'))).toBe(true);
    expect(sameVariant(key('c. 655+1G>-'), key('NM_1.2:c.655+1G>A'))).toBe(true);
    expect(sameVariant(key('c. 655+1G>-'), key('c.1738C>T (p.R580W)'))).toBe(false);
  });
});

describe('labelId', () => {
  it('finds the part of a label that names the individual', () => {
    expect(labelId('Patient 3, male')).toBe('3');
    expect(labelId('Table 1, Patient 3')).toBe('3');
    expect(labelId('Patient 12 (Figure 2B, Supplementary Table S1)')).toBe('12');
    expect(labelId('#1.1, male, 18 years')).toBe('1.1');
    expect(labelId('CaseSA1')).toBe('sa1');
    expect(labelId('Family 2 patient II.1')).toBe('2/ii-1');
    expect(labelId('Family 1 proband III3')).toBe('1/iii-3');
    expect(labelId('Family 1, Ⅲ3')).toBe('1/iii-3');
    expect(labelId('Ⅲ3')).toBe('iii-3');
    expect(labelId('Family C proband')).toBe('proband-c');
    expect(labelId('Ovsyannikova Proband')).toBe('proband');
    expect(labelId("The proband's mother, female")).toBeUndefined();
  });

  it('does not take ages or years for identifiers', () => {
    expect(labelId('Proband, female, 3.5 years')).toBe('proband');
    expect(labelId('37-year-old male')).toBeUndefined();
    expect(labelId('Amirian_IV:2 3.5 year old female')).toBe('iv-2');
    expect(labelId('Skalníková_2022_II-1')).toBe('ii-1');
    expect(labelId('Family F28, patient')).toBe('f28');
  });
});

const individual = (case_: string, value: Omit<CaseValue, 'case'>, n: number) => ({
  annotation: `https://anncur.example/annotations/${n}`,
  level: 'individual' as const,
  value: { case: case_, ...value },
});
const notesOf = (...individuals: ReturnType<typeof individual>[]): ReadNotes => ({
  article: {},
  individuals,
  families: [],
  groups: [],
  other: [],
});

describe('scoreDraft', () => {
  const shared = [{ variant: 'c.191dupA' }];
  const notes = notesOf(
    individual(
      'Patient 1',
      {
        variants: shared,
        casePresentingHpos: [
          { id: 'HP:0003236', label: 'CK' },
          { id: 'HP:0003701', label: 'Proximal weakness' },
        ],
        diseaseAssertion: 'ANO5 myopathy',
      },
      1,
    ),
    individual('Patient 2', { variants: [...shared, { variant: 'c.2311_2312del' }] }, 2),
    individual('Patient 3', { variants: shared }, 3),
  );

  it('matches individuals by label rather than by a variant the cohort shares', () => {
    const score = scoreDraft(
      [
        { individual: '_:i2', value: { case: '#2, female', variants: [{ variant: 'c.191dup' }] } },
        {
          individual: '_:i1',
          value: {
            case: '#1, male',
            variants: [{ variant: 'c.191dup' }, { variant: 'c.191dup' }],
            casePresentingHpos: [
              { id: 'HP:0003701', label: 'Proximal muscle weakness' },
              { id: 'HP:0001324', label: 'Muscle weakness' },
            ],
            diseaseAssertion: 'ANO5-related myopathy',
          },
        },
        { individual: '_:i9', value: { case: '#9', variants: [{ variant: 'c.5A>G' }] } },
      ],
      notes,
    );
    expect(score.pairs.map((p) => [p.notes.case, p.draft.individual])).toEqual([
      ['Patient 1', '_:i1'],
      ['Patient 2', '_:i2'],
    ]);
    expect(score.missed).toEqual([
      { annotation: 'https://anncur.example/annotations/3', case: 'Patient 3' },
    ]);
    expect(score.extra).toEqual([{ individual: '_:i9', case: '#9' }]);
    expect(score.individuals).toMatchObject({ tp: 2, fp: 1, fn: 1 });
    // The homozygous variant written twice counts once.
    expect(score.variants).toMatchObject({ tp: 2, fp: 0, fn: 1 });
    expect(score.pairs[1]!.variants.missing).toEqual(['c.2311_2312del']);
    expect(score.presentingHpos).toMatchObject({ tp: 1, fp: 1, fn: 1, precision: 0.5 });
    expect(score.pairs[0]!.presentingHpos).toEqual({
      missing: ['HP:0003236'],
      extra: ['HP:0001324'],
    });
    // Whoever they are tied to: the cohort's variant is found for all three, unpaired Patient 3
    // included, and Patient 2's second one is not.
    expect(score.anywhere).toEqual({
      variants: { found: 3, total: 4 },
      presentingHpos: { found: 1, total: 2 },
      notHpos: { found: 0, total: 0 },
    });
    expect(score.text.diseaseAssertion).toEqual({
      both: 1,
      notesOnly: 0,
      draftOnly: 0,
      overlap: 0.8,
    });
  });

  it('pairs a pedigree position only within its family', () => {
    const families = notesOf(
      individual('Family 1 proband III3', {}, 1),
      individual('Family 2 proband II1', {}, 2),
    );
    const score = scoreDraft(
      [
        { individual: '_:a', value: { case: 'Ⅲ3' } },
        { individual: '_:b', value: { case: 'Family 4, II-1' } },
      ],
      families,
    );
    expect(score.pairs.map((p) => [p.notes.case, p.draft.individual])).toEqual([
      ['Family 1 proband III3', '_:a'],
    ]);
  });

  it("pairs a family's proband with the label that gives the proband's pedigree position", () => {
    const shared = [{ variant: 'c.1198C>T' }];
    const family = notesOf(
      individual('Family 5 II3', { variants: shared }, 1),
      individual('Family 5 proband I1', { variants: shared }, 2),
    );
    const score = scoreDraft(
      [{ individual: '_:p', value: { case: 'Family 5 proband', variants: shared } }],
      family,
    );
    expect(score.pairs.map((p) => [p.notes.case, p.draft.individual])).toEqual([
      ['Family 5 proband I1', '_:p'],
    ]);
  });

  it('matches on variants when a label is missing, but not when the labels disagree', () => {
    const unlabelled = scoreDraft(
      [{ individual: '_:i1', value: { case: 'proband', variants: shared } }],
      notesOf(individual('Family C proband', { variants: shared }, 1)),
    );
    expect(unlabelled.individuals).toMatchObject({ tp: 1, fp: 0, fn: 0 });
    const disagreeing = scoreDraft(
      [{ individual: '_:i5', value: { case: '#5', variants: shared } }],
      notesOf(individual('Patient 4', { variants: shared }, 1)),
    );
    expect(disagreeing.pairs).toEqual([]);
    expect(disagreeing.individuals).toMatchObject({ tp: 0, fp: 1, fn: 1, precision: 0, recall: 0 });
    const otherTable = scoreDraft(
      [
        {
          individual: '_:i8',
          value: { case: 'Patient 8 (Table 4)', variants: [{ variant: 'c.9A>T' }] },
        },
      ],
      notesOf(individual('Patient 8', { variants: shared }, 1)),
    );
    expect(otherTable.pairs).toEqual([]);
    // A curator's variant with only a readable position still tells two tables' patients apart.
    const positionOnly = scoreDraft(
      [
        {
          individual: '_:i8',
          value: { case: 'Patient 8 (Table 4)', variants: [{ variant: 'c.1738C>T' }] },
        },
      ],
      notesOf(individual('Patient 8', { variants: [{ variant: 'c. 655+1G>-' }] }, 1)),
    );
    expect(positionOnly.pairs).toEqual([]);
    // A variant written in words cannot be compared, so it does not keep two records apart.
    const inWords = scoreDraft(
      [
        {
          individual: '_:i1',
          value: {
            case: 'Proband (the 28-year-old male)',
            variants: [{ variant: 'ABCC8 missense mutation, alanine to threonine' }],
            casePresentingHpos: [{ id: 'HP:0001250', label: 'Seizure' }],
          },
        },
      ],
      notesOf(
        individual(
          'Ovsyannikova Proband',
          {
            variants: [{ variant: 'c.4369G>A (p.Ala1457Thr)' }],
            casePresentingHpos: [
              { id: 'HP:0001250', label: 'Seizure' },
              { id: 'HP:0000819', label: 'Diabetes' },
            ],
          },
          1,
        ),
      ),
    );
    expect(inWords.individuals).toMatchObject({ tp: 1, fp: 0, fn: 0 });
  });
});

describe('relateTerms', () => {
  // Muscle weakness > Proximal muscle weakness > Proximal upper limb muscle weakness; Myalgia elsewhere.
  const parents: Record<string, string> = {
    'HP:0003701': 'HP:0001324',
    'HP:0008997': 'HP:0003701',
    'HP:0003326': 'HP:0000001',
    'HP:0001324': 'HP:0000001',
  };
  const isA = (term: string, ancestor: string) => {
    for (let t: string | undefined = term; t; t = parents[t])
      if (t === ancestor) return Promise.resolve(true);
    return Promise.resolve(false);
  };
  const terms = (...ids: string[]) => ids.map((id) => ({ id, label: id }));

  it('credits terms above or below each other, one to one, apart from the exact figures', async () => {
    const score = scoreDraft(
      [
        {
          individual: '_:i1',
          value: {
            case: '#1',
            casePresentingHpos: terms('HP:0001324', 'HP:0008997', 'HP:0003326'),
          },
        },
      ],
      notesOf(
        individual(
          'Patient 1',
          { casePresentingHpos: terms('HP:0003701', 'HP:0001324', 'HP:0000002') },
          1,
        ),
      ),
    );
    await relateTerms(score, isA);
    expect(score.pairs[0]!.presentingHpos).toEqual({
      missing: ['HP:0000002'],
      extra: ['HP:0003326'],
      related: [{ notes: 'HP:0003701', draft: 'HP:0008997', draftIs: 'narrower' }],
    });
    expect(score.presentingHpos).toEqual({
      tp: 1,
      fp: 1,
      fn: 1,
      related: 1,
      precision: 1 / 3,
      recall: 1 / 3,
      lenientPrecision: 2 / 3,
      lenientRecall: 2 / 3,
    });
    expect(score.notHpos).toMatchObject({ tp: 0, related: 0, lenientPrecision: null });
  });
});
