/** The counting behind the limits on guesses; the routes that use it are tested with them. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, databaseUrl, type TestContext } from '../../test/harness.js';
import { Throttle, type Count } from './throttle.js';

describe.skipIf(!databaseUrl)('Throttle', () => {
  let ctx: TestContext;
  let throttle: Throttle;
  beforeAll(async () => {
    ctx = await createTestContext();
    throttle = new Throttle(ctx.db, 'secret');
  });
  afterAll(() => ctx.close());

  const limit = (max: number): Count[0] => ({ kind: 'test-failed', max, windowMs: 60_000 });
  const wrong = () => Promise.resolve(undefined);
  const right = () => Promise.resolve('found');

  it('counts failures, and neither successes nor errors', async () => {
    const counts: Count[] = [[limit(2), throttle.key('login', 'ann')]];
    for (let i = 0; i < 4; i++) expect(await throttle.guess(counts, right)).toBe('found');
    for (let i = 0; i < 4; i++) {
      await expect(throttle.guess(counts, () => Promise.reject(new Error('down')))).rejects.toThrow(
        'down',
      );
    }
    for (let i = 0; i < 2; i++) expect(await throttle.guess(counts, wrong)).toBeUndefined();
    await expect(throttle.guess(counts, right)).rejects.toMatchObject({ status: 429 });
  });

  it('counts nothing when any of the limits is reached', async () => {
    const address = throttle.key('address', '10.0.0.1');
    const full: Count = [limit(1), throttle.key('login', 'bob')];
    await throttle.take([full]);
    await expect(throttle.take([[limit(1), address], full])).rejects.toMatchObject({ status: 429 });
    await expect(throttle.take([[limit(1), address]])).resolves.toHaveLength(1);
  });

  it('holds events that arrive together to the limit, whatever order they name their keys in', async () => {
    const a: Count = [limit(5), throttle.key('login', 'carol')];
    const b: Count = [limit(5), throttle.key('address', '10.0.0.2')];
    const taken = await Promise.allSettled(
      Array.from({ length: 30 }, (_, i) => throttle.take(i % 2 ? [a, b] : [b, a])),
    );
    expect(taken.filter((t) => t.status === 'fulfilled')).toHaveLength(5);
  });
});
