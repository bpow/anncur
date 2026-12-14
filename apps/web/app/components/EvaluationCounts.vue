<script setup lang="ts">
/** How many readers agree and disagree with an annotation (ADR 0050); those of an earlier version apart. */
import type { EvaluationSummary } from '@anncur/api-client';
import { ThumbsDown, ThumbsUp } from '@lucide/vue';
import { computed } from 'vue';

const props = defineProps<{ summary: EvaluationSummary }>();

const staleNote = computed(() => {
  const { agree, disagree } = props.summary.stale;
  const parts: string[] = [];
  if (agree) parts.push(`${agree} agreed`);
  if (disagree) parts.push(`${disagree} disagreed`);
  return parts.length ? `${parts.join(' and ')} with an earlier version` : '';
});
const mine = computed(() => {
  const own = props.summary.mine;
  if (!own) return '';
  if (own.stale)
    return `You ${own.verdict === 'agree' ? 'agreed' : 'disagreed'} before the last edit`;
  return `You ${own.verdict}`;
});
</script>

<template>
  <p class="my-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted">
    <span class="flex items-center gap-1">
      <ThumbsUp class="size-4" aria-hidden="true" />
      <span aria-hidden="true">{{ summary.current.agree }}</span>
    </span>
    <span class="flex items-center gap-1">
      <ThumbsDown class="size-4" aria-hidden="true" />
      <span aria-hidden="true">{{ summary.current.disagree }}</span>
    </span>
    <span class="sr-only"
      >{{ summary.current.agree }} agree, {{ summary.current.disagree }} disagree</span
    >
    <span v-if="staleNote">{{ staleNote }}</span>
    <span v-if="mine">{{ mine }}</span>
  </p>
</template>
