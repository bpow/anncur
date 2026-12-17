/**
 * A draft's whole-individual records scored against curators' notes on the
 * same article (`notes.ts`): which individuals were found, and for those
 * found, how well their variants, phenotypes and text fields agree.
 *
 * Individuals are matched by the article's label for them, their variants and
 * their phenotypes, since curators and models name the same person
 * differently ("CaseSA1", "Patient 3, male"). Field scores are over matched
 * individuals only, so they measure what a model says about the people it
 * finds; finding them is the individual score.
 *
 * Phenotypes are scored on exact HPO IDs. `relateTerms` then credits a term
 * the curator and the model put at different depths of the same branch
 * ("Muscle weakness" for "Proximal muscle weakness"), as related, in separate
 * lenient figures. Terms that are only siblings are not related.
 */
import type { CaseValue, ReadNotes, Term, Variant } from './notes.ts';

export interface DraftIndividual {
  /** The `individual/1` item's local id. */
  individual: string;
  value: CaseValue;
}

export interface Counts {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
}

export interface TermCounts extends Counts {
  /** Terms paired with one above or below them in HPO, once `relateTerms` has run; neither tp, fp nor fn. */
  related?: number;
  /** Precision and recall with related terms counted as found. */
  lenientPrecision?: number | null;
  lenientRecall?: number | null;
}

export interface TermDiff {
  missing: string[];
  extra: string[];
  related?: { notes: string; draft: string; draftIs: 'broader' | 'narrower' }[];
}

export interface TextAgreement {
  both: number;
  notesOnly: number;
  draftOnly: number;
  /** Mean word overlap (F1) where both have the field. */
  overlap: number | null;
}

export interface Pair {
  notes: { annotation: string; case?: string };
  draft: { individual: string; case?: string };
  score: number;
  variants: { missing: string[]; extra: string[] };
  presentingHpos: TermDiff;
  notHpos: TermDiff;
}

export interface Score {
  individuals: Counts;
  variants: Counts;
  presentingHpos: TermCounts;
  notHpos: TermCounts;
  text: Record<TextField, TextAgreement>;
  /**
   * Each curated individual's values that occur anywhere in the draft, whoever they are tied to.
   * Against the paired tp, it tells a value never found from one tied to the wrong individual or
   * to an individual left unpaired.
   */
  anywhere: { variants: Found; presentingHpos: Found; notHpos: Found };
  pairs: Pair[];
  missed: { annotation: string; case?: string }[];
  extra: { individual: string; case?: string }[];
}

export interface Found {
  found: number;
  total: number;
}

const TEXT_FIELDS = [
  'diseaseAssertion',
  'familyInfo',
  'casePreviousTesting',
  'genotypingMethod',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];

const AA: Record<string, string> = {
  A: 'Ala',
  R: 'Arg',
  N: 'Asn',
  D: 'Asp',
  C: 'Cys',
  Q: 'Gln',
  E: 'Glu',
  G: 'Gly',
  H: 'His',
  I: 'Ile',
  L: 'Leu',
  K: 'Lys',
  M: 'Met',
  F: 'Phe',
  P: 'Pro',
  S: 'Ser',
  T: 'Thr',
  W: 'Trp',
  Y: 'Tyr',
  V: 'Val',
  X: 'Ter',
  '*': 'Ter',
};
const aa = (s: string) => (s.length === 1 ? (AA[s.toUpperCase()] ?? s) : s === 'Stop' ? 'Ter' : s);

export interface VariantKey {
  ids: Set<string>;
  /** The cDNA change, without transcript and without the bases a del or dup names. */
  c?: string;
  /** The protein change in three-letter codes; a frameshift without its new residue and stop. */
  p?: string;
  /** Where in the cDNA, even when the change is written in a way `c` cannot read ("c. 655+1G>-"). */
  position?: string;
  text: string;
}

export function variantKey(v: Pick<Variant, 'variant' | 'caid' | 'clinVarId'>): VariantKey {
  const ids = new Set<string>();
  if (v.caid) ids.add(`caid:${v.caid}`);
  if (v.clinVarId) ids.add(`clinvar:${v.clinVarId}`);
  const text = v.variant.replace(/→/g, '>').replace(/\s+/g, '');
  const key: VariantKey = { ids, text: v.variant };
  const c =
    /c\.([-*]?\d+(?:[+-]\d+)?(?:_[-*]?\d+(?:[+-]\d+)?)?)(delins[ACGT]+|del[ACGT]*|dup[ACGT]*|ins[ACGT]+|[ACGT]>[ACGT])/i.exec(
      text,
    );
  if (c) {
    const op = c[2]!.replace(/^(del|dup)[ACGT]+$/i, '$1');
    key.c = `${c[1]}${/>/.test(op) ? op.toUpperCase() : op.toLowerCase()}`;
  }
  const position = c?.[1] ?? /c\.([-*]?\d+(?:[+-]\d+)?(?:_[-*]?\d+(?:[+-]\d+)?)?)/i.exec(text)?.[1];
  if (position) key.position = position;
  // A one-letter residue before "fs" comes first, so that "A512Pfs" is not read as residue "Pfs".
  const p =
    /p\.\(?(?:([A-Z][a-z]{2})|([A-Z*]))(\d+)(?:(fs)|[A-Z*](fs)|([A-Z][a-z]{2})(fs)?|([A-Z*=])|(del|dup))?/.exec(
      text,
    );
  if (p) {
    const ref = aa(p[1] ?? p[2]!);
    const alt =
      p[4] ?? p[5] ?? (p[7] ? 'fs' : undefined) ?? (p[6] ? aa(p[6]) : p[8] ? aa(p[8]) : p[9]);
    key.p = `${ref}${p[3]}${alt ?? ''}`;
  } else if (!key.c) {
    // A protein change written without "p.": "Ala1457Thr", "W402X".
    const bare =
      /\b([A-Z][a-z]{2})(\d{1,4})([A-Z][a-z]{2}|fs)\b/.exec(text) ??
      /\b([ACDEFGHIKLMNPQRSTVWY])(\d{2,4})([ACDEFGHIKLMNPQRSTVWYX*])(?![A-Za-z0-9])/.exec(text);
    if (bare) key.p = `${aa(bare[1]!)}${bare[2]}${bare[3] === 'fs' ? 'fs' : aa(bare[3]!)}`;
  }
  return key;
}

/**
 * The same variant: a shared ID, the same cDNA change, or else the same
 * protein change. Two different substitutions are different variants even
 * with one protein change; a deletion or duplication can be written several
 * ways (c.1534del, c.1532_1534delG), so for those the protein change decides.
 */
export function sameVariant(a: VariantKey, b: VariantKey): boolean {
  for (const id of a.ids) if (b.ids.has(id)) return true;
  if (a.c && b.c) {
    if (a.c === b.c) return true;
    if (a.c.includes('>') && b.c.includes('>')) return false;
  }
  if (a.p && b.p) return a.p === b.p;
  // A change written so that only its position can be read still matches one at that position.
  return Boolean((!a.c || !b.c) && a.position && a.position === b.position);
}

/** Whether a variant says enough to disagree with another: an ID, a change, or at least a position. */
export function comparable(key: VariantKey): boolean {
  return key.ids.size > 0 || Boolean(key.c || key.p || key.position);
}

/** Distinct variants: a homozygous individual's variant written twice counts once. */
function distinct(variants: Variant[] | undefined): VariantKey[] {
  const keys: VariantKey[] = [];
  for (const v of variants ?? []) {
    const k = variantKey(v);
    if (!keys.some((x) => sameVariant(x, k))) keys.push(k);
  }
  return keys;
}

function compareVariants(notes: VariantKey[], draft: VariantKey[]) {
  const used = new Set<number>();
  const missing: string[] = [];
  for (const n of notes) {
    const i = draft.findIndex((d, j) => !used.has(j) && sameVariant(n, d));
    if (i < 0) missing.push(n.text);
    else used.add(i);
  }
  const extra = draft.filter((_, j) => !used.has(j)).map((d) => d.text);
  return { tp: used.size, missing, extra };
}

const termIds = (terms: Term[] | undefined) =>
  new Set((terms ?? []).flatMap((t) => (t.id ? [t.id] : [])));

function compareTerms(notes: Set<string>, draft: Set<string>) {
  const missing = [...notes].filter((id) => !draft.has(id));
  const extra = [...draft].filter((id) => !notes.has(id));
  return { tp: notes.size - missing.length, missing, extra };
}

/**
 * The part of a label that identifies the individual: a pedigree position
 * ("II-1"), else the first token that is a number, with any dots, dashes or
 * a few letters before it ("1.1", "3", "SA1", "F28"). Ages, years and table or
 * figure numbers are not identifiers, so "37-year-old male" has none.
 */
export function labelId(label: string | undefined): string | undefined {
  if (!label) return undefined;
  // NFKC turns a Roman numeral written as one character, "Ⅲ", into "III".
  const lower = label.normalize('NFKC').toLowerCase();
  const family = /\bfamily\s+([a-z0-9]+)\b/.exec(lower)?.[1];
  // The family is kept apart, so that its number is not taken for the individual's.
  const s = ` ${lower.replace(/_/g, ' ').replace(/\bfamily\s+[a-z0-9]+\b/, ' ')} `
    .replace(
      /\b(aged?\s+)?\d+(\.\d+)?\s*-?\s*(years?|yrs?|y\.?o\.?|months?|mos?|weeks?|wks?|days?|y|m)\b(\s*-?\s*old)?/g,
      ' ',
    )
    .replace(/\b(19|20)\d\d\b/g, ' ')
    // Where the individual appears is not who they are: "Table 1, Patient 3" is patient 3.
    .replace(/\b(supplementary\s+|suppl?\.?\s+)?(table|fig\.?|figure)\s*s?\d+[a-z]?\b/g, ' ')
    .replace(/\b(case|patient|proband|individual|subject|pt|no|family|fam)\b\.?/g, ' ')
    .replace(/(^|\s)(case|patient|individual)(?=[a-z0-9#])/g, '$1');
  // A pedigree position names someone only within a family: "II-1" of family 2 is not of family 4.
  const pedigree = /(?<![a-z0-9])([ivx]+)\s*[-.:]?\s*(\d+)(?![0-9])/.exec(s);
  if (pedigree) return `${family ? `${family}/` : ''}${pedigree[1]}-${pedigree[2]}`;
  const number = /(?<![a-z0-9.])#?\s*([a-z]{0,4}\d+(?:[.-]\d+)*[a-z]?)(?![a-z0-9])/.exec(s)?.[1];
  if (number) return number;
  return probandOf(label) ?? family;
}

const PROBAND = 'proband';

/**
 * Whom a label calls the proband, even beside another identifier: a case report's one patient is
 * "the proband", with a family's letter or number in a family study ("proband-c"); "the proband's
 * mother" is someone else.
 */
function probandOf(label: string): string | undefined {
  const lower = label.normalize('NFKC').toLowerCase();
  if (!/\bproband\b(?!['’]s)/.test(lower) || /\bproband['’]s\b/.test(lower)) return undefined;
  const family = /\bfamily\s+([a-z0-9]+)\b/.exec(lower)?.[1];
  return family ? `${PROBAND}-${family}` : PROBAND;
}

/**
 * The same label id, letting a bare number match one with a prefix ("3" and "P3"), and a pedigree
 * position match one with its family ("II-1" and "2/II-1").
 */
function sameLabel(a: string, b: string): boolean {
  if (a.includes('/') !== b.includes('/')) return a.split('/').pop() === b.split('/').pop();
  const bare = (x: string) => x.replace(/^[a-z]{1,2}(?=\d)/, '');
  return a === b || (/^\d/.test(a) && bare(b) === a) || (/^\d/.test(b) && bare(a) === b);
}

const STOP = new Set([
  'the',
  'and',
  'with',
  'was',
  'were',
  'for',
  'from',
  'that',
  'not',
  'his',
  'her',
]);
const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );

function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((w) => y.has(w)).length;
  return (2 * shared) / (x.size + y.size);
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  const union = new Set([...a, ...b]).size;
  return union ? [...a].filter((x) => b.has(x)).length / union : 0;
};

/** How likely two records are the same person; 0 when nothing ties them. */
function likeness(notes: CaseValue, draft: CaseValue): number {
  const a = labelId(notes.case);
  const b = labelId(draft.case);
  // Two labels that name different people outweigh a variant they share.
  // "The proband" against a specific label, or against a family's proband, is unknown, not a
  // conflict: an article may use both for one person.
  const soft = (x: string) => x.startsWith(PROBAND);
  // "Family 5 proband" is the "Family 5 proband I1" whose pedigree position is its label id.
  const family = (x: string | undefined) => x !== undefined && x !== PROBAND && soft(x);
  const label =
    (family(a) && a === probandOf(draft.case ?? '')) ||
    (family(b) && b === probandOf(notes.case ?? ''))
      ? 1
      : a === undefined ||
          b === undefined ||
          soft(a) !== soft(b) ||
          (soft(a) && (a === PROBAND) !== (b === PROBAND))
        ? 0
        : sameLabel(a, b)
          ? 1
          : -1;
  const nv = distinct(notes.variants);
  const dv = distinct(draft.variants);
  const shared = compareVariants(nv, dv).tp;
  // Any shared variant ties them: one side may list a second gene's, or curators one allele per note.
  // Variants with nothing in common count against them, so that two tables' "Patient 8" are not
  // paired; but only variants that can be compared, since one written in words says nothing.
  const variants = shared
    ? shared / Math.min(nv.length, dv.length)
    : nv.some(comparable) && dv.some(comparable)
      ? -2 / 3
      : 0;
  const hpos = jaccard(termIds(notes.casePresentingHpos), termIds(draft.casePresentingHpos));
  return 2 * label + 1.5 * variants + hpos;
}

// A label, or the same variants where one side has no label to compare.
const MATCH = 1.5;

const ratio = (a: number, b: number) => (b ? a / b : null);

const counts = (tp: number, fp: number, fn: number): Counts => ({
  tp,
  fp,
  fn,
  precision: ratio(tp, tp + fp),
  recall: ratio(tp, tp + fn),
});

/** Whether `term` is `ancestor` or below it in HPO. */
export type IsA = (term: string, ancestor: string) => Promise<boolean>;

/**
 * Pairs each matched individual's missing curator terms with extra draft
 * terms above or below them in HPO, one to one, and adds the lenient figures.
 * Changes and returns `score`.
 */
export async function relateTerms(score: Score, isA: IsA): Promise<Score> {
  for (const field of ['presentingHpos', 'notHpos'] as const) {
    let related = 0;
    for (const pair of score.pairs) {
      const { missing, extra } = pair[field];
      const left = [...extra];
      const still: string[] = [];
      const links: NonNullable<TermDiff['related']> = [];
      for (const notes of missing) {
        let link: (typeof links)[number] | undefined;
        for (const draft of left) {
          if (await isA(draft, notes)) link = { notes, draft, draftIs: 'narrower' };
          else if (await isA(notes, draft)) link = { notes, draft, draftIs: 'broader' };
          if (link) break;
        }
        if (link) {
          links.push(link);
          left.splice(left.indexOf(link.draft), 1);
        } else {
          still.push(notes);
        }
      }
      pair[field] = { missing: still, extra: left, related: links };
      related += links.length;
    }
    const { tp, fp, fn } = score[field];
    score[field] = {
      ...counts(tp, fp - related, fn - related),
      precision: ratio(tp, tp + fp),
      recall: ratio(tp, tp + fn),
      related,
      lenientPrecision: ratio(tp + related, tp + fp),
      lenientRecall: ratio(tp + related, tp + fn),
    };
  }
  return score;
}

export function scoreDraft(draft: readonly DraftIndividual[], notes: ReadNotes): Score {
  const candidates: { n: number; d: number; score: number }[] = [];
  notes.individuals.forEach((ni, n) =>
    draft.forEach((di, d) => {
      const score = likeness(ni.value, di.value);
      if (score >= MATCH) candidates.push({ n, d, score });
    }),
  );
  candidates.sort((a, b) => b.score - a.score);
  const takenN = new Set<number>();
  const takenD = new Set<number>();
  const matched: typeof candidates = [];
  for (const c of candidates) {
    if (takenN.has(c.n) || takenD.has(c.d)) continue;
    takenN.add(c.n);
    takenD.add(c.d);
    matched.push(c);
  }
  matched.sort((a, b) => a.n - b.n);

  const totals = { variants: [0, 0, 0], presentingHpos: [0, 0, 0], notHpos: [0, 0, 0] };
  const add = (key: keyof typeof totals, tp: number, fp: number, fn: number) => {
    const t = totals[key];
    t[0]! += tp;
    t[1]! += fp;
    t[2]! += fn;
  };
  const text = Object.fromEntries(
    TEXT_FIELDS.map((f) => [f, { both: 0, notesOnly: 0, draftOnly: 0, sum: 0 }]),
  ) as Record<TextField, { both: number; notesOnly: number; draftOnly: number; sum: number }>;

  const pairs: Pair[] = matched.map(({ n, d, score }) => {
    const nv = notes.individuals[n]!.value;
    const dv = draft[d]!.value;
    const v = compareVariants(distinct(nv.variants), distinct(dv.variants));
    add('variants', v.tp, v.extra.length, v.missing.length);
    const ph = compareTerms(termIds(nv.casePresentingHpos), termIds(dv.casePresentingHpos));
    add('presentingHpos', ph.tp, ph.extra.length, ph.missing.length);
    const not = compareTerms(termIds(nv.caseNotHpos), termIds(dv.caseNotHpos));
    add('notHpos', not.tp, not.extra.length, not.missing.length);
    for (const f of TEXT_FIELDS) {
      const a = nv[f];
      const b = dv[f];
      if (a && b) {
        text[f].both++;
        text[f].sum += overlap(a, b);
      } else if (a) text[f].notesOnly++;
      else if (b) text[f].draftOnly++;
    }
    return {
      notes: {
        annotation: notes.individuals[n]!.annotation,
        ...(nv.case ? { case: nv.case } : {}),
      },
      draft: { individual: draft[d]!.individual, ...(dv.case ? { case: dv.case } : {}) },
      score: Math.round(score * 100) / 100,
      variants: { missing: v.missing, extra: v.extra },
      presentingHpos: { missing: ph.missing, extra: ph.extra },
      notHpos: { missing: not.missing, extra: not.extra },
    };
  });

  const missed = notes.individuals
    .filter((_, n) => !takenN.has(n))
    .map((ni) => ({
      annotation: ni.annotation,
      ...(ni.value.case ? { case: ni.value.case } : {}),
    }));
  const extra = draft
    .filter((_, d) => !takenD.has(d))
    .map((di) => ({
      individual: di.individual,
      ...(di.value.case ? { case: di.value.case } : {}),
    }));

  // Each curated individual's values, found when any suggestion has them.
  const draftVariants = distinct(draft.flatMap((d) => d.value.variants ?? []));
  const found = (each: (v: CaseValue) => Found): Found =>
    notes.individuals.reduce(
      (sum, ni) => {
        const f = each(ni.value);
        return { found: sum.found + f.found, total: sum.total + f.total };
      },
      { found: 0, total: 0 },
    );
  const terms = (pick: (v: CaseValue) => Term[] | undefined): Found => {
    const inDraft = termIds(draft.flatMap((d) => pick(d.value) ?? []));
    return found((v) => {
      const ids = termIds(pick(v));
      return { found: compareTerms(ids, inDraft).tp, total: ids.size };
    });
  };
  const anywhere = {
    variants: found((v) => {
      const keys = distinct(v.variants);
      return {
        found: keys.filter((k) => draftVariants.some((d) => sameVariant(k, d))).length,
        total: keys.length,
      };
    }),
    presentingHpos: terms((v) => v.casePresentingHpos),
    notHpos: terms((v) => v.caseNotHpos),
  };

  return {
    individuals: counts(matched.length, extra.length, missed.length),
    variants: counts(...(totals.variants as [number, number, number])),
    presentingHpos: counts(...(totals.presentingHpos as [number, number, number])),
    notHpos: counts(...(totals.notHpos as [number, number, number])),
    text: Object.fromEntries(
      TEXT_FIELDS.map((f) => {
        const { sum, ...rest } = text[f];
        return [
          f,
          { ...rest, overlap: rest.both ? Math.round((sum / rest.both) * 100) / 100 : null },
        ];
      }),
    ) as Record<TextField, TextAgreement>,
    anywhere,
    pairs,
    missed,
    extra,
  };
}
