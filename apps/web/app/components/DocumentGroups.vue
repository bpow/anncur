<script setup lang="ts">
import type { Document } from '@anncur/api-client';
import { webAddress } from '@anncur/model';
import { CollapsibleContent, CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import { computed, reactive, watch } from 'vue';
import { searchParams } from '../annotations/search';
import { useApi } from '../api/client';
import { useRequest } from '../composables/request';
import { formatDate } from '../util/time';
import AnnotationList from './AnnotationList.vue';
import ProblemAlert from './ProblemAlert.vue';
import ResultPager from './ResultPager.vue';

/**
 * `GET /x/search/documents`: the documents with matching annotations and how
 * many, each opening into its annotations (ADR 0045).
 */
const props = defineProps<{
  query: Record<string, string>;
  offset: number;
  limit: number;
  selected: Set<string>;
  /** Ids of the open documents; kept by the page so that a refresh keeps them open. */
  open: Set<string>;
}>();
const emit = defineEmits<{
  page: [offset: number];
  select: [ids: string[], on: boolean];
  open: [id: string, on: boolean];
}>();

const api = useApi();
const params = computed(() => searchParams(props.query, props.limit, props.offset));
const groups = useRequest(
  () => api.GET('/x/search/documents', { params: { query: params.value } }),
  // A string, so that a parent's re-render, which rebuilds equal parameters, doesn't refetch.
  [() => JSON.stringify(params.value)],
);

/** Each open document's page of annotations, back to the first when the search changes. */
const offsets = reactive(new Map<string, number>());
watch(
  () => JSON.stringify(props.query),
  () => offsets.clear(),
);

const webLink = (document: Document) => webAddress(document.uris.map((u) => u.uri));

function within(id: string): Record<string, string> {
  const rest = Object.entries(props.query).filter(([key]) => key !== 'uri');
  return { ...Object.fromEntries(rest), document: id };
}
</script>

<template>
  <div>
    <ProblemAlert :problem="groups.problem.value" />
    <!-- Inert while new groups load, so that an old group can't be opened under the new search. -->
    <div
      v-if="groups.data.value"
      :inert="groups.pending.value"
      :class="{ stale: groups.pending.value }"
    >
      <ResultPager
        :total="groups.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
      <CollapsibleRoot
        v-for="group in groups.data.value.items"
        :key="group.document?.id ?? 'none'"
        as="section"
        class="card group"
        :open="!!group.document && open.has(group.document.id)"
        :disabled="!group.document"
        @update:open="(on: boolean) => group.document && emit('open', group.document.id, on)"
      >
        <header class="group-head">
          <CollapsibleTrigger v-if="group.document" class="disclosure">
            {{ open.has(group.document.id) ? '▾' : '▸' }}
            {{
              group.document.title ||
              webLink(group.document) ||
              group.document.uris[0]?.uri ||
              group.document.id
            }}
          </CollapsibleTrigger>
          <span v-else class="muted">Without a document</span>
          <span class="badge">
            {{ group.count }} annotation{{ group.count === 1 ? '' : 's' }}
          </span>
          <span class="muted latest">{{ formatDate(group.latest) }}</span>
        </header>
        <p v-if="group.document?.title && webLink(group.document)" class="uri">
          <a :href="webLink(group.document)" rel="noopener" target="_blank">{{
            webLink(group.document)
          }}</a>
        </p>
        <CollapsibleContent v-if="group.document">
          <AnnotationList
            :query="within(group.document.id)"
            :offset="offsets.get(group.document.id) ?? 0"
            :limit="limit"
            :selected="selected"
            in-document
            @page="offsets.set(group.document.id, $event)"
            @select="(ids, on) => emit('select', ids, on)"
          />
        </CollapsibleContent>
      </CollapsibleRoot>
      <p v-if="groups.data.value.items.length === 0" class="muted">No annotations match.</p>
      <ResultPager
        v-if="groups.data.value.total > limit"
        :total="groups.data.value.total"
        :offset="offset"
        :limit="limit"
        @change="emit('page', $event)"
      />
    </div>
    <p v-else-if="groups.pending.value" class="muted">Searching…</p>
  </div>
</template>

<style scoped>
.stale {
  opacity: 0.6;
}

.group-head {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: baseline;
}

.disclosure {
  border: none;
  background: none;
  padding: 0;
  font-weight: 600;
  text-align: left;
  overflow-wrap: anywhere;
}

.latest {
  margin-left: auto;
  font-size: 0.85rem;
}

.uri {
  margin: 0.3rem 0 0;
  font-size: 0.85rem;
  overflow-wrap: anywhere;
}
</style>
