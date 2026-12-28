import type { paths } from '@anncur/api-client';

/** Query parameters of `GET /x/search`, which `GET /x/search/documents` shares (ADR 0045). */
export type SearchParams = NonNullable<paths['/x/search']['get']['parameters']['query']>;

/** Boolean parameters, carried in the browse page's query string as `true` when set. */
export const SEARCH_FLAGS = ['deleted', 'tagIgnoreCase', 'tagSubstring'] as const;

/**
 * API parameters for the browse page's query (filters as strings, flags as
 * `'true'`), so that every view of one search asks the same question.
 */
export function searchParams(
  query: Record<string, string>,
  limit: number,
  offset: number,
): SearchParams {
  const params: Record<string, unknown> = { ...query, limit, offset };
  for (const flag of SEARCH_FLAGS) params[flag] = query[flag] === 'true';
  return params;
}

/**
 * The instant a `datetime-local` control shows, in the browser's time zone,
 * as the API and the browse page's query string write it; empty when the
 * control is empty or incomplete.
 */
export function toInstant(local: string): string {
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/** The value a `datetime-local` control needs to show an instant, to the minute. */
export function toLocalInput(instant: string): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return (
    `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}
