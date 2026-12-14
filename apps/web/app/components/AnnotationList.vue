<script setup lang="ts">
import { annotationUuid } from '@anncur/model';
import { computed } from 'vue';
import { searchParams } from '../annotations/search';
import { useApi } from '../api/client';
import { provideLinkLabels } from '../composables/link-labels';
import { useRequest } from '../composables/request';
import AnnotationSummary from './AnnotationSummary.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import ResultPager from './ResultPager.vue';
import StaleRegion from './StaleRegion.vue';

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
provideLinkLabels();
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
    <StaleRegion v-if="results.data.value" :stale="results.stale.value">
      <ResultPager
        :total="results.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
      <label v-if="pageIds.length > 0" class="my-2 flex items-center gap-2">
        <input
          class="checkbox checkbox-sm checkbox-primary"
          type="checkbox"
          :checked="allOnPage"
          @change="emit('select', pageIds, checked($event))"
        />
        {{ selectAllLabel }}
      </label>
      <div
        v-for="annotation in results.data.value.items"
        :key="annotation.id"
        class="grid grid-cols-[auto_1fr] items-start gap-2.5"
      >
        <input
          class="checkbox checkbox-sm checkbox-primary mt-5"
          type="checkbox"
          :aria-label="`Select ${annotationUuid(annotation.id)}`"
          :checked="selected.has(annotationUuid(annotation.id))"
          @change="emit('select', [annotationUuid(annotation.id)], checked($event))"
        />
        <AnnotationSummary
          :annotation="annotation"
          :link="!deleted"
          :evaluations="results.data.value.evaluations?.[annotation.id]"
        />
      </div>
      <p v-if="results.data.value.items.length === 0" class="text-muted">No annotations match.</p>
      <ResultPager
        v-if="results.data.value.total > limit"
        :total="results.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
    </StaleRegion>
    <p v-else-if="results.pending.value" class="text-muted">Searching…</p>
  </div>
</template>
