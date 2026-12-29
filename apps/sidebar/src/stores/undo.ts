/**
 * Destructive actions the curator can take back. Offers stay until undone
 * or dismissed rather than timing out: a click forced while the page hid the
 * sidebar (clickjacking) is only noticed when the sidebar is next seen.
 */
import { toProblem, type Problem } from '@anncur/api-client';
import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface UndoOffer {
  key: number;
  message: string;
  undo: () => Promise<void>;
}

const KEEP = 5;

export const useUndoStore = defineStore('undo', () => {
  const offers = ref<UndoOffer[]>([]);
  const problem = ref<Problem>();
  const busy = ref(false);
  let next = 0;
  /** The offer `problem` is about; the problem goes when that offer does. */
  let failed: number | undefined;

  function keep(kept: UndoOffer[]): void {
    offers.value = kept;
    if (!kept.some((o) => o.key === failed)) {
      failed = undefined;
      problem.value = undefined;
    }
  }

  function offer(message: string, undo: () => Promise<void>): void {
    keep([{ key: next++, message, undo }, ...offers.value].slice(0, KEEP));
  }

  function dismiss(key: number): void {
    keep(offers.value.filter((o) => o.key !== key));
  }

  async function run(key: number): Promise<void> {
    const found = offers.value.find((o) => o.key === key);
    if (!found || busy.value) return;
    busy.value = true;
    try {
      await found.undo();
      dismiss(key);
    } catch (err) {
      failed = key;
      problem.value = toProblem(err);
    } finally {
      busy.value = false;
    }
  }

  function clear(): void {
    keep([]);
  }

  return { offers, problem, busy, offer, dismiss, run, clear };
});
