import {
  LOCAL_PLACEHOLDER,
  isStructuredBody,
  replaceLocalIds,
  type Body,
  type BodyProfile,
  type Motivation,
  type ProfileRegistry,
  type ValidationError,
} from '@anncur/model';
import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import { useApi } from '../api/client';
import { toProblem, unwrap, type Problem } from '@anncur/api-client';
import { toModelProfile } from '../profiles/schema';

export const useProfilesStore = defineStore('profiles', () => {
  const profiles = shallowRef<BodyProfile[]>([]);
  const registry = shallowRef<ProfileRegistry>();
  const problem = ref<Problem>();
  const loaded = ref(false);

  async function load(): Promise<void> {
    try {
      const [response, { createRegistry }] = await Promise.all([
        useApi().GET('/x/profiles'),
        import('../profiles/registry'),
      ]);
      profiles.value = unwrap(response)
        .filter((p) => p.enabled)
        .map(toModelProfile);
      registry.value = createRegistry(profiles.value);
      problem.value = undefined;
      loaded.value = true;
    } catch (err) {
      problem.value = toProblem(err);
    }
  }

  function byIri(iri: string): BodyProfile | undefined {
    return registry.value?.get(iri);
  }

  /**
   * Validation errors for one body; empty when it is valid or no profile applies.
   * A suggestion's links to other items of its batch (`_:` ids) pass: the API
   * resolves them when the item is accepted.
   */
  function validate(body: Body): ValidationError[] {
    if (!registry.value) return [];
    const checked = isStructuredBody(body)
      ? replaceLocalIds(body, registry.value, (id) => `${LOCAL_PLACEHOLDER}${id.slice(2)}`)
      : body;
    const result = registry.value.validate(checked);
    return result && !result.ok ? result.errors : [];
  }

  function purposeOf(iri: string): Motivation | undefined {
    return byIri(iri)?.defaultPurpose;
  }

  return { profiles, registry, problem, loaded, load, byIri, validate, purposeOf };
});
