/**
 * Ontology terms inside structured body values (ADR 0031, ADR 0043). A term
 * picked from an ontology is stored as `{id, label}`; text that matched no
 * term is `{label}` alone and is never touched here.
 */
import type { JsonValue } from '../annotation/types.js';

export interface Term {
  id: string;
  label: string;
}

type JsonObject = { [key: string]: JsonValue };

const isObject = (v: JsonValue): v is JsonObject =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Whether `v` has the shape of a picked term: an `id` and an optional `label`, nothing else. */
export function isTerm(v: JsonValue): v is JsonObject & { id: string } {
  if (!isObject(v) || typeof v['id'] !== 'string') return false;
  return Object.keys(v).every((k) => k === 'id' || (k === 'label' && typeof v[k] === 'string'));
}

/** The CURIE prefix of a term id: `HP` for `HP:0001250`. */
export function termPrefix(id: string): string {
  return id.slice(0, id.indexOf(':'));
}

/**
 * `value` with every term whose id is `from` replaced by `to`. A replaced
 * term is dropped from an array that already names `to`, since term lists
 * are `uniqueItems`; the term already there, and its label, stay. Arrays the
 * replacement didn't touch are left as they are. `changed` is false, and
 * `value` the input itself, when no term matched.
 */
export function replaceTerm(
  value: JsonValue,
  from: string,
  to: Term,
): { value: JsonValue; changed: boolean } {
  let changed = false;
  const matches = (v: JsonValue): boolean => isTerm(v) && v.id === from;
  const walk = (v: JsonValue): JsonValue => {
    if (matches(v)) {
      changed = true;
      return { id: to.id, label: to.label };
    }
    if (Array.isArray(v)) {
      const present = v.some((item) => isTerm(item) && item.id === to.id);
      let kept = present;
      return v.flatMap((item) => {
        if (!matches(item)) return [walk(item)];
        changed = true;
        if (kept) return [];
        kept = true;
        return [{ id: to.id, label: to.label }];
      });
    }
    if (isObject(v)) {
      return Object.fromEntries(Object.entries(v).map(([k, child]) => [k, walk(child)]));
    }
    return v;
  };
  const result = walk(value);
  return changed ? { value: result, changed } : { value, changed };
}
