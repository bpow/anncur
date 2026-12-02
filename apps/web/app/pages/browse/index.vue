<script setup lang="ts">
import type { Group } from '@anncur/api-client';
import { annotationUuid } from '@anncur/model';
import { computed, reactive, ref, watch } from 'vue';
import { definePageMeta, navigateTo, useRoute } from '#imports';
import { useApi } from '../../api/client';
import AnnotationSummary from '../../components/AnnotationSummary.vue';
import BulkActions from '../../components/BulkActions.vue';
import ResultPager from '../../components/ResultPager.vue';
import ProblemAlert from '../../components/ProblemAlert.vue';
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
/** Boolean flags of `GET /x/search`, carried as `true` in the query string when set. */
const FLAGS = ['deleted', 'tagIgnoreCase', 'tagSubstring'] as const;
type Flag = (typeof FLAGS)[number];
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
  for (const key of FLAGS) if (str(key) === 'true') q[key] = 'true';
  return q;
});
const offset = computed(() => Number(route.query['offset'] ?? 0) || 0);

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
watch(
  query,
  (q) => {
    for (const key of FILTERS) form[key] = q[key] ?? '';
    form.sort = q['sort'] ?? 'created';
    form.order = q['order'] ?? 'desc';
    for (const key of FLAGS) form[key] = q[key] === 'true';
  },
  { immediate: true },
);

const results = useRequest(
  () =>
    api.GET('/x/search', {
      params: {
        query: {
          ...(query.value as Record<string, string> & { sort?: 'created' | 'modified' }),
          deleted: query.value['deleted'] === 'true',
          tagIgnoreCase: query.value['tagIgnoreCase'] === 'true',
          tagSubstring: query.value['tagSubstring'] === 'true',
          limit: LIMIT,
          offset: offset.value,
        },
      },
    }),
  [query, offset],
);

function submit(): void {
  const next: Record<string, string> = {};
  for (const key of FILTERS) if (form[key].trim()) next[key] = form[key].trim();
  if (form.sort !== 'created') next['sort'] = form.sort;
  if (form.order !== 'desc') next['order'] = form.order;
  for (const key of FLAGS) if (form[key]) next[key] = 'true';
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
// A string, so that paging, which recomputes `query` with equal values, keeps the selection.
watch(
  () => JSON.stringify(query.value),
  () => (selected.value = new Set()),
);
const pageIds = computed(() => (results.data.value?.items ?? []).map((a) => annotationUuid(a.id)));
const allOnPage = computed(
  () => pageIds.value.length > 0 && pageIds.value.every((id) => selected.value.has(id)),
);

function toggle(id: string, on: boolean): void {
  const next = new Set(selected.value);
  if (on) next.add(id);
  else next.delete(id);
  selected.value = next;
}

function togglePage(on: boolean): void {
  const next = new Set(selected.value);
  for (const id of pageIds.value) {
    if (on) next.add(id);
    else next.delete(id);
  }
  selected.value = next;
}

async function bulkDone(): Promise<void> {
  selected.value = new Set();
  await results.run();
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

    <ProblemAlert :problem="results.problem.value" />
    <template v-if="results.data.value">
      <ResultPager
        :total="results.data.value.total"
        :offset="offset"
        :limit="LIMIT"
        @change="page"
      />
      <BulkActions
        :ids="[...selected]"
        :groups="groupList"
        :deleted="query['deleted'] === 'true'"
        :from-group="query['principal']"
        :from-term="query['term']"
        :admin="auth.isAdmin.value"
        @done="bulkDone"
      />
      <label v-if="pageIds.length > 0" class="select-page">
        <input
          type="checkbox"
          :checked="allOnPage"
          @change="togglePage(($event.target as HTMLInputElement).checked)"
        />
        Select all on this page
      </label>
      <div v-for="annotation in results.data.value.items" :key="annotation.id" class="selectable">
        <input
          type="checkbox"
          :aria-label="`Select ${annotationUuid(annotation.id)}`"
          :checked="selected.has(annotationUuid(annotation.id))"
          @change="
            toggle(annotationUuid(annotation.id), ($event.target as HTMLInputElement).checked)
          "
        />
        <AnnotationSummary :annotation="annotation" :link="query['deleted'] !== 'true'" />
      </div>
      <p v-if="results.data.value.items.length === 0" class="muted">No annotations match.</p>
      <ResultPager
        v-if="results.data.value.total > LIMIT"
        :total="results.data.value.total"
        :offset="offset"
        :limit="LIMIT"
        @change="page"
      />
    </template>
    <p v-else-if="results.pending.value" class="muted">Searching…</p>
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

.filters .actions {
  display: flex;
  gap: 0.5rem;
}
</style>
