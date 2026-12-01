import { describe, expect, it } from 'vitest';
import { isTerm, replaceTerm, termPrefix } from './terms.js';

const OLD = 'HP:0000001';
const NEW = { id: 'HP:0000002', label: 'Replacement' };

describe('replaceTerm', () => {
  it('replaces picked terms anywhere in a value, and nothing else', () => {
    const value = {
      case: 'HP:0000001',
      casePresentingHpos: [{ id: OLD, label: 'Old' }, { label: 'free text' }],
      nested: { caseNotHpos: [{ id: OLD }] },
      other: { id: OLD, label: 'Old', note: 'not a term' },
    };
    expect(replaceTerm(value, OLD, NEW)).toEqual({
      changed: true,
      value: {
        case: 'HP:0000001',
        casePresentingHpos: [NEW, { label: 'free text' }],
        nested: { caseNotHpos: [NEW] },
        other: { id: OLD, label: 'Old', note: 'not a term' },
      },
    });
  });

  it('drops a replaced term from a list that already names its replacement', () => {
    const value = [
      { id: OLD, label: 'Old' },
      { id: NEW.id, label: 'Older label' },
      { id: OLD, label: 'Old again' },
    ];
    expect(replaceTerm(value, OLD, NEW).value).toEqual([{ id: NEW.id, label: 'Older label' }]);
    expect(replaceTerm([{ id: OLD }, { id: OLD }], OLD, NEW).value).toEqual([NEW]);
  });

  it('leaves duplicates in lists the replacement did not touch', () => {
    const twice = [
      { id: 'HP:0000003', label: 'One' },
      { id: 'HP:0000003', label: 'Another' },
    ];
    const result = replaceTerm({ hpos: [{ id: OLD, label: 'Old' }], other: twice }, OLD, NEW);
    expect(result.value).toEqual({ hpos: [NEW], other: twice });
  });

  it('returns the value itself when nothing matched', () => {
    const value = { list: [{ id: 'HP:0000003', label: 'Other' }] };
    const result = replaceTerm(value, OLD, NEW);
    expect(result.changed).toBe(false);
    expect(result.value).toBe(value);
  });
});

describe('term helpers', () => {
  it('recognises the term shape and its prefix', () => {
    expect(isTerm({ id: OLD })).toBe(true);
    expect(isTerm({ id: OLD, label: 'x' })).toBe(true);
    expect(isTerm({ label: 'x' })).toBe(false);
    expect(isTerm({ id: OLD, label: 1 })).toBe(false);
    expect(termPrefix('MONDO:0000001')).toBe('MONDO');
  });
});
