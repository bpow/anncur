/**
 * What has been posted already, so that an interrupted or nightly run picks
 * up where it left off. A document is done for a given run: the same API,
 * group, endpoint, profiles, guidance, model and prompt. Any change runs it again, and the server's rerun key
 * replaces the earlier batch's pending items.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';

interface Entry {
  run: string;
  batch?: string;
  /** The batches of another copy for whose sake the server refused this run's. */
  refused?: string[];
  /** Some requests failed, so the article is still to be read in full. */
  incomplete?: true;
  at: string;
}

export class State {
  private readonly path: string | undefined;
  private readonly done: Record<string, Entry>;

  private constructor(path: string | undefined, done: Record<string, Entry>) {
    this.path = path;
    this.done = done;
  }

  static async open(path: string | undefined): Promise<State> {
    if (!path) return new State(undefined, {});
    try {
      const json = JSON.parse(await readFile(path, 'utf8')) as { done?: Record<string, Entry> };
      return new State(path, json.done ?? {});
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new State(path, {});
      throw err;
    }
  }

  isDone(id: string, run: string): boolean {
    const entry = this.done[id];
    return entry?.run === run && !entry.refused && !entry.incomplete;
  }

  /** What a batch was posted for, if a run recorded here posted it. */
  sourceOf(batch: string): string | undefined {
    return Object.keys(this.done).find((id) => this.done[id]?.batch === batch);
  }

  /** Whether this run's batch was refused for the sake of batches all still in `keep`. */
  wasRefused(id: string, run: string, keep: readonly string[]): boolean {
    const entry = this.done[id];
    return entry?.run === run && !!entry.refused?.every((batch) => keep.includes(batch));
  }

  async record(
    id: string,
    run: string,
    posted: string | undefined,
    { refused, incomplete }: { refused?: string[]; incomplete?: boolean } = {},
  ): Promise<void> {
    // A run with nothing to post leaves the earlier batch in place on the server.
    const batch = posted ?? this.done[id]?.batch;
    this.done[id] = {
      run,
      ...(batch ? { batch } : {}),
      ...(refused ? { refused } : {}),
      ...(incomplete ? { incomplete } : {}),
      at: new Date().toISOString(),
    };
    if (!this.path) return;
    // Written aside and moved into place, so a run stopped mid-write leaves the last good file.
    const next = `${this.path}.tmp`;
    await writeFile(next, `${JSON.stringify({ version: 1, done: this.done }, null, 2)}\n`);
    await rename(next, this.path);
  }
}
