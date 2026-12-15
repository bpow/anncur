<script setup lang="ts">
import { computed } from 'vue';
import { useGuest } from '../guest';
import { useMentionsStore } from '../stores/mentions';

const props = defineProps<{
  /** The individual whose names these are: its annotation IRI or batch key. */
  owner: string;
  /** Its label first, then its aliases (ADR 0052). */
  names: readonly string[];
  documentUri: string | undefined;
  /** Who they are, for the button's accessible name. */
  label: string;
}>();

const guest = useGuest();
const mentions = useMentionsStore();
const pressed = computed(
  () => mentions.shown?.owner === props.owner || mentions.pending === props.owner,
);
const status = computed(() => {
  if (mentions.pending === props.owner) return 'Reading the page…';
  const shown = mentions.shown;
  if (shown?.owner !== props.owner) return undefined;
  if (!shown.count) return 'Not named on this page';
  if (shown.drawn < shown.count) return `The first ${shown.drawn} of ${shown.count} places shown`;
  return `${shown.count} place${shown.count === 1 ? '' : 's'}`;
});
</script>

<template>
  <span v-if="documentUri && names.length" class="inline-flex items-baseline gap-1.5">
    <button
      type="button"
      class="btn btn-ghost btn-xs"
      :aria-pressed="pressed"
      :aria-label="`Show where the page names ${label}`"
      :title="`Mark every place the page uses: ${names.join(', ')}`"
      @click="mentions.toggle(guest, owner, names, documentUri)"
    >
      Mentions
    </button>
    <span v-if="status" class="text-[0.85em] text-muted" role="status">{{ status }}</span>
    <span
      v-else-if="mentions.error?.owner === owner"
      class="text-[0.85em] text-error"
      role="status"
    >
      {{ mentions.error.message }}
    </span>
  </span>
</template>
