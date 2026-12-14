<script setup lang="ts">
/** Everyone's evaluations of one annotation, with who made each (ADR 0050). */
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import type { Evaluation } from '@anncur/api-client';
import { NuxtLink } from '#components';
import { useApi } from '../api/client';
import { useRequest } from '../composables/request';
import { formatDate } from '../util/time';
import EvaluationCounts from './EvaluationCounts.vue';

const props = defineProps<{ annotationId: string }>();

const api = useApi();
const evaluations = useRequest(
  () =>
    api.GET('/x/annotations/{id}/evaluations', { params: { path: { id: props.annotationId } } }),
  [() => props.annotationId],
);

const verdictLabel = (e: Evaluation) =>
  e.stale
    ? e.verdict === 'agree'
      ? 'agreed with an earlier version'
      : 'disagreed with an earlier version'
    : e.verdict === 'agree'
      ? 'agrees'
      : 'disagrees';
</script>

<template>
  <div>
    <ProblemAlert :problem="evaluations.problem.value" />
    <template v-if="evaluations.data.value">
      <p v-if="evaluations.data.value.items.length === 0" class="text-muted">
        Nobody has evaluated this annotation.
      </p>
      <template v-else>
        <EvaluationCounts :summary="evaluations.data.value.summary" />
        <ul class="m-0 grid list-none gap-2 p-0" aria-label="Who evaluated">
          <li
            v-for="e in evaluations.data.value.items"
            :key="e.evaluator.id"
            class="border-l-2 border-base-300 pl-3"
          >
            <NuxtLink :to="`/users/${e.evaluator.id}`">{{
              e.evaluator.displayName ?? e.evaluator.id
            }}</NuxtLink>
            {{ ' ' }}
            <span :class="e.stale ? 'text-muted' : ''">{{ verdictLabel(e) }}</span>
            {{ ' ' }}
            <span class="text-muted">{{ formatDate(e.modified) }}</span>
            <p v-if="e.comment" class="m-0 whitespace-pre-wrap wrap-anywhere">{{ e.comment }}</p>
          </li>
        </ul>
      </template>
    </template>
    <p v-else-if="evaluations.pending.value" class="text-muted">Loading…</p>
  </div>
</template>
