/** Evaluations of an annotation (ADR 0050), as both apps word and count them. */
import type { Evaluation, EvaluationSummary, VerdictCounts } from '@anncur/api-client';

/** What someone's evaluation says, to follow their name. */
export function verdictLabel({ verdict, stale }: Pick<Evaluation, 'verdict' | 'stale'>): string {
  if (stale) return `${verdict === 'agree' ? 'agreed' : 'disagreed'} with an earlier version`;
  return verdict === 'agree' ? 'agrees' : 'disagrees';
}

/** How many evaluated an earlier version, by verdict; empty when nobody did. */
export function staleNote({ agree, disagree }: VerdictCounts): string {
  const parts: string[] = [];
  if (agree) parts.push(`${agree} agreed`);
  if (disagree) parts.push(`${disagree} disagreed`);
  return parts.length ? `${parts.join(' and ')} with an earlier version` : '';
}

/**
 * The summary with the reader's evaluation replaced by `own`, or taken out when there is none:
 * for showing a write that went through when the read after it failed.
 */
export function withOwnEvaluation(
  summary: EvaluationSummary | undefined,
  own: Evaluation | undefined,
): EvaluationSummary {
  const current = { agree: 0, disagree: 0, ...summary?.current };
  const stale = { agree: 0, disagree: 0, ...summary?.stale };
  const before = summary?.mine;
  if (before) (before.stale ? stale : current)[before.verdict] -= 1;
  if (own) (own.stale ? stale : current)[own.verdict] += 1;
  return { current, stale, ...(own ? { mine: own } : {}) };
}
