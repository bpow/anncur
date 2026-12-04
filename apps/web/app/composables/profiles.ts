import type { ApiClient, BodyProfile } from '@anncur/api-client';
import { shallowRef, type ShallowRef } from 'vue';
import { useApi } from '../api/client';

const loaded = new WeakMap<ApiClient, ShallowRef<BodyProfile[]>>();

/**
 * The registered body profiles by IRI, for labelling structured bodies. They are fetched
 * once, when first asked for, so that pages without structured bodies don't ask; until
 * they arrive, or if they can't be read, a body shows its keys as stored.
 */
export function useProfiles(): (iri: string) => BodyProfile | undefined {
  const api = useApi();
  return (iri) => {
    let profiles = loaded.get(api);
    if (!profiles) {
      const fetched = shallowRef<BodyProfile[]>([]);
      loaded.set(api, (profiles = fetched));
      api.GET('/x/profiles').then(
        ({ data }) => {
          if (data) fetched.value = data;
        },
        () => undefined,
      );
    }
    return profiles.value.find((p) => p.iri === iri);
  };
}
