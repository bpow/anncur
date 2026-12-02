<script setup lang="ts">
import type { Group } from '@anncur/api-client';
import { computed, reactive, ref, watch } from 'vue';
import { definePageMeta, navigateTo, useRoute } from '#imports';
import { SEARCH_FLAGS } from '../../annotations/search';
import { useApi } from '../../api/client';
import AnnotationList from '../../components/AnnotationList.vue';
import BulkActions from '../../components/BulkActions.vue';
import DocumentGroups from '../../components/DocumentGroups.vue';
import { useAuth } from '../../composables/auth';
import { useRequest } from '../../composables/request';

definePageMeta({ middleware: 'auth' });

/** The documented filters of `GET /x/search`, carried in the page's query string. */
const FILTERS = [
  'uri',
  'text',
  'motivation',
  'purpose',
  'profile',
  'creator',
  'state',
  'parent',
  'principal',
  'tag',
  'term',
  'since',
  'until',
] as const;
type Filter = (typeof FILTERS)[number];
type Flag = (typeof SEARCH_FLAGS)[number];
const LIMIT = 20;

const api = useApi();
const auth = useAuth();
const route = useRoute();

const str = (key: string): string => (typeof route.query[key] === 'string' ? route.query[key] : '');
const query = computed(() => {
  const q: Record<string, string> = {};
  for (const key of FILTERS) if (str(key)) q[key] = str(key);
  q['sort'] = str('sort') === 'modified' ? 'modified' : 'created';
  q['order'] = str('order') === 'asc' ? 'asc' : 'desc';
  for (const key of SEARCH_FLAGS) if (str(key) === 'true') q[key] = 'true';
  return q;
});
const offset = computed(() => Number(route.query['offset'] ?? 0) || 0);
/** Results are grouped by document unless the query string says `view=annotations`. */
const grouped = computed(() => str('view') !== 'annotations');

const form = reactive<Record<Filter | 'sort' | 'order', string> & Record<Flag, boolean>>({
  uri: '',
  text: '',
  motivation: '',
  purpose: '',
  profile: '',
  creator: '',
  state: '',
  parent: '',
  principal: '',
  tag: '',
  term: '',
  since: '',
  until: '',
  sort: 'created',
  order: 'desc',
  deleted: false,
  tagIgnoreCase: false,
  tagSubstring: false,
});
const groupByDocument = ref(true);
watch(
  query,
  (q) => {
    for (const key of FILTERS) form[key] = q[key] ?? '';
    form.sort = q['sort'] ?? 'created';
    form.order = q['order'] ?? 'desc';
    for (const key of SEARCH_FLAGS) form[key] = q[key] === 'true';
    groupByDocument.value = grouped.value;
  },
  { immediate: true },
);

function submit(): void {
  const next: Record<string, string> = {};
  for (const key of FILTERS) if (form[key].trim()) next[key] = form[key].trim();
  if (form.sort !== 'created') next['sort'] = form.sort;
  if (form.order !== 'desc') next['order'] = form.order;
  for (const key of SEARCH_FLAGS) if (form[key]) next[key] = 'true';
  if (!groupByDocument.value) next['view'] = 'annotations';
  void navigateTo({ path: '/browse', query: next });
}
const page = (next: number) =>
  navigateTo({ path: '/browse', query: { ...route.query, offset: next } });

const groups = useRequest(() => api.GET('/x/groups', { params: { query: { limit: 200 } } }));
const groupList = computed<Group[]>(() => groups.data.value?.items ?? []);
/** Search only accepts the caller's own groups; an administrator also lists the others. */
const memberOf = computed(() => groupList.value.filter((g) => g.role !== undefined));

/** Selected annotation ids; kept across pages, dropped when the filters change. */
const selected = ref(new Set<string>());
/** Ids of the documents opened in the grouped view. */
const open = ref(new Set<string>());
// A string, so that paging, which recomputes `query` with equal values, keeps the selection.
watch(
  () => JSON.stringify(query.value),
  () => {
    selected.value = new Set();
    open.value = new Set();
  },
);

function toggled(current: Set<string>, ids: string[], on: boolean): Set<string> {
  const next = new Set(current);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** Bumped to load the results again after a bulk action. */
const generation = ref(0);
function bulkDone(): void {
  selected.value = new Set();
  generation.value++;
}
</script>

<template>
  <section>
    <h1>Annotations</h1>
    <form class="filters" @submit.prevent="submit">
      <label class="field wide">
        Document URI
        <input v-model="form.uri" type="url" placeholder="https://…" />
      </label>
      <label class="field wide">
        Text
        <input v-model="form.text" type="search" placeholder="Words in bodies or quotes" />
      </label>
      <label class="field">
        Motivation
        <input v-model="form.motivation" type="text" list="motivations" />
      </label>
      <label class="field">
        Body purpose
        <input v-model="form.purpose" type="text" list="motivations" />
      </label>
      <label class="field">
        Body profile IRI
        <input v-model="form.profile" type="url" />
      </label>
      <label class="field">
        Creator (user id)
        <input v-model="form.creator" type="text" />
      </label>
      <label class="field">
        Anchoring state
        <select v-model="form.state">
          <option value="">any</option>
          <option value="anchored">anchored</option>
          <option value="orphaned">orphaned</option>
          <option value="ambiguous">ambiguous</option>
          <option value="repaired">repaired</option>
        </select>
      </label>
      <label class="field">
        Replies to (annotation id)
        <input v-model="form.parent" type="text" />
      </label>
      <label class="field">
        Shared with group
        <select v-model="form.principal">
          <option value="">any</option>
          <option v-for="g in memberOf" :key="g.id" :value="g.id">{{ g.name }}</option>
        </select>
      </label>
      <!-- The toggles stay outside the label, so that they don't become part of the input's name. -->
      <div class="field">
        <label for="tag-filter">Tag</label>
        <span class="tag-input">
          <input id="tag-filter" v-model="form.tag" type="text" />
          <span class="tag-toggles">
            <button
              type="button"
              title="Ignore case"
              aria-label="Ignore case"
              :aria-pressed="form.tagIgnoreCase"
              @click="form.tagIgnoreCase = !form.tagIgnoreCase"
            >
              Aa
            </button>
            <button
              type="button"
              title="Match part of a tag"
              aria-label="Match part of a tag"
              :aria-pressed="form.tagSubstring"
              @click="form.tagSubstring = !form.tagSubstring"
            >
              …a…
            </button>
          </span>
        </span>
      </div>
      <label class="field">
        Ontology term
        <input v-model="form.term" type="text" placeholder="HP:0001250" />
      </label>
      <label class="field">
        Modified since
        <input v-model="form.since" type="datetime-local" />
      </label>
      <label class="field">
        Modified before
        <input v-model="form.until" type="datetime-local" />
      </label>
      <label class="field">
        Sort by
        <select v-model="form.sort">
          <option value="created">created</option>
          <option value="modified">modified</option>
        </select>
      </label>
      <label class="field">
        Order
        <select v-model="form.order">
          <option value="desc">newest first</option>
          <option value="asc">oldest first</option>
        </select>
      </label>
      <label class="field checkbox">
        <span><input v-model="form.deleted" type="checkbox" /> Deleted annotations</span>
      </label>
      <label class="field checkbox">
        <span><input v-model="groupByDocument" type="checkbox" /> Group by document</span>
      </label>
      <datalist id="motivations">
        <option
          v-for="m in [
            'commenting',
            'tagging',
            'highlighting',
            'replying',
            'questioning',
            'assessing',
            'describing',
            'linking',
            'classifying',
            'bookmarking',
            'editing',
            'identifying',
            'moderating',
          ]"
          :key="m"
          :value="m"
        />
      </datalist>
      <div class="actions">
        <button type="submit" class="primary">Search</button>
        <button type="button" @click="navigateTo('/browse')">Clear</button>
      </div>
    </form>

    <BulkActions
      :ids="[...selected]"
      :groups="groupList"
      :deleted="query['deleted'] === 'true'"
      :from-group="query['principal']"
      :from-term="query['term']"
      :admin="auth.isAdmin.value"
      @done="bulkDone"
    />
    <DocumentGroups
      v-if="grouped"
      :key="`groups-${generation}`"
      :query="query"
      :offset="offset"
      :limit="LIMIT"
      :selected="selected"
      :open="open"
      @page="page"
      @select="(ids, on) => (selected = toggled(selected, ids, on))"
      @open="(id, on) => (open = toggled(open, [id], on))"
    />
    <AnnotationList
      v-else
      :key="`list-${generation}`"
      :query="query"
      :offset="offset"
      :limit="LIMIT"
      :selected="selected"
      @page="page"
      @select="(ids, on) => (selected = toggled(selected, ids, on))"
    />
  </section>
</template>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
  gap: 0.6rem 1rem;
  align-items: end;
  padding: 0.9rem 1rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}

.tag-input {
  position: relative;
  display: flex;
}

.tag-input input {
  flex: 1;
  min-width: 0;
  padding-right: 4.2rem;
}

.tag-toggles {
  position: absolute;
  top: 50%;
  right: 0.3rem;
  transform: translateY(-50%);
  display: flex;
  gap: 0.15rem;
}

.tag-toggles button {
  padding: 0 0.3rem;
  border-color: transparent;
  background: none;
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--muted);
}

.tag-toggles button[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.filters .wide {
  grid-column: span 2;
}

.filters .actions {
  display: flex;
  gap: 0.5rem;
}
</style>
