/**
 * Curators' Markdown notes, written with ClinGen's Hypothes.is templates
 * (Case-Individuals, Family, Group), read into the `case-individual/1` shape
 * that `summarize` gives for a draft, so that a model's suggestions can be
 * compared with what curators recorded for the same article.
 *
 * The notes follow the templates loosely: field names vary in case, spacing
 * and spelling between curation groups, empty fields are written as "N/A",
 * and an individual's field may say "same as group" or "see family". What
 * cannot be read is reported, not guessed.
 */
import { commentOf, quoteOf, tagsOf, type AnnotationLike } from '@anncur/model';

export interface Term {
  id?: string;
  label: string;
}

export interface Variant {
  geneName?: string;
  variant: string;
  clinVarId?: string;
  caid?: string;
  gnomad?: string;
  variantEvidence?: string;
}

/** A `case-individual/1` value; `case` and `variants` may be missing when the note lacks them. */
export interface CaseValue {
  case?: string;
  diseaseAssertion?: string;
  familyInfo?: string;
  casePresentingHpos?: Term[];
  caseNotHpos?: Term[];
  casePreviousTesting?: string;
  genotypingMethod?: string;
  previouslyPublished?: string;
  supplementalData?: string;
  variants?: Variant[];
}

export type Level = 'individual' | 'family' | 'group' | 'article' | 'other';

export interface ReadNote {
  /** The annotation's IRI. */
  annotation: string;
  level: Level;
  /** For a family or group, its name. */
  name?: string;
  value: CaseValue;
  /** What the note says that no field of the value holds: demographics, zygosity, counts. */
  details?: string;
  /** Field names that were not recognised. */
  unmapped?: string[];
  warnings?: string[];
}

export interface Article {
  gene?: string;
  hgnc?: string;
  disease?: string;
  mondo?: string;
  inheritance?: string;
}

export interface ReadNotes {
  article: Article;
  individuals: ReadNote[];
  families: ReadNote[];
  groups: ReadNote[];
  /** Notes of no level above: experimental evidence, variant-only notes and the like. */
  other: string[];
}

interface Field {
  key: string;
  value: string;
}

/** `**Key:** value` pairs, in order. The colon may be inside or after the bold. */
export function fieldsOf(markdown: string): Field[] {
  const parts = markdown.split(/\*\*([^*\n]{1,80}?)\*\*/);
  const fields: Field[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const key = parts[i]!.trim().replace(/:$/, '').trim();
    const value = parts[i + 1]!.replace(/^\s*:/, '')
      .replace(/^\s*_{3,}\s*$/gm, '')
      .trim();
    if (key) fields.push({ key, value });
  }
  return fields;
}

const norm = (key: string) => key.toLowerCase().replace(/[^a-z0-9#]/g, '');

const EMPTY =
  /^(n\/?a|na|nr|none|no|or|unknown|tbd|-+|\.|\?|not (reported|available|provided|specified|applicable|mentioned|noted|stated|found)|no additional variants.*)\.?$/i;
const isEmpty = (value: string) => !value || EMPTY.test(value.trim());

/** "same as group", "see Family", "See Group Phenotypes". */
const REFERENCE = /^(same as|see)\s+(the\s+)?(group|family)\b/i;

type Slot =
  | 'presenting'
  | 'presentingFree'
  | 'not'
  | 'notFree'
  | 'previousTesting'
  | 'genotypingMethod'
  | 'method'
  | 'disease'
  | 'familyInfo'
  | 'family'
  | 'previouslyPublished'
  | 'supplementalData'
  | 'details'
  | 'name'
  | 'gene';

/** Field names, after any Case/Family/Group prefix, and what they hold. */
const SLOTS: [RegExp, Slot][] = [
  [/^(presenting)?(hpos?|phenotypes?)(free|text)/, 'presentingFree'],
  [/^not(hpos?|phenotypes?)(free|text)/, 'notFree'],
  [/^(presenting)?(hpos?|phenotypes?)$/, 'presenting'],
  [/^not(hpos?|phenotypes?)$/, 'not'],
  [/^(full|additional)?previou?s?testing$/, 'previousTesting'],
  [/^genotypingmethods?$/, 'genotypingMethod'],
  [/^method\d*$/, 'method'],
  [/^disease(asser?t\w*)?$/, 'disease'],
  [/^familyinfo$/, 'familyInfo'],
  [
    /^(parentalgenotypes?|parentaltesting|consanguinity|affected|unaffected|segregations?|addsegregationinfo|segregationinfo|elod|publishedlod)$/,
    'family',
  ],
  [/^(previouslypublished|pmids|alsopublished)$/, 'previouslyPublished'],
  [/^supplementaldata$/, 'supplementalData'],
  [
    /^(addinfo|additionalinfo|additionalinformation|notes|zygosity|countryorigin|ethnicity|race|agerange|totalnumber|numbermales|numberfemales|demographics)$/,
    'details',
  ],
  [/^(familyname|groupname|probandlabel)$/, 'name'],
  [/^(gene|genename)$/, 'gene'],
];

function slotOf(key: string): Slot | undefined {
  const n = norm(key);
  for (const candidate of [n, n.replace(/^(case|family|group)/, '')]) {
    if (!candidate) continue;
    const found = SLOTS.find(([re]) => re.test(candidate));
    if (found) return found[1];
  }
  return undefined;
}

// Article-level fields of the "General" note.
const ARTICLE = /^(pmid|gene|hgnc|hgncid|disease|mondo|mondoid|inheritance|inheritancepattern)$/;

// Case-sensitive, so that a gene symbol before "Variant" is not confused with a word.
const VARIANT_START =
  /^(?:\((\d+)\)\s*)?(?:([A-Z][A-Z0-9-]{1,15})\s+)?(?:([Ll]egacy|[Dd]e novo)\s*)?(?:[Vv]ariant)\s*(\d*)(?:\s*[-–].*)?$/;
const VARIANT_ID =
  /^(?:variant(\d+))?(clinvarid|clinvar|caid|clinvarorcaid|gnomad|variantevidence)$/;
const OTHER_VARIANTS = /^(multiplegenevariants|additionalvariants|othervariants?|favariants)$/;
const LOOKS_LIKE_VARIANT = /([cgmnpr]\.\s*\S|\b(del|dup|ins)\b|>|IVS|\bex(on)?\s*\d)/i;
const LABEL_KEY = /^(case|patient|proband|individual)/i;
const HPO = /HP:?\s?(\d{7})/g;

/** A variant as written, without the commentary curators add in a paragraph after it. */
const variantText = (value: string) =>
  clip(
    value
      .split(/\n\s*\n/)[0]!
      .replace(/\s+/g, ' ')
      .trim(),
    200,
  );

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function clinVarIdOf(value: string): string | undefined {
  const url = /clinvar\/variation\/(\d+)/i.exec(value);
  if (url) return url[1];
  return /^\D{0,20}?(\d{1,12})\b/
    .exec(value.replace(/CA:?\s?\d+/gi, ''))?.[1]
    ?.replace(/^0+(?=\d)/, '');
}

const caidOf = (value: string) => {
  const m = /\bCA:?\s?(\d+)/i.exec(value);
  return m ? `CA${m[1]}` : undefined;
};

const geneOfVariant = (value: string) =>
  /\(([A-Z][A-Z0-9-]{1,15})\)\s*:\s*[cgmnp]\./.exec(value)?.[1];

/** "Variant 1: c.1A>G, Variant 2: c.2C>T" as its numbered parts; none when it is not written so. */
function numbered(value: string): [string, string][] {
  const parts = value.split(/(?:^|[,;\n]\s*)Variant\s*(\d+)\s*:\s*/i);
  const out: [string, string][] = [];
  for (let i = 1; i < parts.length; i += 2) out.push([parts[i]!, parts[i + 1]!.trim()]);
  return out;
}

function setId(item: Partial<Variant>, what: string, value: string) {
  if (what === 'gnomad') item.gnomad = clip(value.replace(/\s+/g, ' '), 200);
  else if (what === 'variantevidence') item.variantEvidence = clip(value, 2000);
  else {
    const caid = caidOf(value);
    if (caid) item.caid ??= caid;
    if (what !== 'caid') {
      const clinVar = clinVarIdOf(value);
      if (clinVar) item.clinVarId ??= clinVar;
    }
  }
}

/** Terms from an HPO field: IDs paired with the labels written beside them when their counts agree. */
export function termsOf(text: string, warnings: string[]): Term[] {
  const ids = [...text.matchAll(HPO)].map((m) => `HP:${m[1]}`);
  if (!ids.length) return [];
  const labels = text
    .replace(HPO, ' ')
    .replace(/[()[\]]/g, ' ')
    .split(/[,;\n]/)
    .map((s) => s.trim().replace(/^[-–•*]+\s*/, ''))
    .filter((s) => /[a-z]/i.test(s) && !/^(and|n\/?a)$/i.test(s));
  if (labels.length && labels.length !== ids.length) {
    warnings.push(`${ids.length} HPO IDs but ${labels.length} labels: labels left to lookup`);
  }
  return ids.map((id, i) => ({
    id,
    label: labels.length === ids.length ? clip(labels[i]!, 500) : id,
  }));
}

function addTerms(list: Term[], terms: Term[]) {
  for (const t of terms) {
    const same = list.some((x) => (t.id ? x.id === t.id : !x.id && x.label === t.label));
    if (!same) list.push(t);
  }
}

interface Parsed {
  level: Level;
  label?: string;
  name?: string;
  value: CaseValue;
  /** Slots that refer to the family or group note instead of holding a value. */
  references: Map<keyof CaseValue, 'family' | 'group'>;
  details: string[];
  unmapped: string[];
  warnings: string[];
  article: Article;
}

function levelOf(fields: Field[], tags: string[]): Level {
  const keys = fields.map((f) => norm(f.key));
  const tagSet = new Set(tags.map((t) => t.toLowerCase()));
  if (
    keys.some((k) => /^group(presenting|not|name|genotyping|previous|method|addinfo)/.test(k)) ||
    tagSet.has('group') ||
    tagSet.has('groupinfo')
  ) {
    return 'group';
  }
  const familyLabel = /^family\s*[\w-]+$/i;
  if (
    keys.some((k) =>
      /^(family(name|presenting|not|genotyping|previous|method|addinfo|pmids)|segregations?|elod|publishedlod|probandlabel)/.test(
        k,
      ),
    ) ||
    (fields[0] && familyLabel.test(fields[0].key) && norm(fields[0].key) !== 'familyinfo')
  ) {
    return 'family';
  }
  const caseSlots = fields.filter((f) => {
    const s = slotOf(f.key);
    return (s && s !== 'gene') || VARIANT_START.test(f.key);
  }).length;
  const labelled = fields.some((f) => LABEL_KEY.test(f.key) && !slotOf(f.key));
  const caseTag = ['caseinfo', 'individual', 'case-individual', 'case'].some((t) => tagSet.has(t));
  if ((labelled || caseTag) && caseSlots >= 2) return 'individual';
  if (keys.some((k) => ARTICLE.test(k))) return 'article';
  return 'other';
}

function parse(markdown: string, tags: string[], quote: string | undefined): Parsed {
  const fields = fieldsOf(markdown);
  const p: Parsed = {
    level: levelOf(fields, tags),
    value: {},
    references: new Map(),
    details: [],
    unmapped: [],
    warnings: [],
    article: {},
  };
  const presenting: Term[] = [];
  const not: Term[] = [];
  const family: string[] = [];
  const methods: string[] = [];
  type Draft = Partial<Variant> & { legacy?: string };
  const variants: Draft[] = [];
  let current: Draft | undefined;
  let gene = tags
    .find((t) => /^gene:/i.test(t))
    ?.slice(5)
    .trim();

  const added = () => {
    const item: Draft = {};
    variants.push(item);
    return (current = item);
  };
  const variantAt = (n: string | undefined) => {
    if (!n) return current ?? added();
    const i = Number(n) - 1;
    while (variants.length <= i) variants.push({});
    return (current = variants[i]!);
  };
  const refer = (slot: keyof CaseValue, value: string) => {
    const m = REFERENCE.exec(value);
    if (!m) return false;
    p.references.set(slot, m[3]!.toLowerCase() as 'family' | 'group');
    return true;
  };

  for (const [index, { key, value }] of fields.entries()) {
    const n = norm(key);
    const slot = slotOf(key);
    const start = VARIANT_START.exec(key);
    const id = VARIANT_ID.exec(n);

    if (p.level === 'article' || (ARTICLE.test(n) && !slot)) {
      if (isEmpty(value)) continue;
      if (n === 'gene') p.article.gene = value.split(/[\s,(;]/)[0]!;
      else if (n.startsWith('hgnc')) p.article.hgnc = value.replace(/\D/g, '');
      else if (n.startsWith('mondo')) p.article.mondo = value.replace(/\D/g, '');
      else if (n === 'disease') p.article.disease = value;
      else if (n.startsWith('inheritance')) p.article.inheritance = value;
      continue;
    }

    if (start && !slot) {
      const [, ordinal, keyGene, kind, number] = start;
      const legacy = kind?.toLowerCase() === 'legacy';
      // IDs written before the variant belong to it, and a legacy name to the variant before it.
      const item =
        legacy && current && !current.legacy
          ? current
          : number || ordinal
            ? variantAt(number || ordinal)
            : current && !current.variant && !current.legacy
              ? current
              : added();
      if (keyGene) item.geneName = keyGene;
      if (refer('variants', value)) continue;
      if (isEmpty(value)) continue;
      const parts = legacy || number || ordinal ? [] : numbered(value);
      if (parts.length) {
        for (const [i, text] of parts) if (!isEmpty(text)) variantAt(i).variant = variantText(text);
      } else if (legacy) item.legacy = value;
      else item.variant = variantText(value);
      continue;
    }
    if (id) {
      if (isEmpty(value)) continue;
      const what = id[2]!;
      const parts = id[1] ? [] : numbered(value);
      for (const [i, text] of parts.length ? parts : [[id[1], value] as const]) {
        if (!isEmpty(text)) setId(variantAt(i), what, text);
      }
      continue;
    }
    if (n === 'hgvs') {
      // Another spelling of the variant the note is on, or the note's only one.
      const item = variantAt(undefined);
      if (!isEmpty(value) && !REFERENCE.test(value)) item.variant ??= variantText(value);
      continue;
    }
    if (OTHER_VARIANTS.test(n)) {
      if (!isEmpty(value) && LOOKS_LIKE_VARIANT.test(value)) {
        variants.push({ variant: variantText(value) });
      }
      continue;
    }

    if (
      !slot &&
      p.label === undefined &&
      p.level !== 'other' &&
      (index === 0 || /^(case|patient|proband|individual)\s*[#\d]/i.test(key))
    ) {
      // The first field names the individual, family or group: "Case#: Patient 3", "CaseSA1: Male", "FamilySA2: Serbia".
      const suffix = key.replace(/^(case|patient|proband|individual|family|group)\s*/i, '');
      const fromKey = suffix && !/^[#\s:]*(info)?$/i.test(suffix);
      const head = value.split(/[,;(\n]/)[0]!.trim();
      const label = fromKey ? key : head || undefined;
      const rest = fromKey ? value : value.slice(head.length).replace(/^[\s,;]+/, '');
      if (label && !isEmpty(label)) p.label = clip(label, 200);
      if (rest && !isEmpty(rest)) p.details.push(rest);
      if (/^supplement/i.test(key)) p.value.supplementalData = clip(`${key} ${value}`.trim(), 200);
      continue;
    }
    if (!slot && /^supplement/i.test(key)) {
      p.value.supplementalData ??= clip(`${key} ${value}`.trim(), 200);
      continue;
    }

    switch (slot) {
      case undefined:
        if (!isEmpty(value)) p.unmapped.push(key);
        break;
      case 'presenting':
      case 'presentingFree':
      case 'not':
      case 'notFree': {
        const present = slot === 'presenting' || slot === 'presentingFree';
        if (isEmpty(value) || refer(present ? 'casePresentingHpos' : 'caseNotHpos', value)) break;
        // Text without IDs is kept whole, as the profile keeps text no term matched.
        const terms = termsOf(value, p.warnings);
        addTerms(
          present ? presenting : not,
          terms.length ? terms : [{ label: clip(value.replace(/\s+/g, ' '), 500) }],
        );
        break;
      }
      case 'previousTesting':
        if (!isEmpty(value) && !refer('casePreviousTesting', value)) {
          p.value.casePreviousTesting = clip(value, 2000);
        }
        break;
      case 'genotypingMethod':
        if (!isEmpty(value) && !refer('genotypingMethod', value)) {
          p.value.genotypingMethod = clip(value, 2000);
        }
        break;
      case 'method':
        if (!isEmpty(value) && !REFERENCE.test(value)) methods.push(value);
        break;
      case 'disease':
        if (!isEmpty(value) && !refer('diseaseAssertion', value)) {
          p.value.diseaseAssertion = clip(value, 2000);
        }
        break;
      case 'familyInfo':
        if (!isEmpty(value) && !refer('familyInfo', value)) family.unshift(value);
        break;
      case 'family':
        if (!isEmpty(value) && !REFERENCE.test(value)) family.push(`${key}: ${value}`);
        break;
      case 'previouslyPublished':
        if (!isEmpty(value)) p.value.previouslyPublished = clip(value, 200);
        break;
      case 'supplementalData':
        if (!isEmpty(value)) p.value.supplementalData = clip(value, 200);
        break;
      case 'details':
        if (!isEmpty(value)) p.details.push(`${key}: ${value}`);
        break;
      case 'name':
        if (!isEmpty(value)) p.name ??= clip(value, 200);
        break;
      case 'gene':
        if (!isEmpty(value)) gene = value.split(/[\s,(;]/)[0];
        break;
    }
  }

  if (presenting.length) p.value.casePresentingHpos = presenting;
  if (not.length) p.value.caseNotHpos = not;
  if (family.length) p.value.familyInfo = clip(family.join('; '), 2000);
  if (methods.length && !p.value.genotypingMethod) {
    p.value.genotypingMethod = clip(methods.join('; '), 2000);
  }
  const kept: Variant[] = [];
  for (const v of variants) {
    const text = v.variant ?? v.legacy;
    if (!text) {
      if (v.clinVarId || v.caid) p.warnings.push('IDs without a variant were dropped');
      continue;
    }
    const geneName = v.geneName ?? geneOfVariant(text) ?? gene;
    kept.push({
      ...(geneName ? { geneName } : {}),
      variant: text,
      ...(v.clinVarId ? { clinVarId: v.clinVarId } : {}),
      ...(v.caid ? { caid: v.caid } : {}),
      ...(v.gnomad ? { gnomad: v.gnomad } : {}),
      ...(v.variantEvidence ? { variantEvidence: v.variantEvidence } : {}),
    });
  }
  if (kept.length) p.value.variants = kept;
  if (p.level === 'individual') {
    p.value = { case: p.label ?? clip(quote?.trim() || 'unlabelled', 200), ...p.value };
    if (!p.label) p.warnings.push('no case label: the highlighted text stands in');
  }
  if (p.level !== 'individual' && p.label) p.name ??= p.label;
  return p;
}

const CASE_FIELDS: (keyof CaseValue)[] = [
  'diseaseAssertion',
  'familyInfo',
  'casePresentingHpos',
  'caseNotHpos',
  'casePreviousTesting',
  'genotypingMethod',
  'variants',
];

/** Every curator note on one article, read by level, with references to the family or group resolved. */
export function readNotes(annotations: readonly (AnnotationLike & { id?: string })[]): ReadNotes {
  const parsed = annotations.map((a) => ({
    annotation: a.id ?? '',
    ...parse(commentOf(a), tagsOf(a), quoteOf(a)),
  }));
  const article: Article = {};
  for (const p of parsed) {
    for (const [k, v] of Object.entries(p.article) as [keyof Article, string][]) article[k] ??= v;
  }

  const families = parsed.filter((p) => p.level === 'family');
  const groups = parsed.filter((p) => p.level === 'group');
  const output = (p: (typeof parsed)[number]): ReadNote => ({
    annotation: p.annotation,
    level: p.level,
    ...(p.name ? { name: p.name } : {}),
    value: p.value,
    ...(p.details.length ? { details: p.details.join('; ') } : {}),
    ...(p.unmapped.length ? { unmapped: p.unmapped } : {}),
    ...(p.warnings.length ? { warnings: p.warnings } : {}),
  });

  const resolve = (p: (typeof parsed)[number]) => {
    for (const [field, to] of p.references) {
      const candidates = to === 'family' ? families : groups;
      const source = candidates.length === 1 ? candidates[0]!.value[field] : undefined;
      if (source !== undefined) {
        (p.value as Record<string, unknown>)[field] = source;
      } else {
        p.warnings.push(
          candidates.length === 1
            ? `${field} refers to the ${to}, whose note has none`
            : `${field} refers to the ${to}, but the article has ${candidates.length} ${to} notes`,
        );
      }
    }
  };
  for (const p of families) resolve(p);
  for (const p of parsed) if (p.level === 'individual') resolve(p);

  const ordered = (p: (typeof parsed)[number]) => {
    const value: CaseValue = {};
    if (p.value.case) value.case = p.value.case;
    for (const f of [...CASE_FIELDS, 'previouslyPublished', 'supplementalData'] as const) {
      if (p.value[f] !== undefined) (value as Record<string, unknown>)[f] = p.value[f];
    }
    return { ...p, value };
  };

  return {
    article,
    individuals: parsed
      .filter((p) => p.level === 'individual')
      .map(ordered)
      .map(output),
    families: families.map(output),
    groups: groups.map(output),
    other: parsed.filter((p) => p.level === 'other').map((p) => p.annotation),
  };
}

/** Fills the labels of terms that were written as bare IDs. */
export async function labelTerms(
  notes: ReadNotes,
  lookup: (ids: string[]) => Promise<Map<string, string>>,
): Promise<void> {
  const lists = [...notes.individuals, ...notes.families, ...notes.groups].flatMap((n) => [
    n.value.casePresentingHpos ?? [],
    n.value.caseNotHpos ?? [],
  ]);
  const bare = new Set(
    lists
      .flat()
      .filter((t) => t.id && t.label === t.id)
      .map((t) => t.id!),
  );
  if (!bare.size) return;
  const labels = await lookup([...bare]);
  for (const term of lists.flat()) {
    if (term.id && term.label === term.id) term.label = labels.get(term.id) ?? term.id;
  }
}
