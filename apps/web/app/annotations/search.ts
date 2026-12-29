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
