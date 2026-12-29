<script setup lang="ts">
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';
import { X } from '@lucide/vue';
import { useUndoStore } from '../stores/undo';

const undo = useUndoStore();
</script>

<template>
  <section v-if="undo.offers.length > 0" class="mb-2 grid gap-1" aria-label="Recent deletions">
    <p
      v-for="o in undo.offers"
      :key="o.key"
      class="m-0 flex items-center gap-1 rounded-box border border-base-300 bg-base-200 py-1 pr-1 pl-2 text-sm"
      role="status"
    >
      <span class="min-w-0 flex-1 break-words">{{ o.message }}</span>
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        :disabled="undo.busy"
        @click="undo.run(o.key)"
      >
        Undo
      </button>
      <button
        type="button"
        class="btn btn-sm btn-square btn-ghost"
        aria-label="Dismiss"
        :disabled="undo.busy"
        @click="undo.dismiss(o.key)"
      >
        <X class="size-4" aria-hidden="true" />
      </button>
    </p>
    <ProblemAlert :problem="undo.problem" />
  </section>
</template>
