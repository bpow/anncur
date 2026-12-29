<script setup lang="ts">
import { useGuest } from '../guest';

const guest = useGuest();

/**
 * Annotations kept from the page because they were made on another site
 * (ADR 0025), one group per site and page origin, with the choice to send
 * them for this session.
 */
const groups = guest.disclosures;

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
      <!-- Counts up while annotations load, which would have the prompt read out each time. -->
      <span aria-live="off">{{ group.hidden }}</span>
      {{ group.hidden === 1 ? 'annotation here was' : 'annotations here were' }}
      made on <strong>{{ group.source }}</strong> and {{ group.hidden === 1 ? 'is' : 'are' }} not
      highlighted on this page.
    </p>
    <template v-if="hostOf(group.pageOrigin)">
      <button class="btn" type="button" @click="guest.allow(group.pageOrigin, group.source)">
        Highlight on {{ hostOf(group.pageOrigin) }}
      </button>
      <p class="mt-1.5 text-[0.85em] text-muted">
        <template v-if="group.sent > group.hidden">
          This sends {{ hostOf(group.pageOrigin) }} the quoted text of all
          <span aria-live="off">{{ group.sent }}</span> annotations made on {{ group.source }},
          those highlighted elsewhere on this page included.
        </template>
        <template v-else>This sends their quoted text to {{ hostOf(group.pageOrigin) }}.</template>
        It applies to annotations from {{ group.source }} on that site until you close this tab.
      </p>
    </template>
  </section>
</template>
