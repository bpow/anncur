<script setup lang="ts">
/**
 * Results left on screen while newer ones load (`useRequest`'s `stale`):
 * dimmed, and inert so that nothing in them can be selected, opened or
 * acted on for results the current filters no longer describe.
 */
defineProps<{ stale: boolean }>();
</script>

<template>
  <div :inert="stale" :aria-busy="stale" :class="{ 'opacity-60': stale }">
    <slot />
  </div>
</template>
