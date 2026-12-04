<script setup lang="ts">
import { computed, reactive } from 'vue';
import { definePageMeta, navigateTo, useRoute } from '#imports';
import { useApi } from '../../api/client';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import ResultPager from '../../components/ResultPager.vue';
import StaleRegion from '../../components/StaleRegion.vue';
import { useAction, useRequest } from '../../composables/request';
import { formatDate } from '../../util/time';

// People who signed up and wait for an administrator (embedded sign-in, ADR 0028).
definePageMeta({ middleware: 'admin' });

const LIMIT = 50;
const FILTERS = ['pending', 'approved', 'rejected'] as const;
type Filter = (typeof FILTERS)[number];

const api = useApi();
const route = useRoute();
const filter = computed<Filter>(() => {
  const value = route.query['decision'];
  return FILTERS.find((f) => f === value) ?? 'pending';
});
const offset = computed(() => Number(route.query['offset'] ?? 0) || 0);
const notes = reactive<Record<string, string>>({});

const applications = useRequest(
  () =>
    api.GET('/x/applications', {
      params: { query: { decision: filter.value, limit: LIMIT, offset: offset.value } },
    }),
  [filter, offset],
);
const action = useAction();

async function decide(id: string, decision: 'approved' | 'rejected'): Promise<void> {
  const note = notes[id]?.trim();
  const done = await action.perform(() =>
    api.PATCH('/x/applications/{id}', {
      params: { path: { id } },
      body: { decision, ...(note ? { note } : {}) },
    }),
  );
  if (done) await applications.run();
}

const show = (decision: Filter) => navigateTo({ path: '/applications', query: { decision } });
const page = (next: number) =>
  navigateTo({ path: '/applications', query: { decision: filter.value, offset: next } });
</script>

<template>
  <section>
    <h1>Applications</h1>
    <nav class="mb-4 flex gap-2" aria-label="Applications by state">
      <button
        v-for="f in FILTERS"
        :key="f"
        class="btn"
        type="button"
        :class="{ 'btn-primary': f === filter }"
        :aria-pressed="f === filter"
        @click="show(f)"
      >
        {{ f }}
      </button>
    </nav>
    <ProblemAlert :problem="applications.problem.value" />
    <ProblemAlert :problem="action.problem.value" />
    <StaleRegion v-if="applications.data.value" :stale="applications.stale.value">
      <ul class="flex list-none flex-col gap-4 p-0">
        <li
          v-for="a in applications.data.value.items"
          :key="a.id"
          class="rounded-box border border-base-300 px-4 py-3 [&_p]:my-1.5"
        >
          <p>
            <strong>{{ a.displayName ?? a.userId }}</strong>
            <span v-if="a.email">
              &lt;{{ a.email }}&gt;
              <span class="text-muted">{{
                a.emailVerified ? '(verified)' : '(not verified)'
              }}</span>
            </span>
            <span class="text-muted"> — applied {{ formatDate(a.created) }}</span>
          </p>
          <p v-if="a.note" class="border-l-4 border-base-300 pl-3">{{ a.note }}</p>
          <template v-if="a.decision === 'pending'">
            <label class="flex flex-col gap-1 text-sm text-muted">
              Message to the applicant (optional)
              <input v-model="notes[a.id]" class="input" type="text" maxlength="2000" />
            </label>
            <div class="mt-2 flex items-center gap-2">
              <button
                type="button"
                class="btn btn-primary"
                :disabled="action.busy.value"
                @click="decide(a.id, 'approved')"
              >
                Approve
              </button>
              <button
                class="btn"
                type="button"
                :disabled="action.busy.value"
                @click="decide(a.id, 'rejected')"
              >
                Reject
              </button>
            </div>
          </template>
          <p v-else class="text-muted">
            {{ a.decision }}{{ a.decided ? ` ${formatDate(a.decided)}` : ''
            }}{{ a.decisionNote ? `: ${a.decisionNote}` : '' }}
          </p>
        </li>
      </ul>
      <p v-if="applications.data.value.items.length === 0" class="text-muted">
        No {{ filter }} applications.
      </p>
      <ResultPager
        :total="applications.data.value.total"
        :offset="offset"
        :limit="LIMIT"
        @change="page"
      />
    </StaleRegion>
    <p v-else-if="applications.pending.value" class="text-muted">Loading…</p>
  </section>
</template>
