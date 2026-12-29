<script setup lang="ts">
import { computed } from 'vue';
import { useGuest } from '../guest';

const guest = useGuest();

/**
 * Annotations kept from the page because they were made on another site
 * (ADR 0025), one group per site and page origin, with the choice to send
 * them for this session.
 */
const groups = computed(() => {
  const byPair = new Map<string, { pageOrigin: string; source: string; count: number }>();
  for (const { pageOrigin, source } of guest.withheld.value.values()) {
    const key = JSON.stringify([pageOrigin, source]);
    const group = byPair.get(key) ?? { pageOrigin, source, count: 0 };
    group.count += 1;
    byPair.set(key, group);
  }
  return [...byPair.values()];
});

function hostOf(origin: string): string | undefined {
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : undefined;
  } catch {
    return undefined;
  }
}
</script>

<template>
  <section
    v-for="group in groups"
    :key="`${group.pageOrigin} ${group.source}`"
    class="rounded-box border border-dashed border-base-300 px-3 py-2 text-[0.9em] [&_p]:mt-0 [&_p]:mb-1.5"
    :aria-label="`Annotations made on ${group.source}`"
  >
    <p>
      {{ group.count === 1 ? '1 annotation here was' : `${group.count} annotations here were` }}
      made on <strong>{{ group.source }}</strong> and {{ group.count === 1 ? 'is' : 'are' }} not
      highlighted on this page.
    </p>
    <template v-if="hostOf(group.pageOrigin)">
      <button class="btn" type="button" @click="guest.allow(group.pageOrigin, group.source)">
        Highlight on {{ hostOf(group.pageOrigin) }}
      </button>
      <p class="mt-1.5 text-[0.85em] text-muted">
        This sends their quoted text to {{ hostOf(group.pageOrigin) }}. It applies to annotations
        from {{ group.source }} on that site until you close this tab.
      </p>
    </template>
  </section>
</template>
