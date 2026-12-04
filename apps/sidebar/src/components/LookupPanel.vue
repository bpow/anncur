<script setup lang="ts">
/**
 * Looks a field's text up through the API's resolver (ADR 0039) and offers its
 * candidates. It never fills a field by itself: the curator picks a candidate,
 * or marks the text unresolvable.
 */
import { type components, type Problem, toProblem, unwrap } from '@anncur/api-client';
import type { FieldLookup } from '@anncur/model';
import { computed, ref, watch } from 'vue';
import { useApi } from '../api/client';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import ResolutionCandidates from '@anncur/ui/ResolutionCandidates.vue';

type Resolution = components['schemas']['Resolution'];
type Candidate = components['schemas']['ResolutionCandidate'];

const props = defineProps<{
  lookup: FieldLookup;
  /** The text as the article gives it. */
  text: string | undefined;
  /** The resolver's context, from the fields that give it. */
  context: Record<string, string>;
  /** Whether the text is already marked unresolvable. */
  unresolvable: boolean;
}>();
const emit = defineEmits<{ use: [candidate: Candidate]; unresolvable: [] }>();

const result = ref<Resolution>();
const problem = ref<Problem>();
const busy = ref(false);

const query = computed(() => props.text?.trim() ?? '');
const contextKey = computed(() => JSON.stringify(props.context));
let revision = 0;

// A result is for the text it was asked about; editing the text or its context drops it.
watch(
  [query, contextKey],
  () => {
    revision++;
    result.value = undefined;
    problem.value = undefined;
  },
  { flush: 'sync' },
);

async function lookUp(): Promise<void> {
  if (!query.value || busy.value) return;
  const requestedRevision = revision;
  busy.value = true;
  result.value = undefined;
  problem.value = undefined;
  try {
    const resolved = unwrap(
      await useApi().GET('/x/resolve/{resolver}', {
        params: {
          path: { resolver: props.lookup.resolver },
          query: { ...props.context, q: query.value },
        },
      }),
    );
    if (revision === requestedRevision) result.value = resolved;
  } catch (err) {
    if (revision === requestedRevision) problem.value = toProblem(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="grid gap-2">
    <div class="flex items-center gap-2">
      <button type="button" class="btn btn-sm" :disabled="!query || busy" @click="lookUp">
        {{ busy ? 'Looking up…' : 'Look up IDs' }}
      </button>
      <button
        type="button"
        class="link link-primary"
        :disabled="unresolvable"
        @click="emit('unresolvable')"
      >
        {{ unresolvable ? 'Marked unresolvable' : 'Mark unresolvable' }}
      </button>
    </div>
    <ProblemAlert :problem="problem">
      <span v-if="problem?.status === 404"> Type the IDs by hand.</span>
    </ProblemAlert>
    <ResolutionCandidates
      v-if="result"
      :lookup="lookup"
      :result="result"
      action="Use these IDs"
      empty="Nothing found. Correct the text and look it up again, or mark it unresolvable."
      @use="emit('use', $event)"
    />
  </div>
</template>
