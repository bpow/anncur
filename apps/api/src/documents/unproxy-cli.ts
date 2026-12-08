/**
 * Records the unproxied addresses of URIs already stored (ADR 0049), for an
 * operator who has just listed a proxy, or upgraded to a release that knows
 * more of them. It needs DATABASE_URL, and reads PROXY_SUFFIXES as the server does.
 *
 *   node dist/documents/unproxy-cli.js [--yes]
 *
 * Without --yes it only says what would happen. It merges nothing: each
 * conflict is printed as the ids to give `merge-cli.js --documents`.
 */
import { parseArgs } from 'node:util';
import { proxySuffixes } from '../config.js';
import { createDb } from '../db/index.js';
import { printable } from './merge.js';
import { recordUnproxied } from './unproxy.js';

const { values } = parseArgs({ options: { yes: { type: 'boolean', default: false } } });
const url = process.env['DATABASE_URL'];
let suffixes: string[] = [];
try {
  suffixes = proxySuffixes(process.env['PROXY_SUFFIXES']);
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}
if (!url) {
  console.error('Usage: unproxy-cli.js [--yes]\n(DATABASE_URL must be set)');
  process.exit(2);
}

const db = createDb(url);
let code = 0;
try {
  const summary = await recordUnproxied(db, suffixes, values.yes);
  for (const c of summary.conflicts) {
    console.log([c.documents.join(','), c.proxied, c.unproxied].map(printable).join('\t'));
  }
  console.error(
    `${values.yes ? 'Recorded' : 'Would record'} ${summary.added} unproxied addresses; ` +
      `${summary.known} were already known.`,
  );
  if (summary.conflicts.length > 0) {
    console.error(
      `${summary.conflicts.length} belong to another document (listed above: ids, proxied, ` +
        'unproxied). If the two are one article, merge them with merge-cli.js --documents <ids>.',
    );
  }
  if (!values.yes) {
    console.error('Nothing done. Repeat with --yes to record them.');
    code = 2;
  }
} catch (err) {
  console.error(printable(err instanceof Error ? err.message : String(err)));
  code = 1;
} finally {
  await db.destroy();
}
process.exit(code);
