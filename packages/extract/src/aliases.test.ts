import { describe, expect, it } from 'vitest';
import { checkAliases, findMentions, mentions } from './aliases.js';

describe('mentions', () => {
  it('finds a name as a whole word, ignoring case and typographic differences', () => {
    expect(mentions('Then the Proband’s sister', 'the proband')).toBe(true);
    expect(mentions('Patients II‐3 and II-4', 'II-3')).toBe(true);
    expect(mentions('Patient 10 was older', 'Patient 1')).toBe(false);
    expect(mentions('#1.1 and #1.2', '#1')).toBe(false);
    expect(mentions('anything', '  ')).toBe(false);
  });
});

describe('findMentions', () => {
  it('gives each mention as offsets into the text as written', () => {
    const text = 'II‐3 met the\u00a0Proband; the proband and ii-3 again.';
    expect(findMentions(text, 'the proband').map((m) => text.slice(m.start, m.end))).toEqual([
      'the\u00a0Proband',
      'the proband',
    ]);
    expect(findMentions(text, 'II-3').map((m) => text.slice(m.start, m.end))).toEqual([
      'II‐3',
      'ii-3',
    ]);
    expect(findMentions(text, '')).toEqual([]);
  });
});

describe('checkAliases', () => {
  const texts = [
    'Patient 3 (II-3, the proband) and P4, her brother; the patient.',
    '| 3/F | H | 6m/13m/14m |',
  ];

  it('keeps an alias that occurs, says more than a number, and names no one else', () => {
    const { kept, dropped } = checkAliases(
      [
        {
          id: 'a',
          label: 'Patient 3',
          aliases: ['II-3', ' the proband ', 'II-3', 'patient 3', '3/F'],
        },
        { id: 'b', label: 'P4', aliases: ['her brother', 'Patient 3', 'the patient'] },
        {
          id: 'c',
          label: 'Patient 5',
          aliases: ['the patient', '#5', 'P', 'Patient V', 'P5', '5/M', 'c.923-2A > T', 'p.R302Q'],
        },
      ],
      texts,
    );
    expect(kept).toEqual(
      new Map([
        ['a', ['II-3', 'the proband', '3/F']],
        ['b', ['her brother']],
        ['c', []],
      ]),
    );
    expect(dropped).toEqual([
      { id: 'b', alias: 'Patient 3', reason: 'shared' },
      { id: 'b', alias: 'the patient', reason: 'shared' },
      { id: 'c', alias: 'the patient', reason: 'shared' },
      { id: 'c', alias: '#5', reason: 'indistinct' },
      { id: 'c', alias: 'P', reason: 'indistinct' },
      { id: 'c', alias: 'Patient V', reason: 'not-found' },
      // A short name is still a name; it is only missing from the text.
      { id: 'c', alias: 'P5', reason: 'not-found' },
      { id: 'c', alias: '5/M', reason: 'not-found' },
      { id: 'c', alias: 'c.923-2A > T', reason: 'not-a-name' },
      { id: 'c', alias: 'p.R302Q', reason: 'not-a-name' },
    ]);
  });
});
