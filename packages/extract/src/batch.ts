/**
 * Several kinds of suggestion from one document, as one suggestion batch
 * (ADR 0037). Kinds that other kinds link to (individuals) are asked about
 * first. The later kinds may then name the batch's own items by local id
 * (`_:s1`), as well as annotations already saved, so nothing needs saving
 * in between. The sidebar and the bulk suggester both run this.
 */
import {
  LOCAL_PLACEHOLDER,
  linkFieldsOf,
  replaceLocalIds,
  type AnnotationLink,
  type BodyProfile,
  type JsonValue,
  type StructuredBody,
  type TextSelectors,
} from '@anncur/model';
import { checkAliases, type DroppedAlias } from './aliases.js';
import type { Endpoint } from './endpoint.js';
import {
  AllChunksFailed,
  extract,
  type ExtractOptions,
  type ExtractionResult,
  type LinkTarget,
  type RejectionReason,
  type ScopeText,
} from './extract.js';

export interface BatchInput {
  scopes: readonly ScopeText[];
  profiles: readonly BodyProfile[];
  instructions?: string;
  /** Annotations already saved that a link field may name, besides the batch's own items. */
  saved?: (link: AnnotationLink) => readonly LinkTarget[];
}

export interface BatchItem {
  /** The item's local id in the batch. */
  id: string;
  scope: string;
  selectors: TextSelectors;
  profile: string;
  value: JsonValue;
  unresolvedTerms: string[];
}

export interface BatchProgress {
  /** The kind being asked about, which of the kinds it is, and how far through the text. */
  kind: string;
  step: number;
  steps: number;
  done: number;
  total: number;
}

export interface BatchResult {
  items: BatchItem[];
  /** Suggestions set aside: a quote not in the text, or a value that does not fit. */
  rejected: number;
  /** How many were set aside for each reason. */
  setAside: Partial<Record<RejectionReason, number>>;
  /** What the endpoint said for each request that failed: that chunk was not read for that kind. */
  failures: string[];
  /** Kinds not asked about because there was nothing to link them to. */
  skipped: string[];
  /** Aliases taken off an item because they did not occur, named someone else too, or said too little (ADR 0052). */
  aliasesDropped: DroppedAlias[];
}

export interface BatchOptions extends Omit<ExtractOptions, 'onProgress'> {
  onProgress?: (progress: BatchProgress) => void;
}

/** Kinds that other kinds link to come first, so that their suggestions can be linked to. */
export function runOrder(profiles: readonly BodyProfile[]): BodyProfile[] {
  const linkedTo = new Set(
    profiles.flatMap((p) => linkFieldsOf(p.schema).map((f) => f.link.profile)),
  );
  const links = (p: BodyProfile) => linkFieldsOf(p.schema).length > 0;
  return [...profiles].sort(
    (a, b) =>
      Number(links(a)) - Number(links(b)) ||
      Number(linkedTo.has(b.iri)) - Number(linkedTo.has(a.iri)),
  );
}

/** `body` with local ids in its link fields swapped for IRIs, so that a profile's IRI pattern accepts it. */
export function withPlaceholders(body: StructuredBody, profile: BodyProfile): StructuredBody {
  const one = { get: (iri: string) => (iri === profile.iri ? profile : undefined) };
  return replaceLocalIds(body, one, (id) => `${LOCAL_PLACEHOLDER}${id.slice(2)}`);
}

function recordOf(value: JsonValue): Record<string, JsonValue> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
}

function labelOf(value: JsonValue, field: string | undefined): string | undefined {
  const label = field ? recordOf(value)?.[field] : undefined;
  return typeof label === 'string' ? label : undefined;
}

function aliasesOf(value: JsonValue, field: string | undefined): string[] {
  const aliases = field ? recordOf(value)?.[field] : undefined;
  return Array.isArray(aliases) ? aliases.filter((a): a is string => typeof a === 'string') : [];
}

export async function extractBatch(
  input: BatchInput,
  endpoint: Endpoint,
  options: BatchOptions,
): Promise<BatchResult> {
  const { onProgress, validate, ...rest } = options;
  const order = runOrder(input.profiles);
  const links = input.profiles.flatMap((p) => linkFieldsOf(p.schema).map((f) => f.link));
  const linkedTo = new Set(links.map((l) => l.profile));
  // For each kind others link to, the fields that hold its items' label and other names.
  const naming = new Map(links.map((l) => [l.profile, l]));
  const items: BatchItem[] = [];
  const aliasesDropped: DroppedAlias[] = [];
  const skipped: string[] = [];
  let rejected = 0;
  const setAside: Partial<Record<RejectionReason, number>> = {};
  const failures: string[] = [];
  let answered = false;
  let allFailed: AllChunksFailed | undefined;
  for (const [step, profile] of order.entries()) {
    const link = linkFieldsOf(profile.schema)[0]?.link;
    const targets: LinkTarget[] = link
      ? [
          ...(input.saved?.(link) ?? []),
          ...items.flatMap((i) => {
            const label = labelOf(i.value, link.label);
            const aliases = aliasesOf(i.value, link.aliases);
            return i.profile === link.profile && label
              ? [
                  {
                    id: i.id,
                    label,
                    quote: i.selectors.quote.exact,
                    ...(aliases.length ? { aliases } : {}),
                  },
                ]
              : [];
          }),
        ]
      : [];
    if (link && !targets.length) {
      skipped.push(profile.title);
      continue;
    }
    let result: ExtractionResult;
    try {
      result = await extract(
        {
          scopes: input.scopes,
          profile,
          ...(input.instructions?.trim() ? { instructions: input.instructions } : {}),
          ...(targets.length ? { links: targets } : {}),
          ...(linkedTo.has(profile.iri) ? { carryForward: true } : {}),
        },
        endpoint,
        {
          ...rest,
          validate: (body) => validate(withPlaceholders(body, profile)),
          ...(onProgress
            ? {
                onProgress: (done: number, total: number) =>
                  onProgress({
                    kind: profile.title,
                    step: step + 1,
                    steps: order.length,
                    done,
                    total,
                  }),
              }
            : {}),
        },
      );
      answered = true;
    } catch (err) {
      // The other kinds' suggestions still count.
      if (!(err instanceof AllChunksFailed)) throw err;
      allFailed ??= err;
      result = { suggestions: [], rejected: [...err.rejected] };
    }
    for (const r of result.rejected) {
      if (r.reason === 'failed') {
        failures.push(r.message ?? '');
        continue;
      }
      rejected++;
      setAside[r.reason] = (setAside[r.reason] ?? 0) + 1;
    }
    const added = result.suggestions.map((s, n) => ({
      id: `_:s${items.length + n + 1}`,
      scope: s.scope,
      selectors: s.selectors,
      profile: profile.iri,
      value: s.value,
      unresolvedTerms: s.unresolvedTerms,
    }));
    const names = naming.get(profile.iri);
    if (names?.aliases) {
      aliasesDropped.push(...keepCheckedAliases(added, names.label, names.aliases, input.scopes));
    }
    items.push(...added);
  }
  if (allFailed && !answered) throw allFailed;
  return { items, rejected, setAside, failures, skipped, aliasesDropped };
}

/** Take off each item the aliases that do not pass `checkAliases`, and say which were taken. */
function keepCheckedAliases(
  added: BatchItem[],
  labelField: string | undefined,
  aliasField: string,
  scopes: readonly ScopeText[],
): DroppedAlias[] {
  const { kept, dropped } = checkAliases(
    added.flatMap((i) => {
      const label = labelOf(i.value, labelField);
      return label ? [{ id: i.id, label, aliases: aliasesOf(i.value, aliasField) }] : [];
    }),
    scopes.map((s) => s.text),
  );
  for (const item of added) {
    const record = recordOf(item.value);
    const keep = kept.get(item.id);
    if (!record || !(aliasField in record)) continue;
    if (keep?.length) record[aliasField] = keep;
    else delete record[aliasField];
  }
  return dropped;
}
