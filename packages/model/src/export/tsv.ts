/**
 * Annotations as a table, for curators' spreadsheets (ADR 0043): one row per
 * structured body, or one row for an annotation without any. The fields of
 * the bodies' values become columns in the order they first appear.
 */
import {
  commentOf,
  creatorOf,
  documentOf,
  motivationsOf,
  quoteOf,
  structuredBodies,
  tagsOf,
  type AnnotationLike,
} from '../annotation/read.js';
import type { JsonValue } from '../annotation/types.js';
import { isTerm } from '../profiles/terms.js';

export interface ExportableAnnotation extends AnnotationLike {
  id: string;
  created?: string | undefined;
  modified?: string | undefined;
}

const FIXED = [
  'annotation',
  'document',
  'quote',
  'creator',
  'created',
  'modified',
  'motivation',
  'tags',
  'comment',
  'profile',
] as const;

const NUMBER = /^[-+]?\d+(\.\d+)?$/;

/**
 * One cell: tabs and line breaks would split the row, so they become spaces.
 * Text that a spreadsheet would run as a formula, quoted or not, gets a
 * leading `'`, since cells hold what other users wrote (OWASP, CSV
 * injection); plain numbers are left as they are.
 */
export function cell(text: string): string {
  const flat = text.replace(/[\t\r\n]+/g, ' ');
  return /^[\s"]*[=+\-@]/.test(flat) && !NUMBER.test(flat) ? `'${flat}` : flat;
}

/** A field's value as text: terms as `ID label`, lists joined with `; `, other objects as JSON. */
export function formatField(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return value.map(formatField).join('; ');
  if (isTerm(value))
    return typeof value['label'] === 'string' ? `${value.id} ${value['label']}` : value.id;
  if (Object.keys(value).length === 1 && typeof value['label'] === 'string') return value['label'];
  return JSON.stringify(value);
}

export function annotationsToTsv(annotations: ExportableAnnotation[]): string {
  const fields: string[] = [];
  const known = new Set<string>();
  const rows: Record<string, string>[] = [];
  for (const a of annotations) {
    const common: Record<string, string> = {
      annotation: a.id,
      document: documentOf(a) ?? '',
      quote: quoteOf(a) ?? '',
      creator: creatorOf(a).name,
      created: a.created ?? '',
      modified: a.modified ?? '',
      motivation: motivationsOf(a).join('; '),
      tags: tagsOf(a).join('; '),
      comment: commentOf(a),
    };
    const bodies = structuredBodies(a);
    if (bodies.length === 0) rows.push({ ...common, profile: '' });
    for (const body of bodies) {
      const row: Record<string, string> = { ...common, profile: body.profile };
      const value = body.value;
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        for (const [key, field] of Object.entries(value)) {
          if (!known.has(key)) {
            known.add(key);
            fields.push(key);
          }
          row[`field:${key}`] = formatField(field);
        }
      } else {
        if (!known.has('value')) {
          known.add('value');
          fields.push('value');
        }
        row['field:value'] = formatField(value);
      }
      rows.push(row);
    }
  }
  const header = [...FIXED, ...fields];
  const lines = [header.map(cell).join('\t')];
  for (const row of rows) {
    lines.push(
      [...FIXED.map((k) => row[k] ?? ''), ...fields.map((f) => row[`field:${f}`] ?? '')]
        .map(cell)
        .join('\t'),
    );
  }
  return `${lines.join('\n')}\n`;
}
