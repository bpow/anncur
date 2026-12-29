/** The fields of a body profile's schema (ADR 0016), which editors are built from and views label with. */
import type { AnnotationLink, FieldLookup, JsonSchema, OntologyLookup } from '@anncur/model';

export type FieldKind =
  | 'select'
  | 'text'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'string-list'
  | 'object-list'
  | 'term-list'
  | 'annotation';

export interface SchemaField {
  name: string;
  title: string;
  description?: string;
  required: boolean;
  kind: FieldKind;
  options?: string[];
  pattern?: string;
  /** For an object list: the fields of each item and the item's name. */
  fields?: SchemaField[];
  itemTitle?: string;
  /** For a term list: where its suggestions come from. */
  ontology?: OntologyLookup;
  /** For an annotation link: which annotations it may name, and whether it names several. */
  link?: AnnotationLink;
  multiple?: boolean;
  /** For text an authority gives IDs to: the resolver, and the sibling fields it reads and fills (ADR 0039). */
  lookup?: FieldLookup;
}

interface PropertySchema {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  maxLength?: number;
  pattern?: string;
  items?: PropertySchema;
  properties?: Record<string, PropertySchema>;
  required?: string[];
  ontology?: OntologyLookup;
  annotation?: AnnotationLink;
  lookup?: FieldLookup;
}

function kindOf(schema: PropertySchema): FieldKind {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (schema.annotation) return 'annotation';
  if (schema.enum) return 'select';
  if (type === 'boolean') return 'boolean';
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'array') {
    if (schema.ontology) return 'term-list';
    const items = schema.items;
    return items?.type === 'object' || items?.properties ? 'object-list' : 'string-list';
  }
  if (schema.maxLength === undefined || schema.maxLength > 200) return 'textarea';
  return 'text';
}

/** The editable fields of an object schema, in declaration order. */
export function fieldsOf(schema: JsonSchema): SchemaField[] {
  const properties = (schema['properties'] ?? {}) as Record<string, PropertySchema>;
  const required = new Set((schema['required'] as string[] | undefined) ?? []);
  return Object.entries(properties).map(([name, property]) => {
    const kind = kindOf(property);
    const pattern = kind === 'string-list' ? property.items?.pattern : property.pattern;
    return {
      name,
      title: property.title ?? name,
      ...(property.description !== undefined ? { description: property.description } : {}),
      required: required.has(name),
      kind,
      ...(property.enum ? { options: property.enum.map(String) } : {}),
      ...(pattern !== undefined ? { pattern } : {}),
      ...(kind === 'term-list' && property.ontology ? { ontology: property.ontology } : {}),
      ...(kind === 'text' && property.lookup ? { lookup: property.lookup } : {}),
      ...(kind === 'annotation' && property.annotation
        ? { link: property.annotation, multiple: property.type === 'array' }
        : {}),
      ...(kind === 'object-list' && property.items
        ? {
            fields: fieldsOf(property.items as JsonSchema),
            itemTitle: property.items.title ?? 'item',
          }
        : {}),
    };
  });
}
