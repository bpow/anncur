<script setup lang="ts">
import type { components } from '@anncur/api-client';
import { givesIds, type FieldLookup } from '@anncur/model';
import { useId } from 'vue';

type Resolution = components['schemas']['Resolution'];
type Candidate = components['schemas']['ResolutionCandidate'];

/** What a lookup found for one mention (ADR 0039), for the curator to pick from. */
defineProps<{
  lookup: FieldLookup;
  result: Resolution;
  /** The label of the button that uses a candidate. */
  action: string;
  /** Said when nothing was found: what to do instead. */
  empty: string;
  busy?: boolean;
}>();
const emit = defineEmits<{ use: [candidate: Candidate] }>();
const id = useId();
</script>

<template>
  <div class="grid gap-2" aria-live="polite">
    <ul v-if="result.warnings.length" class="list-disc pl-5 text-sm">
      <li v-for="(w, i) in result.warnings" :key="i" :data-code="w.code">{{ w.message }}</li>
    </ul>
    <p v-if="result.candidates.length === 0" class="text-muted">{{ empty }}</p>
    <ol class="m-0 grid list-none gap-2 p-0" aria-label="Candidates">
      <li
        v-for="(c, i) in result.candidates"
        :key="i"
        class="grid gap-1.5 rounded-md border border-base-300 px-3 py-2 break-all"
        :aria-labelledby="`${id}-${i}`"
      >
        <strong :id="`${id}-${i}`">{{ c.label }}</strong>
        <dl class="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 [&_dt]:text-muted">
          <template v-for="fact in c.facts" :key="fact.label">
            <dt>{{ fact.label }}</dt>
            <dd>
              <template v-for="(v, j) in fact.values" :key="j">
                <template v-if="j > 0">, </template>
                <a v-if="v.url" class="link" :href="v.url" target="_blank" rel="noopener">{{
                  v.text
                }}</a>
                <template v-else>{{ v.text }}</template>
              </template>
              <span v-if="fact.values.length === 0" class="text-muted">none</span>
            </dd>
          </template>
        </dl>
        <ul v-if="c.warnings.length" class="list-disc pl-5 text-sm">
          <li v-for="(w, j) in c.warnings" :key="j" :data-code="w.code">{{ w.message }}</li>
        </ul>
        <div v-if="givesIds(lookup, c.fill)">
          <button
            type="button"
            class="btn"
            :disabled="busy"
            :aria-describedby="`${id}-${i}`"
            @click="emit('use', c)"
          >
            {{ action }}
          </button>
        </div>
        <p v-else class="text-muted">Nothing to fill in.</p>
      </li>
    </ol>
    <details v-if="result.steps.length" class="text-sm">
      <summary class="cursor-pointer">What was asked</summary>
      <ol class="mt-1 list-decimal pl-5">
        <li v-for="(s, i) in result.steps" :key="i">
          {{ s.service }}: <code>{{ s.request }}</code> — {{ s.outcome }}
        </li>
      </ol>
    </details>
  </div>
</template>
