/**
 * The other names an individual goes by (ADR 0052): which of those a model gave may be kept,
 * and whether a chunk mentions an individual by any of its names.
 */
import { foldMapped, foldText } from './locate.js';

export type AliasProblem = 'not-found' | 'shared' | 'indistinct' | 'not-a-name';

export interface DroppedAlias {
  /** The batch item the alias was given for. */
  id: string;
  alias: string;
  reason: AliasProblem;
}

export interface Named {
  id: string;
  label: string;
  aliases: readonly string[];
}

function key(name: string): string {
  return foldText(name).trim().toLowerCase();
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pattern(name: string): RegExp | undefined {
  const wanted = key(name);
  if (!wanted) return undefined;
  // "#1" is not mentioned in "#1.1", nor "II-1" in "II-12".
  return new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.-])${escape(wanted)}(?![\\p{L}\\p{N}]|[.-]\\p{N})`,
    'giu',
  );
}

/** Whether `text` names `name` as a whole word, ignoring case and the differences quotes may have. */
export function mentions(text: string, name: string): boolean {
  return pattern(name)?.test(foldText(text)) ?? false;
}

/** Where `text` names `name`, as UTF-16 offsets into `text`, matched as `mentions` matches. */
export function findMentions(text: string, name: string): { start: number; end: number }[] {
  const re = pattern(name);
  if (!re) return [];
  const folded = foldMapped(text);
  return [...folded.text.matchAll(re)].map((m) => ({
    start: folded.from[m.index] as number,
    end: folded.to[m.index + m[0].length - 1] as number,
  }));
}

/** A name that would match far more than one individual: no letter, or a single character. */
function indistinct(name: string): boolean {
  const k = key(name);
  return k.length < 2 || !/\p{L}/u.test(k);
}

/**
 * Something a model gave as a name that is a variant ("c.923-2A>T", "p.R302Q"). A table's row
 * key, such as "1/M" for patient 1, male, is a name: the row is that individual.
 */
function notAName(name: string): boolean {
  const k = key(name);
  return (
    /(^|[^\p{L}])[cgmnpr]\.\s*([-*\d(]|\p{L}{1,3}\d)/u.test(k) ||
    /\d\s*[acgtu]\s*>\s*[acgtu]/u.test(k)
  );
}

/**
 * The aliases each individual keeps: those that occur in one of `texts`, say more than a number,
 * are not a variant, and name no other individual. An alias two individuals claim, or that is another's label, is
 * dropped from both.
 */
export function checkAliases(
  named: readonly Named[],
  texts: readonly string[],
): { kept: Map<string, string[]>; dropped: DroppedAlias[] } {
  const owners = new Map<string, Set<string>>();
  const own = (name: string, id: string): void => {
    const k = key(name);
    owners.set(k, (owners.get(k) ?? new Set()).add(id));
  };
  for (const n of named) {
    own(n.label, n.id);
    for (const a of n.aliases) own(a, n.id);
  }
  const kept = new Map<string, string[]>();
  const dropped: DroppedAlias[] = [];
  for (const n of named) {
    const seen = new Set([key(n.label)]);
    const keep: string[] = [];
    for (const alias of n.aliases.map((a) => a.trim())) {
      const k = key(alias);
      if (seen.has(k)) continue;
      seen.add(k);
      const reason: AliasProblem | undefined = indistinct(alias)
        ? 'indistinct'
        : notAName(alias)
          ? 'not-a-name'
          : (owners.get(k)?.size ?? 0) > 1
            ? 'shared'
            : !texts.some((t) => mentions(t, alias))
              ? 'not-found'
              : undefined;
      if (reason) dropped.push({ id: n.id, alias, reason });
      else keep.push(alias);
    }
    kept.set(n.id, keep);
  }
  return { kept, dropped };
}
