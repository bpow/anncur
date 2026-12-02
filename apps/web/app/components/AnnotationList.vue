<script setup lang="ts">
import { annotationUuid } from '@anncur/model';
import { computed } from 'vue';
import { searchParams } from '../annotations/search';
import { useApi } from '../api/client';
import { useRequest } from '../composables/request';
import AnnotationSummary from './AnnotationSummary.vue';
import ProblemAlert from './ProblemAlert.vue';
import ResultPager from './ResultPager.vue';

/** One page of `GET /x/search` results, each with a checkbox for bulk actions. */
const props = defineProps<{
  /** Search parameters as the browse page carries them in its query string. */
  query: Record<string, string>;
  offset: number;
  limit: number;
  selected: Set<string>;
  /** The list is one document's annotations, inside its group. */
  inDocument?: boolean;
}>();
const emit = defineEmits<{ page: [offset: number]; select: [ids: string[], on: boolean] }>();

const api = useApi();
const deleted = computed(() => props.query['deleted'] === 'true');
const params = computed(() => searchParams(props.query, props.limit, props.offset));
const results = useRequest(
  () => api.GET('/x/search', { params: { query: params.value } }),
  // A string, so that a parent's re-render, which rebuilds equal parameters, doesn't refetch.
  [() => JSON.stringify(params.value)],
);

const pageIds = computed(() => (results.data.value?.items ?? []).map((a) => annotationUuid(a.id)));
const allOnPage = computed(
  () => pageIds.value.length > 0 && pageIds.value.every((id) => props.selected.has(id)),
);
const selectAllLabel = computed(() => {
  const total = results.data.value?.total ?? 0;
  if (!props.inDocument) return 'Select all on this page';
  return total <= props.limit
    ? `Select all ${total} in this document`
    : `Select the ${pageIds.value.length} shown from this document`;
});
const checked = (event: Event) => (event.target as HTMLInputElement).checked;
</script>

<template>
  <div>
    <ProblemAlert :problem="results.problem.value" />
    <!-- Inert while the next results load, so that the rows shown can't be selected for them. -->
    <div
      v-if="results.data.value"
      :inert="results.pending.value"
      :class="{ stale: results.pending.value }"
    >
      <ResultPager
        :total="results.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
      <label v-if="pageIds.length > 0" class="select-page">
        <input
          type="checkbox"
          :checked="allOnPage"
          @change="emit('select', pageIds, checked($event))"
        />
        {{ selectAllLabel }}
      </label>
      <div v-for="annotation in results.data.value.items" :key="annotation.id" class="selectable">
        <input
          type="checkbox"
          :aria-label="`Select ${annotationUuid(annotation.id)}`"
          :checked="selected.has(annotationUuid(annotation.id))"
          @change="emit('select', [annotationUuid(annotation.id)], checked($event))"
        />
        <AnnotationSummary :annotation="annotation" :link="!deleted" />
      </div>
      <p v-if="results.data.value.items.length === 0" class="muted">No annotations match.</p>
      <ResultPager
        v-if="results.data.value.total > limit"
        :total="results.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
    </div>
    <p v-else-if="results.pending.value" class="muted">Searching…</p>
  </div>
</template>

<style scoped>
.stale {
  opacity: 0.6;
}

.selectable {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.6rem;
  align-items: start;
}

.selectable > input {
  margin-top: 1rem;
}

.select-page {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0.5rem 0;
}
</style>
