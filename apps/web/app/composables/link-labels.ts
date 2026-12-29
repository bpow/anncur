import type { Annotation } from '@anncur/api-client';
import { annotationUuid, structuredBodies } from '@anncur/model';
import { labelOf, type LinkLabel } from '@anncur/ui/entries';
import { inject, provide, ref, shallowReactive, type InjectionKey } from 'vue';
import { useApi } from '../api/client';

/** What fetching a linked annotation found. */
type Linked =
  | { state: 'found'; annotation: Annotation }
  | { state: 'hidden' }
  /** Another server's, or the fetch failed: there is nothing to name it by. */
  | { state: 'unknown' };

interface Cache {
  linked: Map<string, Linked>;
  asked: Set<string>;
}

const CACHE: InjectionKey<Cache> = Symbol('linked annotations');

// Part of every key, so that what was fetched under one session is fetched again under
// the next: access to a linked annotation may differ.
const session = ref(0);

/** For the auth plugin: the session's user has changed. */
export function forgetLinkedAnnotations(): void {
  session.value++;
}

const newCache = (): Cache => ({ linked: shallowReactive(new Map()), asked: new Set() });

/**
 * For a view of annotations (a list, or one annotation's page): their linked annotations
 * are fetched once for the view, and again when the view is opened again, so that what
 * is shown follows the reader's current access.
 */
export function provideLinkLabels(): void {
  provide(CACHE, newCache());
}

/**
 * Labels for the annotations structured bodies link to (ADR 0035), read from the linked
 * annotations. Each is fetched the first time a body that names it is shown, so an
 * annotation that isn't displayed, such as one in a collapsed document, fetches nothing.
 */
export function useLinkLabels(): { label: LinkLabel; found: (iri: string) => boolean } {
  const api = useApi();
  const { linked, asked } = inject(CACHE, null) ?? newCache();

  async function load(key: string, iri: string): Promise<void> {
    const id = annotationUuid(iri);
    if (id === iri) return void linked.set(key, { state: 'unknown' });
    try {
      const { data, response } = await api.GET('/annotations/{id}', { params: { path: { id } } });
      if (!data) {
        const hidden = [401, 403, 404, 410].includes(response.status);
        return void linked.set(key, hidden ? { state: 'hidden' } : { state: 'unknown' });
      }
      // Another server's annotation may share the identifier this one is fetched by.
      if (data.id !== iri) return void linked.set(key, { state: 'unknown' });
      linked.set(key, { state: 'found', annotation: data });
    } catch {
      linked.set(key, { state: 'unknown' });
    }
  }

  function lookup(iri: string): Linked | undefined {
    const key = `${session.value} ${iri}`;
    const known = linked.get(key);
    // Not reactive: rendering asks, and only the answer, which arrives later, re-renders.
    if (!known && !asked.has(key)) {
      asked.add(key);
      void load(key, iri);
    }
    return known;
  }

  return {
    label: (field, iri) => {
      const known = lookup(iri);
      if (!known) return '…';
      if (known.state === 'hidden') return "an annotation you can't see";
      if (known.state === 'unknown') return 'a linked annotation';
      // Each field names its own label property, so the label is read for the field asking.
      const body = structuredBodies(known.annotation).find(
        (b) => b.profile === field.link?.profile,
      );
      return labelOf(body?.value, field.link?.label) ?? 'an annotation';
    },
    found: (iri) => lookup(iri)?.state === 'found',
  };
}
