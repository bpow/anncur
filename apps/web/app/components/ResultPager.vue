<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ total: number; offset: number; limit: number }>();
const emit = defineEmits<{ change: [offset: number] }>();

const from = computed(() => (props.total === 0 ? 0 : props.offset + 1));
const to = computed(() => Math.min(props.offset + props.limit, props.total));
</script>

<template>
  <div class="my-3 flex items-center gap-3">
    <span class="text-muted">{{ from }}–{{ to }} of {{ total }}</span>
    <button
      type="button"
      class="btn"
      :disabled="offset === 0"
      @click="emit('change', Math.max(0, offset - limit))"
    >
      Previous
    </button>
    <button
      type="button"
      class="btn"
      :disabled="to >= total"
      @click="emit('change', offset + limit)"
    >
      Next
    </button>
  </div>
</template>
