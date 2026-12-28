/** A structured value laid out for reading, with labels from its profile's schema. */
import { linkedIris, type JsonValue } from '@anncur/model';
import type { SchemaField } from './fields';

function show(v: JsonValue): string {
  if (Array.isArray(v)) return v.map(show).join(', ');
  return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
}

export interface Entry {
  key: string;
  label: string;
  text?: string;
  items?: Entry[][];
  /** For an annotation link field: each annotation it names, with its label. */
  links?: { iri: string; label: string }[];
}

export function isObject(v: JsonValue | undefined): v is Record<string, JsonValue> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The value of a structured body's `field`, when it is text: what a link to it is called. */
export function labelOf(value: unknown, field: string | undefined): string | undefined {
  if (!field || typeof value !== 'object' || value === null || Array.isArray(value)) return;
  const label = (value as Record<string, unknown>)[field];
  return typeof label === 'string' ? label : undefined;
}

/** The label of a linked annotation, or undefined when it is not loaded. */
export type LinkLabel = (field: SchemaField, iri: string) => string | undefined;

/** A value's members in the order of its fields, then those the schema doesn't describe; storage keeps no order. */
function ordered(value: Record<string, JsonValue>, fields: SchemaField[]): [string, JsonValue][] {
  const place = new Map(fields.map((f, i) => [f.name, i]));
  const placeOf = ([key]: [string, JsonValue]): number => place.get(key) ?? fields.length;
  return Object.entries(value).sort((a, b) => placeOf(a) - placeOf(b));
}

// Labels come from the schema's titles; keys it doesn't describe keep their names.
// Only one level of object lists is laid out; deeper ones are shown as JSON.
export function entriesOf(
  value: Record<string, JsonValue>,
  fields: SchemaField[],
  options: { nested?: boolean; linkLabel?: LinkLabel } = {},
): Entry[] {
  const { nested = false, linkLabel } = options;
  return ordered(value, fields).map(([key, v]) => {
    const field = fields.find((f) => f.name === key);
    const label = field?.title ?? key;
    if (!nested && field?.kind === 'object-list' && Array.isArray(v) && v.every(isObject)) {
      return {
        key,
        label,
        items: v.map((item) => entriesOf(item, field.fields ?? [], { nested: true })),
      };
    }
    if (field?.kind === 'term-list' && Array.isArray(v) && v.every(isObject)) {
      const terms = v.map((t) =>
        t['id'] ? `${show(t['label'] ?? '')} (${show(t['id'])})` : show(t['label'] ?? ''),
      );
      return { key, label, text: terms.join(', ') };
    }
    if (field?.kind === 'annotation') {
      const links = linkedIris(v).map((iri) => ({
        iri,
        label: linkLabel?.(field, iri) ?? 'not on this page',
      }));
      return { key, label, text: links.map((l) => l.label).join(', '), links };
    }
    return { key, label, text: show(v) };
  });
}
