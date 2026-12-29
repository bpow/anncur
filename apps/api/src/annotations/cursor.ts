/**
 * The `after` and `next` of `/x/search` (ADR 0057): the place of an
 * annotation in one ordering. The time is Postgres's, to the microsecond:
 * rounded to a `Date`, it would pass over annotations of one millisecond.
 */
export type Sort = 'created' | 'modified';
export type Order = 'asc' | 'desc';

export interface Cursor {
  sort: Sort;
  order: Order;
  /** UTC, as `2026-12-29T18:02:41.123456Z`. */
  at: string;
  id: string;
}

const PATTERN =
  /^(created|modified) (asc|desc) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export function encodeCursor({ sort, order, at, id }: Cursor): string {
  return Buffer.from(`${sort} ${order} ${at} ${id}`).toString('base64url');
}

/** Undefined for anything `encodeCursor` does not return. */
export function decodeCursor(text: string): Cursor | undefined {
  const match = PATTERN.exec(Buffer.from(text, 'base64url').toString());
  if (!match) return undefined;
  const [, sort, order, at, id] = match as unknown as [string, Sort, Order, string, string];
  const time = new Date(at);
  // A date like February 30 is refused here or becomes another one; Postgres would fail on it.
  if (Number.isNaN(time.getTime()) || !time.toISOString().startsWith(at.slice(0, 23))) {
    return undefined;
  }
  return { sort, order, at, id };
}
