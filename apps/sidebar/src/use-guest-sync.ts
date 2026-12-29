/**
 * Keeps the guest's highlights in step with the list: every top-level
 * annotation is sent to be anchored in each document that has it, one whose target changed (a repair by
 * another user arriving over the event stream) is anchored again,
 * deletions are withdrawn, and a click on a highlight in the page scrolls
 * the sidebar to the card and focuses it.
 */
import { nextTick, onUnmounted, watch } from 'vue';
import { annotationUuid } from '@anncur/model';
import type { Guest } from './guest';
import type { useAnnotationsStore } from './stores/annotations';

export function useGuestSync(guest: Guest, store: ReturnType<typeof useAnnotationsStore>): void {
  /** What each document was last asked to anchor each annotation with, by IRI and document. */
  const known = new Map<string, Map<string | undefined, string>>();
  watch(
    () =>
      store.roots.map((a) => {
        const uris: (string | undefined)[] = store.documentsWith(a.id);
        return { a, uris: uris.length ? uris : [undefined] };
      }),
    (roots) => {
      const current = new Map(roots.map(({ a, uris }) => [a.id, uris]));
      const gone: string[] = [];
      const left = new Map<string, string[]>();
      for (const [id, asked] of known) {
        const uris = current.get(id);
        // Asked of every document at first, it is asked again below of those that have it.
        if (!uris || (asked.has(undefined) && !uris.includes(undefined))) {
          known.delete(id);
          gone.push(id);
          continue;
        }
        for (const uri of asked.keys()) {
          if (uri === undefined || uris.includes(uri)) continue;
          asked.delete(uri);
          const ids = left.get(uri) ?? [];
          ids.push(id);
          left.set(uri, ids);
        }
      }
      if (gone.length) guest.unanchor(gone);
      // Closed documents too: opened again, one would be sent what may no longer hold.
      for (const [uri, ids] of left) guest.unanchor(ids, uri);
      const byDocument = new Map<
        string | undefined,
        { id: string; target: unknown; public: boolean }[]
      >();
      for (const { a, uris } of roots) {
        // Which pages may be sent it depends on whether it is public (ADR 0025).
        const key = JSON.stringify([a.target, a.public === true]);
        const asked = known.get(a.id) ?? new Map<string | undefined, string>();
        known.set(a.id, asked);
        for (const uri of uris) {
          if (asked.get(uri) === key) continue;
          asked.set(uri, key);
          const list = byDocument.get(uri) ?? [];
          list.push({ id: a.id, target: a.target, public: a.public === true });
          byDocument.set(uri, list);
        }
      }
      for (const [uri, requests] of byDocument) {
        guest.anchor(requests as Parameters<Guest['anchor']>[0], uri);
      }
    },
    { immediate: true },
  );

  const off = guest.onActivate((ids) => {
    const first = ids[0];
    if (!first) return;
    store.draw(first);
    void nextTick(() => {
      const card = document.getElementById(`annotation-${annotationUuid(first)}`);
      // Scrolling smoothly past cards not drawn yet would end somewhere else as they are drawn.
      const behavior = document.querySelector('[data-iri]') ? 'instant' : 'smooth';
      card?.scrollIntoView({ behavior, block: 'nearest' });
      card?.focus({ preventScroll: true });
    });
  });
  onUnmounted(off);
}
