<script setup lang="ts">
import { computed } from 'vue';
import { useGuest } from '../guest';
import { useAnnotationsStore } from '../stores/annotations';
import AnnotationThread from './AnnotationThread.vue';
import DisclosurePrompt from './DisclosurePrompt.vue';
import ProblemAlert from '@anncur/ui/ProblemAlert.vue';

const store = useAnnotationsStore();
const guest = useGuest();

/** One group per document with annotations when frames bring several; a flat list otherwise. */
const groups = computed(() => {
  const documents = guest.documents.value;
  if (documents.length < 2) return [{ document: undefined, roots: store.roots }];
  return documents
    .map((document) => ({ document, roots: store.rootsOf(document.uri) }))
    .filter((group) => group.roots.length > 0);
});
</script>

<template>
  <section class="grid gap-2" aria-label="Annotations" aria-live="polite">
    <ProblemAlert :problem="store.problem" />
    <DisclosurePrompt />
    <p v-if="store.loading" class="text-muted">Loading annotations…</p>
    <p v-else-if="!store.roots.length && !store.problem" class="text-muted">
      No annotations on this document yet.
    </p>
    <template v-for="group in groups" :key="group.document?.uri ?? ''">
      <h2
        v-if="group.document"
        class="mt-2 truncate text-[0.85em] font-semibold text-muted"
        :title="group.document.uri"
      >
        {{ group.document.title ?? group.document.uri }}
      </h2>
      <AnnotationThread v-for="root in group.roots" :key="root.id" :annotation="root" />
    </template>
  </section>
</template>
