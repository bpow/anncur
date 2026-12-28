import { describe, expect, it } from 'vitest';
import { entriesOf, labelOf } from './entries.js';
import { fieldsOf } from './fields.js';

const fields = fieldsOf({
  type: 'object',
  properties: {
    individuals: {
      title: 'Individuals',
      type: 'array',
      items: { type: 'string' },
      annotation: { profile: 'https://anncur.example/profiles/individual/1', label: 'case' },
    },
  },
});

describe('entriesOf', () => {
  it('keeps each linked annotation with its label', () => {
    const [entry] = entriesOf(
      { individuals: ['https://x/annotations/1', 'https://x/annotations/2'] },
      fields,
      {
        linkLabel: (_, iri) => (iri.endsWith('1') ? 'II-1' : undefined),
      },
    );
    expect(entry).toMatchObject({
      label: 'Individuals',
      text: 'II-1, not on this page',
      links: [
        { iri: 'https://x/annotations/1', label: 'II-1' },
        { iri: 'https://x/annotations/2', label: 'not on this page' },
      ],
    });
  });
});

describe('the order of entries', () => {
  it("follows the schema's fields, then members it does not describe", () => {
    const schema = fieldsOf({
      type: 'object',
      properties: {
        geneName: { type: 'string' },
        variant: { type: 'string' },
        caid: { type: 'string' },
      },
    });
    const value = { x: 1, caid: 'CA1', a: 2, variant: 'c.1A>G', geneName: 'MYH7' };
    expect(entriesOf(value, schema).map((e) => e.key)).toEqual([
      'geneName',
      'variant',
      'caid',
      'x',
      'a',
    ]);
  });
});

describe('labelOf', () => {
  it('reads a text field of the value', () => {
    expect(labelOf({ case: 'II-1' }, 'case')).toBe('II-1');
    expect(labelOf({ case: 3 }, 'case')).toBeUndefined();
    expect(labelOf(['II-1'], 'case')).toBeUndefined();
  });
});
