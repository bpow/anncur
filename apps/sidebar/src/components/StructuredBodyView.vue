<script setup lang="ts">
import type { StructuredBody } from '@anncur/model';
import type { LinkLabel } from '@anncur/ui/entries';
import StructuredBodyView from '@anncur/ui/StructuredBodyView.vue';
import { computed, inject } from 'vue';
import { EXTRA_LINKS, extraCandidates, linkLabels } from '../profiles/links';
import { useAnnotationsStore } from '../stores/annotations';
import { useProfilesStore } from '../stores/profiles';

const props = defineProps<{ body: StructuredBody }>();
const profiles = useProfilesStore();
const annotations = useAnnotationsStore();

// Labels of linked annotations are read from them, not stored in the body (ADR 0035).
const extras = inject(EXTRA_LINKS, undefined);
const linkLabelOf: LinkLabel = (field, iri) => {
  if (!field.link) return undefined;
  if (iri.startsWith('_:')) {
    return extraCandidates(extras?.value ?? [], field.link).find((c) => c.id === iri)?.label;
  }
  const label = linkLabels(annotations.all, field.link).get(iri);
  if (label !== undefined || annotations.loadState === 'complete') return label;
  return annotations.loadState === 'loading' ? 'still loading' : 'not loaded';
};
const profile = computed(() => profiles.byIri(props.body.profile));
</script>

<template>
  <StructuredBodyView :body="body" :profile="profile" :link-label="linkLabelOf" />
</template>
