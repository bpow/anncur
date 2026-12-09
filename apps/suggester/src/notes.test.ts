import { describe, expect, it } from 'vitest';
import { fieldsOf, labelTerms, readNotes, termsOf } from './notes.ts';

let n = 0;
const note = (markdown: string, tags: string[] = [], quote = 'Patient 1') => ({
  id: `https://anncur.example/annotations/${++n}`,
  body: [
    { type: 'TextualBody', purpose: 'commenting', format: 'text/markdown', value: markdown },
    ...tags.map((value) => ({ type: 'TextualBody', purpose: 'tagging', value })),
  ],
  target: [
    {
      source: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC0000001/',
      selector: [{ type: 'TextQuoteSelector', exact: quote }],
    },
  ],
});

describe('fieldsOf', () => {
  it('reads keys with the colon inside or after the bold, and drops separators', () => {
    expect(fieldsOf('**Case#:** Patient 3\n\n**Variant**: c.1A>G\n___\n**Empty:**')).toEqual([
      { key: 'Case#', value: 'Patient 3' },
      { key: 'Variant', value: 'c.1A>G' },
      { key: 'Empty', value: '' },
    ]);
  });
});

describe('termsOf', () => {
  it('pairs IDs with the labels written beside them', () => {
    expect(termsOf('Short stature, joint stiffness (HP:0004322, HP:0001387)', [])).toEqual([
      { id: 'HP:0004322', label: 'Short stature' },
      { id: 'HP:0001387', label: 'joint stiffness' },
    ]);
  });

  it('leaves labels to lookup when the counts differ', () => {
    const warnings: string[] = [];
    expect(termsOf('HP:0004322, HP:0001387.', warnings)).toEqual([
      { id: 'HP:0004322', label: 'HP:0004322' },
      { id: 'HP:0001387', label: 'HP:0001387' },
    ]);
    expect(warnings).toEqual([]);
    termsOf('HP:0004322, HP:0001387 (Short stature)', warnings);
    expect(warnings).toHaveLength(1);
  });
});

describe('readNotes', () => {
  it('reads an individual into the case-individual shape', () => {
    const individual = note(
      [
        '**Case#:** Patient 3, male, 12 years',
        '**DiseaseAssertion:** Hypertrophic cardiomyopathy',
        '**FamilyInfo:** N/A',
        '**ParentalGenotype:** Father heterozygous',
        '**CasePresentingHPOs:** HP:0001639 (Hypertrophic cardiomyopathy)',
        '**CaseHPOFreeText:** Septal thickness 25 mm',
        '**CaseNotHPOs:** NR',
        '**CasePreviousTesting:** Echocardiography',
        '**CaseGenotypingMethod:** Gene panel',
        '___',
        '**Variant:** NM_000257.4(MYH7):c.1208G>A (p.Arg403Gln)\n\nSeen in two other probands.',
        '**ClinVar:** 14089 https://www.ncbi.nlm.nih.gov/clinvar/variation/14089/',
        '**CAID:** CA:000123',
        '**gnomAD:** absent',
        '**Zygosity:** Heterozygous',
        '**CaseEnzymeAssay:** normal',
      ].join('\n\n'),
      ['CaseInfo', 'Individual'],
    );
    const { individuals, article } = readNotes([
      note('**PMID:** 1\n\n**Gene:** MYH7 (HGNC:7577)\n\n**MonDO:** 0005045', ['General']),
      individual,
    ]);
    expect(article).toEqual({ gene: 'MYH7', mondo: '0005045' });
    expect(individuals).toEqual([
      {
        annotation: individual.id,
        level: 'individual',
        value: {
          case: 'Patient 3',
          diseaseAssertion: 'Hypertrophic cardiomyopathy',
          familyInfo: 'ParentalGenotype: Father heterozygous',
          casePresentingHpos: [
            { id: 'HP:0001639', label: 'Hypertrophic cardiomyopathy' },
            { label: 'Septal thickness 25 mm' },
          ],
          casePreviousTesting: 'Echocardiography',
          genotypingMethod: 'Gene panel',
          variants: [
            {
              geneName: 'MYH7',
              variant: 'NM_000257.4(MYH7):c.1208G>A (p.Arg403Gln)',
              clinVarId: '14089',
              caid: 'CA000123',
              gnomad: 'absent',
            },
          ],
        },
        details: 'male, 12 years; Zygosity: Heterozygous',
        unmapped: ['CaseEnzymeAssay'],
      },
    ]);
  });

  it('keeps numbered variants, gene-named variants and their IDs apart', () => {
    const [numbered, named] = readNotes([
      note(
        '**CaseP1:** female\n\n**CasePresentingHPOs:** HP:0001639\n\n**Variant1:** c.1A>G\n\n**Variant2:** c.2C>T\n\n**Variant1ClinVarID:** 11\n\n**Variant2CAID:** CA22',
        ['CaseInfo'],
      ),
      note(
        '**Case:** II-1\n\n**CasePresentingHPOs:** HP:0001639\n\n**(1) TTN Variant:** c.3G>A\n\n**LegacyVariant:** G1A\n\n**ClinVar:** 33\n\n**(2) RBM20 Variant:** c.4T>C',
        ['CaseInfo'],
      ),
    ]).individuals;
    expect(numbered!.value.case).toBe('CaseP1');
    expect(numbered!.value.variants).toEqual([
      { variant: 'c.1A>G', clinVarId: '11' },
      { variant: 'c.2C>T', caid: 'CA22' },
    ]);
    expect(named!.value.variants).toEqual([
      { geneName: 'TTN', variant: 'c.3G>A', clinVarId: '33' },
      { geneName: 'RBM20', variant: 'c.4T>C' },
    ]);
  });

  it('splits both alleles written in one field, with their IDs', () => {
    const [one] = readNotes([
      note(
        '**Case#:** 25\n\n**CasePresentingHPOs:** HP:0003701\n\n**Variant:** Variant 1: c.191dup (p.Asn64fs), Variant 2: c.2311_2312del\n\n**ClinVar:** Variant 1: 2164, Variant 2: 39277\n\n**gnomAD:** Variant 1: 0.0027, Variant 2: Not reported',
        ['CaseInfo'],
      ),
    ]).individuals;
    expect(one!.value.variants).toEqual([
      { variant: 'c.191dup (p.Asn64fs)', clinVarId: '2164', gnomad: '0.0027' },
      { variant: 'c.2311_2312del', clinVarId: '39277' },
    ]);
  });

  it('takes what an individual refers to from the only family note', () => {
    const notes = readNotes([
      note(
        '**CaseA2:** male\n\n**CasePresentingHPOs:** HP:0001250\n\n**CaseGenotypingMethod:** See Family\n\n**Variant:** See Family',
        ['CaseInfo'],
      ),
      note(
        '**FamilyA:** Serbia\n\n**FamilyPresentingHPOs:** HP:0001250\n\n**FamilyGenotypingMethod:** Sanger sequencing\n\n**Variant:** c.5A>T\n\n**Affected:** 2\n\n**Segregations:** 1',
        ['Family'],
      ),
    ]);
    expect(notes.families).toHaveLength(1);
    expect(notes.families[0]!.name).toBe('FamilyA');
    expect(notes.families[0]!.value.familyInfo).toBe('Affected: 2; Segregations: 1');
    expect(notes.individuals[0]!.value).toMatchObject({
      genotypingMethod: 'Sanger sequencing',
      variants: [{ variant: 'c.5A>T' }],
    });
  });

  it('warns instead of guessing which of several groups is meant', () => {
    const group = (name: string) =>
      note(`**GroupName:** ${name}\n\n**GroupGenotypingMethod:** exome`, ['Group']);
    const notes = readNotes([
      note('**Case:** P1\n\n**CaseGenotypingMethod:** same as group\n\n**Variant:** c.1A>G', [
        'CaseInfo',
      ]),
      group('one'),
      group('two'),
    ]);
    expect(notes.groups.map((g) => g.name)).toEqual(['one', 'two']);
    expect(notes.individuals[0]!.value.genotypingMethod).toBeUndefined();
    expect(notes.individuals[0]!.warnings).toEqual([
      'genotypingMethod refers to the group, but the article has 2 group notes',
    ]);
  });

  it('sets aside notes that are not about individuals, families or groups', () => {
    const notes = readNotes([note('**ExperimentName:** Western blot', ['ExperimentalAssay'])]);
    expect(notes.individuals).toEqual([]);
    expect(notes.other).toHaveLength(1);
  });
});

describe('labelTerms', () => {
  it('fills the labels of terms given only by ID', async () => {
    const notes = readNotes([
      note('**Case:** P1\n\n**CasePresentingHPOs:** HP:0001250\n\n**Variant:** c.1A>G', [
        'CaseInfo',
      ]),
    ]);
    await labelTerms(notes, (ids) => Promise.resolve(new Map(ids.map((id) => [id, 'Seizure']))));
    expect(notes.individuals[0]!.value.casePresentingHpos).toEqual([
      { id: 'HP:0001250', label: 'Seizure' },
    ]);
  });
});
