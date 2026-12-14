import type { Evaluation, EvaluationSummary } from '@anncur/api-client';
import { describe, expect, it } from 'vitest';
import { staleNote, verdictLabel, withOwnEvaluation } from './evaluations.js';

const own = (verdict: Evaluation['verdict'], stale = false): Evaluation => ({
  evaluator: { id: '44444444-4444-4444-8444-444444444444' },
  verdict,
  annotationVersion: 1,
  stale,
  created: '2026-12-01T08:00:00Z',
  modified: '2026-12-01T08:00:00Z',
});

describe('verdictLabel', () => {
  it('tells current verdicts from those of an earlier version', () => {
    expect(verdictLabel(own('agree'))).toBe('agrees');
    expect(verdictLabel(own('disagree'))).toBe('disagrees');
    expect(verdictLabel(own('agree', true))).toBe('agreed with an earlier version');
    expect(verdictLabel(own('disagree', true))).toBe('disagreed with an earlier version');
  });
});

describe('staleNote', () => {
  it('names only the verdicts someone gave', () => {
    expect(staleNote({ agree: 0, disagree: 0 })).toBe('');
    expect(staleNote({ agree: 2, disagree: 0 })).toBe('2 agreed with an earlier version');
    expect(staleNote({ agree: 0, disagree: 1 })).toBe('1 disagreed with an earlier version');
    expect(staleNote({ agree: 2, disagree: 1 })).toBe(
      '2 agreed and 1 disagreed with an earlier version',
    );
  });
});

describe('withOwnEvaluation', () => {
  it('counts a first verdict, with or without a summary to add it to', () => {
    const mine = own('agree');
    expect(withOwnEvaluation(undefined, mine)).toEqual({
      current: { agree: 1, disagree: 0 },
      stale: { agree: 0, disagree: 0 },
      mine,
    });
    const others = { current: { agree: 1, disagree: 2 }, stale: { agree: 0, disagree: 1 } };
    expect(withOwnEvaluation(others, mine)).toEqual({
      current: { agree: 2, disagree: 2 },
      stale: { agree: 0, disagree: 1 },
      mine,
    });
  });

  it('moves a renewed verdict from the earlier version to the current one', () => {
    const before: EvaluationSummary = {
      current: { agree: 0, disagree: 1 },
      stale: { agree: 2, disagree: 0 },
      mine: own('agree', true),
    };
    const mine = own('disagree');
    expect(withOwnEvaluation(before, mine)).toEqual({
      current: { agree: 0, disagree: 2 },
      stale: { agree: 1, disagree: 0 },
      mine,
    });
    // The summary given is what the page still shows; it is not changed in place.
    expect(before.stale.agree).toBe(2);
  });

  it('takes out a withdrawn verdict', () => {
    const before: EvaluationSummary = {
      current: { agree: 1, disagree: 1 },
      stale: { agree: 0, disagree: 0 },
      mine: own('agree'),
    };
    expect(withOwnEvaluation(before, undefined)).toEqual({
      current: { agree: 0, disagree: 1 },
      stale: { agree: 0, disagree: 0 },
    });
  });
});
