<script setup lang="ts">
import type { SuggestionBatchSummary } from '@anncur/api-client';
import { computed } from 'vue';
import { definePageMeta, navigateTo, useRoute } from '#imports';
import { useApi } from '../../api/client';
import ConfirmDialog from '@anncur/ui/ConfirmDialog.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import ResultPager from '../../components/ResultPager.vue';
import StaleRegion from '../../components/StaleRegion.vue';
import { useAction, useRequest } from '../../composables/request';
import { formatDate } from '../../util/time';

/** The documents with suggestions waiting for a group's review (ADR 0037). */
definePageMeta({ middleware: 'auth' });

const LIMIT = 50;
const api = useApi();
const route = useRoute();
const me = useRequest(() => api.GET('/x/me'));
const groups = computed(() => me.data.value?.groups ?? []);
const group = computed(() =>
  typeof route.query['group'] === 'string' ? route.query['group'] : groups.value[0]?.id,
);
const offset = computed(() => Number(route.query['offset'] ?? 0) || 0);

const batches = useRequest(
  async () =>
    group.value
      ? api.GET('/x/suggestion-batches', {
          params: {
            query: { group: group.value, pending: true, limit: LIMIT, offset: offset.value },
          },
        })
      : { data: { total: 0, items: [] }, response: new Response() },
  [group, offset],
);

const choose = (id: string) => navigateTo({ path: '/suggestions', query: { group: id } });
const page = (next: number) =>
  navigateTo({
    path: '/suggestions',
    query: { ...(group.value ? { group: group.value } : {}), offset: next },
  });

const discard = useAction();
async function remove(batch: SuggestionBatchSummary): Promise<void> {
  await discard.perform(() =>
    api.DELETE('/x/suggestion-batches/{id}', { params: { path: { id: batch.id } } }),
  );
  if (!discard.problem.value) await batches.run();
}
</script>

<template>
  <section>
    <h1>Suggestions to review</h1>
    <p class="text-muted">
      Suggested annotations posted for a group, by the sidebar or by a program. Open a document with
      the sidebar or the extension to review its suggestions there.
    </p>
    <ProblemAlert :problem="me.problem.value ?? batches.problem.value ?? discard.problem.value" />
    <p v-if="me.data.value && groups.length === 0" class="text-muted">
      You are in no group, so there are no suggestions for you to review.
    </p>
    <form v-else-if="groups.length > 1" class="my-3 flex flex-wrap items-end gap-2" @submit.prevent>
      <label class="flex flex-col gap-1 text-sm text-muted">
        Group
        <select
          class="select"
          name="group"
          :value="group"
          @change="choose(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
        </select>
      </label>
    </form>
    <StaleRegion v-if="batches.data.value && group" :stale="batches.stale.value">
      <table class="table table-sm">
        <thead>
          <tr>
            <th>Document</th>
            <th>Suggested by</th>
            <th>Posted</th>
            <th>To review</th>
            <th>Decided</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="batch in batches.data.value.items" :key="batch.id">
            <td>
              <a :href="batch.documentUri" target="_blank" rel="noopener">
                {{ batch.documentTitle ?? batch.documentUri }}
              </a>
            </td>
            <td>{{ batch.engine.nickname ?? batch.engine.name }}</td>
            <td class="text-muted">{{ formatDate(batch.created) }}</td>
            <td>{{ batch.counts.pending }}</td>
            <td class="text-muted">
              {{ batch.counts.accepted }} saved, {{ batch.counts.rejected }} rejected
            </td>
            <td>
              <ConfirmDialog
                :title="`Discard the suggestions for ${batch.documentTitle ?? batch.documentUri}?`"
                description="Its pending suggestions go. Annotations saved from it stay."
                action="Discard"
                @confirm="remove(batch)"
              >
                <button type="button" class="link text-error" :disabled="discard.busy.value">
                  Discard
                </button>
              </ConfirmDialog>
            </td>
          </tr>
          <tr v-if="batches.data.value.items.length === 0">
            <td colspan="6" class="text-muted">Nothing waits for review.</td>
          </tr>
        </tbody>
      </table>
      <ResultPager
        :total="batches.data.value.total"
        :offset="offset"
        :limit="LIMIT"
        @change="page"
      />
    </StaleRegion>
    <p v-else-if="batches.pending.value || me.pending.value" class="text-muted">Loading…</p>
  </section>
</template>
