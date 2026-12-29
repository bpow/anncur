/**
 * Merges documents that are one article (docs/document-identity.md,
 * section 6), for an operator. It needs only DATABASE_URL.
 *
 *   node dist/documents/merge-cli.js --file <document-conflicts.tsv | -> [--doi <doi> ...] [--yes]
 *   node dist/documents/merge-cli.js --documents <id>,<id>[,...] [--yes]
 *
 * Without --yes it only says what would happen. Merges cannot be undone.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { canonicalizeDoi } from '@anncur/model';
import { createDb } from '../db/index.js';
import { parseConflicts, printable, runGroups, type Group } from './merge.js';

const USAGE = `Usage: merge-cli.js --file <document-conflicts.tsv | -> [--doi <doi> ...] [--yes]
       merge-cli.js --documents <id>,<id>[,...] [--yes]
(DATABASE_URL must be set)`;

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    doi: { type: 'string', multiple: true },
    documents: { type: 'string' },
    yes: { type: 'boolean', default: false },
  },
});
const url = process.env['DATABASE_URL'];
if (!url || (values.file === undefined) === (values.documents === undefined)) {
  console.error(USAGE);
  process.exit(2);
}

let groups: Group[];
try {
  if (values.documents !== undefined) {
    if (values.doi) throw new Error('--doi goes with --file');
    groups = [{ ids: [...new Set(values.documents.split(',').map((s) => s.trim()))] }];
  } else {
    groups = parseConflicts(
      readFileSync(values.file === '-' ? 0 : (values.file as string), 'utf8'),
    );
    if (values.doi) {
      const wanted = values.doi.map((d) => canonicalizeDoi(d) ?? d);
      for (const d of wanted) {
        if (!groups.some((g) => g.doi === d)) console.error(printable(`Not in the file: ${d}`));
      }
      groups = groups.filter((g) => g.doi !== undefined && wanted.includes(g.doi));
    }
  }
} catch (err) {
  console.error(printable(err instanceof Error ? err.message : String(err)));
  process.exit(1);
}

const db = createDb(url);
let code = 0;
try {
  const summary = await runGroups(db, groups, {
    apply: values.yes,
    print: (line) => console.log(line),
    // One JSON line per merge on stderr, to keep with the deployment's records.
    log: {
      info: (obj, msg) => console.error(printable(JSON.stringify({ msg, ...(obj as object) }))),
    },
  });
  const skipped = Object.entries(summary.skipped);
  const skippedTotal = skipped.reduce((n, [, k]) => n + k, 0);
  console.log('');
  console.log(
    `${values.yes ? 'Merged' : 'Would merge'} ${summary.merged} of ${groups.length} groups, ` +
      `removing ${summary.removed} documents.`,
  );
  if (skippedTotal > 0) {
    console.log(
      `Skipped ${skippedTotal}: ${skipped.map(([reason, n]) => `${n} ${reason}`).join('; ')}.`,
    );
  }
  if (summary.failed) {
    const at = summary.failed.group.doi ?? summary.failed.group.ids.join(', ');
    console.log(printable(`Stopped at ${at}; it and the groups after it were not merged.`));
    code = 1;
  } else if (!values.yes) {
    console.log('Nothing done. Repeat with --yes to merge; this cannot be undone.');
    code = 2;
  }
} catch (err) {
  console.error(printable(err instanceof Error ? err.message : String(err)));
  code = 1;
} finally {
  await db.destroy();
}
process.exit(code);
