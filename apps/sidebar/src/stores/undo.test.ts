import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useUndoStore } from './undo';

const fails = () => Promise.reject(new Error('gone for good'));
const works = () => Promise.resolve();

describe('undo store', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('keeps an offer whose undo failed, with the problem, and drops one that worked', async () => {
    const undo = useUndoStore();
    undo.offer('Deleted a reply.', fails);
    undo.offer('Deleted an annotation.', works);
    const [working, failing] = undo.offers.map((o) => o.key) as [number, number];
    await undo.run(failing);
    expect(undo.offers.map((o) => o.key)).toEqual([working, failing]);
    expect(undo.problem?.detail).toBe('gone for good');
    // The problem is the failed offer's: another one's success does not answer it.
    await undo.run(working);
    expect(undo.offers.map((o) => o.key)).toEqual([failing]);
    expect(undo.problem?.detail).toBe('gone for good');
  });

  it('forgets a failed undo’s problem once its offer is dismissed', async () => {
    const undo = useUndoStore();
    undo.offer('Deleted a reply.', fails);
    await undo.run(undo.offers[0]!.key);
    expect(undo.problem).toBeDefined();
    undo.dismiss(undo.offers[0]!.key);
    // Otherwise it would be shown again beside the next, unrelated offer.
    undo.offer('Deleted an annotation.', works);
    expect(undo.problem).toBeUndefined();
  });

  it('forgets a failed undo’s problem once newer offers push its offer out', async () => {
    const undo = useUndoStore();
    undo.offer('Deleted a reply.', fails);
    await undo.run(undo.offers[0]!.key);
    for (let i = 0; i < 5; i++) undo.offer(`Deleted annotation ${i}.`, works);
    expect(undo.offers).toHaveLength(5);
    expect(undo.problem).toBeUndefined();
  });
});
