import { describe, expect, it } from 'vitest';
import { annotationsToTsv, cell, formatField } from './tsv.js';

const target = {
  source: 'https://journal.example/a',
  selector: { type: 'TextQuoteSelector', exact: 'quoted\twords' },
};

describe('annotationsToTsv', () => {
  it('writes one row per structured body and one for an annotation without', () => {
    const tsv = annotationsToTsv([
      {
        id: 'https://anncur.test/annotations/1',
        created: '2026-12-01T00:00:00Z',
        motivation: 'describing',
        creator: { id: 'https://anncur.test/x/users/u', name: 'Alice' },
        target,
        body: [
          {
            type: 'StructuredBody',
            profile: 'p/a',
            value: { case: 'P1', hpos: [{ id: 'HP:1', label: 'One' }, { label: 'free' }] },
          },
          { type: 'StructuredBody', profile: 'p/b', value: { course: 'line\nbreak' } },
          { type: 'TextualBody', value: 'review', purpose: 'tagging' },
        ],
      },
      { id: 'https://anncur.test/annotations/2', target, bodyValue: 'just a comment' },
    ]);
    expect(tsv.endsWith('\n')).toBe(true);
    const lines = tsv
      .slice(0, -1)
      .split('\n')
      .map((l) => l.split('\t'));
    expect(lines[0]).toEqual([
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
      'case',
      'hpos',
      'course',
    ]);
    expect(lines.slice(1).map((l) => l.length)).toEqual([13, 13, 13]);
    expect(lines[1]).toEqual([
      'https://anncur.test/annotations/1',
      'https://journal.example/a',
      'quoted words',
      'Alice',
      '2026-12-01T00:00:00Z',
      '',
      'describing',
      'review',
      '',
      'p/a',
      'P1',
      'HP:1 One; free',
      '',
    ]);
    expect(lines[2]?.slice(9)).toEqual(['p/b', '', '', 'line break']);
    expect(lines[3]?.[8]).toBe('just a comment');
    expect(lines[3]?.[9]).toBe('');
  });
});

describe('formatField', () => {
  it('writes scalars, terms, lists and other objects', () => {
    expect(formatField(3)).toBe('3');
    expect(formatField(true)).toBe('true');
    expect(formatField({ id: 'HP:1' })).toBe('HP:1');
    expect(formatField([{ geneName: 'MYH7' }])).toBe('{"geneName":"MYH7"}');
    expect(formatField(null)).toBe('');
  });
});

describe('cell', () => {
  it('keeps a spreadsheet from running what other users wrote', () => {
    expect(cell('=HYPERLINK("https://evil.example","x")')).toBe(
      `'=HYPERLINK("https://evil.example","x")`,
    );
    expect(cell('+1+1')).toBe("'+1+1");
    expect(cell('-1+cmd')).toBe("'-1+cmd");
    expect(cell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(cell('\t=1')).toBe("' =1");
    expect(cell('"=cmd"')).toBe(`'"=cmd"`);
    expect(cell('"quoted"')).toBe('"quoted"');
    expect(cell('-3.5')).toBe('-3.5');
    expect(cell('plain text')).toBe('plain text');
  });

  it('applies to headers taken from field names too', () => {
    const tsv = annotationsToTsv([
      {
        id: 'https://anncur.test/annotations/1',
        target: 'https://journal.example/a',
        body: { type: 'StructuredBody', profile: 'p', value: { '=cmd': '@x' } },
      },
    ]);
    const [header, row] = tsv.split('\n');
    expect(header?.split('\t').at(-1)).toBe("'=cmd");
    expect(row?.split('\t').at(-1)).toBe("'@x");
  });
});
