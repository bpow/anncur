<script setup lang="ts">
import type { AnchoringState } from '@anncur/model';
import HintTooltip from './HintTooltip.vue';

defineProps<{ state: AnchoringState | undefined }>();

const labels: Record<AnchoringState, string> = {
  anchored: 'Anchored',
  orphaned: 'Orphaned: the text was not found in the page',
  ambiguous: 'Ambiguous: the text appears more than once',
  repaired: 'Repaired by a user',
};
</script>

<template>
  <HintTooltip v-if="state && state !== 'anchored'" :text="labels[state]">
    <span
      class="badge badge-sm badge-outline capitalize"
      :class="{
        'text-error': state === 'orphaned',
        'text-warning': state === 'ambiguous',
        'text-muted': state === 'repaired',
      }"
      tabindex="0"
      >{{ state }}</span
    >
  </HintTooltip>
</template>
