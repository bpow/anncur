<script setup lang="ts">
import type { Group } from '@anncur/api-client';
import { computed, reactive, ref, watch } from 'vue';
import { definePageMeta, navigateTo, useRoute } from '#imports';
import { SEARCH_FLAGS, toInstant, toLocalInput } from '../../annotations/search';
import { useApi } from '../../api/client';
import AnnotationList from '../../components/AnnotationList.vue';
import BulkActions from '../../components/BulkActions.vue';
import DocumentGroups from '../../components/DocumentGroups.vue';
import { useAuth } from '../../composables/auth';
import { useRequest } from '../../composables/request';

definePageMeta({ middleware: 'auth', wide: true });

/** The documented filters of `GET /x/search`, carried in the page's query string. */
const FILTERS = [
  'uri',
  'title',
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
  title: '',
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
/** Filters whose controls show local time; the query string and the API hold instants. */
const TIMES = ['since', 'until'] as const;
/**
 * The instant each time filter came with and the local time its control shows for it.
 * A control left alone sends its instant back unchanged: local time is shown to the
 * minute, and in the hour the clocks go back it names two instants.
 */
const shownTimes: Partial<Record<(typeof TIMES)[number], { instant: string; local: string }>> = {};
/** Filters that start out folded away under "Other search options". */
const OTHER_FILTERS = ['uri', 'purpose', 'profile', 'state', 'parent', 'since', 'until'] as const;
const showOther = ref(false);
const groupByDocument = ref(true);
watch(
  query,
  (q) => {
    for (const key of FILTERS) form[key] = q[key] ?? '';
    for (const key of TIMES) {
      form[key] = toLocalInput(form[key]);
      shownTimes[key] = { instant: q[key] ?? '', local: form[key] };
    }
    // A filter in effect stays in view.
    if (OTHER_FILTERS.some((key) => q[key])) showOther.value = true;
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
  for (const key of TIMES) {
    const value = next[key];
    if (!value) continue;
    const shown = shownTimes[key];
    next[key] = shown?.local === value ? shown.instant : toInstant(value);
  }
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
  <!--
    From `lg` up the filters and the bulk actions are a sidebar that stays in view; the results
    keep to a readable width beside it. Below that they stack above the results.
  -->
  <section class="items-start gap-6 lg:grid lg:grid-cols-[19rem_minmax(0,1fr)]">
    <aside
      class="grid gap-3 max-lg:mb-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto"
      aria-label="Filters and bulk actions"
    >
      <BulkActions
        :ids="[...selected]"
        :groups="groupList"
        :deleted="query['deleted'] === 'true'"
        :from-group="query['principal']"
        :from-term="query['term']"
        :admin="auth.isAdmin.value"
        @done="bulkDone"
      />
      <form
        class="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] items-end gap-x-4 gap-y-2.5 rounded-box border border-base-300 bg-base-200 px-4 py-3.5 [&_.input]:w-full [&_.select]:w-full"
        aria-label="Filters"
        @submit.prevent="submit"
      >
        <label class="flex flex-col gap-1 text-sm text-muted sm:max-lg:col-span-2">
          Document title
          <input v-model="form.title" class="input" type="search" />
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted sm:max-lg:col-span-2">
          Text
          <input
            v-model="form.text"
            class="input"
            type="search"
            placeholder="Words in bodies or quotes"
          />
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted">
          Motivation
          <input v-model="form.motivation" class="input" type="text" list="motivations" />
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted">
          Creator (user id)
          <input v-model="form.creator" class="input" type="text" />
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted">
          Shared with group
          <select v-model="form.principal" class="select">
            <option value="">any</option>
            <option v-for="g in memberOf" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </label>
        <!-- The toggles stay outside the label, so that they don't become part of the input's name. -->
        <div class="flex flex-col gap-1 text-sm text-muted">
          <label for="tag-filter">Tag</label>
          <span class="input pr-1">
            <input id="tag-filter" v-model="form.tag" type="text" class="min-w-0 flex-1" />
            <span class="flex gap-0.5">
              <button
                class="btn btn-ghost btn-xs aria-pressed:btn-primary"
                type="button"
                title="Ignore case"
                aria-label="Ignore case"
                :aria-pressed="form.tagIgnoreCase"
                @click="form.tagIgnoreCase = !form.tagIgnoreCase"
              >
                Aa
              </button>
              <button
                class="btn btn-ghost btn-xs aria-pressed:btn-primary"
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
        <label class="flex flex-col gap-1 text-sm text-muted">
          Ontology term
          <input v-model="form.term" class="input" type="text" placeholder="HP:0001250" />
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted">
          Sort by
          <select v-model="form.sort" class="select">
            <option value="created">created</option>
            <option value="modified">modified</option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-sm text-muted">
          Order
          <select v-model="form.order" class="select">
            <option value="desc">newest first</option>
            <option value="asc">oldest first</option>
          </select>
        </label>
        <label class="flex items-center text-sm">
          <span class="flex items-center gap-2"
            ><input
              v-model="form.deleted"
              class="checkbox checkbox-sm checkbox-primary"
              type="checkbox"
            />
            Deleted annotations</span
          >
        </label>
        <label class="flex items-center text-sm">
          <span class="flex items-center gap-2"
            ><input
              v-model="groupByDocument"
              class="checkbox checkbox-sm checkbox-primary"
              type="checkbox"
            />
            Group by document</span
          >
        </label>
        <details
          class="group col-span-full"
          :open="showOther"
          @toggle="showOther = ($event.target as HTMLDetailsElement).open"
        >
          <summary class="cursor-pointer text-sm text-muted group-open:mb-2.5">
            Other search options
          </summary>
          <div
            class="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] items-end gap-x-4 gap-y-2.5"
          >
            <label class="flex flex-col gap-1 text-sm text-muted">
              Document URI
              <input v-model="form.uri" class="input" type="url" placeholder="https://…" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Body purpose
              <input v-model="form.purpose" class="input" type="text" list="motivations" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Body profile IRI
              <input v-model="form.profile" class="input" type="url" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Anchoring state
              <select v-model="form.state" class="select">
                <option value="">any</option>
                <option value="anchored">anchored</option>
                <option value="orphaned">orphaned</option>
                <option value="ambiguous">ambiguous</option>
                <option value="repaired">repaired</option>
              </select>
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Replies to (annotation id)
              <input v-model="form.parent" class="input" type="text" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Modified since
              <input v-model="form.since" class="input" type="datetime-local" />
            </label>
            <label class="flex flex-col gap-1 text-sm text-muted">
              Modified before
              <input v-model="form.until" class="input" type="datetime-local" />
            </label>
          </div>
        </details>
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
        <div class="flex items-center gap-3">
          <button type="submit" class="btn btn-primary">Search</button>
          <button class="btn" type="button" @click="navigateTo('/browse')">Clear</button>
        </div>
      </form>
    </aside>
    <div class="max-w-4xl">
      <h1>Annotations</h1>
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
    </div>
  </section>
</template>
